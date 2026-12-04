// Entry point of the agent utility process. Started by the shell with utilityProcess.fork(); it never
// imports Electron, it only uses the `process.parentPort` global that utility processes expose.
//
// Protocol: see ./protocol.ts. The process owns one BrowserAdapter (CDP connection to the shell) and
// one conversation per mode. Conversations are file-backed under the shell's agent directory, so they
// survive restarts and can be resumed from the task history.

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { SessionManager, createCodemodeExtension, type AgentSession } from "@earendil-works/pi-coding-agent";
import { BrowserAdapter } from "@oab/browser-adapter";
import {
  BROWSER_TOOL_NAMES,
  CHAT_PROMPT,
  CHAT_TOOL_NAMES,
  COMPUTER_TOOL_NAMES,
  DELIVERABLE_TOOL_NAMES,
  LOCAL_PROMPT,
  createBrowserAgentSession,
  createBrowserTools,
  createSiteBlocklist,
  createTerminalActionGate,
  createDeliverableTools,
  withNetworkLog,
} from "./index.js";
import type { AgentEvent, AgentMode, AgentSettings, AgentToHost, HostToAgent } from "./protocol.js";

/** The subset of Electron's MessagePortMain / parentPort that this worker relies on, declared structurally. */
export interface PortLike {
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
  postMessage(data: unknown): void;
  start(): void;
}

export interface ParentPortLike {
  on(event: "message", listener: (event: { data: unknown; ports: PortLike[] }) => void): unknown;
}

interface PortMessageEvent {
  data: unknown;
  ports: PortLike[];
}

export function startAgentWorker(parentPort: ParentPortLike): void {
  parentPort.on("message", (event: PortMessageEvent) => {
    const init = event.data as HostToAgent;
    if (init.type !== "init") return;
    const port = event.ports[0];
    if (!port) return;
    void run(port, init.debuggingPort, init.settings, init.agentDir, init.networkDir);
  });
}

async function run(port: PortLike, debuggingPort: number, initialSettings: AgentSettings, agentDir: string, networkDir: string): Promise<void> {
  const send = (message: AgentToHost) => port.postMessage(message);
  const event = (e: AgentEvent) => send({ type: "event", event: e });
  const adapter = await BrowserAdapter.connect({ debuggingPort });
  mkdirSync(agentDir, { recursive: true });

  let settings = initialSettings;
  // One conversation per mode; a conversation is a file-backed pi session.
  const conversations = new Map<AgentMode, { session: AgentSession; sessionFile: string }>();
  const sessionStarts = new Map<string, number>();
  // Args of tool calls by call id, for the file events of the write tool.
  const starts = new Map<string, unknown>();
  let cancelRequested = false;

  // The shell pushes the tab registry on every change; a tool that needs it can also ask for a fresh copy.
  let tabsArrived: (() => void) | null = null;
  const requestTabs = () =>
    new Promise<void>((resolve) => {
      tabsArrived = resolve;
      send({ type: "tabs.request" });
    });

  function extensions(mode: AgentMode) {
    const tools = createBrowserTools({ adapter, refreshTabs: requestTabs });
    const blocklist = createSiteBlocklist({ blockedSites: () => settings.blockedSites, onBlocked: ({ host }) => event({ kind: "blocked", callId: "", host }) });
    if (mode === "chat") return [tools, blocklist];
    return [
      tools,
      blocklist,
      createDeliverableTools({ workspaceDir: settings.workspaceDir, onFile: (path) => event({ kind: "file", path }) }),
      createTerminalActionGate({ adapter, onHandoff: (info) => event({ kind: "handoff", callId: "", ...info }) }),
      createCodemodeExtension({ mode: "on" }),
    ];
  }

  function toolNames(mode: AgentMode) {
    return mode === "local" ? [...BROWSER_TOOL_NAMES, ...COMPUTER_TOOL_NAMES, ...DELIVERABLE_TOOL_NAMES, "codemode"] : [...CHAT_TOOL_NAMES];
  }

  /** Opens (or resumes) the conversation for a mode and wires its events. */
  async function openConversation(mode: AgentMode, resume?: string): Promise<{ session: AgentSession; sessionFile: string }> {
    const existing = conversations.get(mode);
    if (existing && !resume) return existing;
    existing?.session.dispose();
    const cwd = mode === "local" ? settings.workspaceDir : join(agentDir, "chat-cwd");
    mkdirSync(cwd, { recursive: true });
    const sessionDir = join(agentDir, "sessions", mode);
    mkdirSync(sessionDir, { recursive: true });
    const sessionManager = resume ? SessionManager.open(resume, sessionDir, cwd) : SessionManager.create(cwd, sessionDir);
    const session = await createBrowserAgentSession({
      cwd,
      agentDir,
      provider: settings.provider,
      apiKey: settings.apiKey,
      systemPrompt: withNetworkLog(mode === "local" ? LOCAL_PROMPT : CHAT_PROMPT, networkDir),
      extensions: extensions(mode),
      tools: toolNames(mode),
      sessionManager,
    });
    const sessionFile = sessionManager.getSessionFile() ?? "";
    // Text deltas are forwarded in ~30 Hz batches: one MessagePort message and one re-render per token
    // would be wasteful, and the final `message` event still carries the authoritative text.
    let deltaBuffer = "";
    let deltaTimer: NodeJS.Timeout | null = null;
    const flushDeltas = () => {
      if (deltaTimer) clearTimeout(deltaTimer);
      deltaTimer = null;
      if (!deltaBuffer) return;
      event({ kind: "text_delta", delta: deltaBuffer });
      deltaBuffer = "";
    };
    const queueDelta = (delta: string) => {
      deltaBuffer += delta;
      if (!deltaTimer) deltaTimer = setTimeout(flushDeltas, 33);
    };
    session.subscribe((e) => {
      if (e.type === "tool_execution_start" && e.toolCallId && e.toolName) {
        sessionStarts.set(e.toolCallId, Date.now());
        const started = e as { args?: unknown };
        event({ kind: "tool", phase: "start", callId: e.toolCallId, tool: e.toolName, input: summarise(started.args) });
        if (e.toolName === "write") starts.set(e.toolCallId, started.args);
      } else if (e.type === "tool_execution_end" && e.toolCallId && e.toolName) {
        const started = sessionStarts.get(e.toolCallId);
        event({ kind: "tool", phase: "end", callId: e.toolCallId, tool: e.toolName, output: summariseResult((e as { result?: unknown }).result), isError: Boolean(e.isError), durationMs: started ? Date.now() - started : undefined });
        // pi's built-in write tool is how markdown and HTML deliverables get produced.
        const writeArgs = starts.get(e.toolCallId) as { path?: unknown } | undefined;
        if (e.toolName === "write" && !e.isError && typeof writeArgs?.path === "string") {
          event({ kind: "file", path: resolve(settings.workspaceDir, writeArgs.path) });
        }
      } else if (e.type === "message_update" && (e as { assistantMessageEvent?: { type: string; delta?: string } }).assistantMessageEvent?.type === "text_delta") {
        queueDelta((e as { assistantMessageEvent: { delta: string } }).assistantMessageEvent.delta);
      } else if (e.type === "message_end" && e.message?.role === "assistant") {
        flushDeltas();
        const text = (e.message.content as { type: string; text?: string }[] | undefined)
          ?.filter((c) => c.type === "text")
          .map((c) => c.text ?? "")
          .join("");
        if (text) event({ kind: "message", text });
        // Assistant messages carry the provider's token counts; the panel shows a running total (A4).
        const usage = e.message.usage;
        if (usage) {
          event({ kind: "usage", input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite });
        }
      }
    });
    const entry = { session, sessionFile };
    conversations.set(mode, entry);
    return entry;
  }


  /** Settings changed: drop open conversations so the next prompt uses the new provider, key and blocklist. */
  function applySettings(next: AgentSettings): void {
    settings = next;
    for (const [mode, conversation] of conversations) {
      conversation.session.dispose();
      conversations.delete(mode);
    }
  }

  port.on("message", (message: { data: unknown }) => {
    const msg = message.data as HostToAgent;
    if (msg.type === "tabs") {
      adapter.setTabs(msg.tabs, msg.activeTabId);
      tabsArrived?.();
      tabsArrived = null;
    } else if (msg.type === "settings") {
      applySettings(msg.settings);
    } else if (msg.type === "reset") {
      for (const [mode, conversation] of conversations) {
        conversation.session.dispose();
        conversations.delete(mode);
      }
    } else if (msg.type === "cancel") {
      cancelRequested = true;
      for (const conversation of conversations.values()) void conversation.session.abort();
    } else if (msg.type === "prompt") {
      void (async () => {
        cancelRequested = false;
        try {
          // Resuming is explicit per prompt: a resumed conversation becomes the current one for its mode.
          const { session, sessionFile } = await openConversation(msg.mode, msg.resume);
          // Associate every turn before execution, even when reusing an open session and the prompt fails.
          if (sessionFile) event({ kind: "session", sessionFile, mode: msg.mode });
          const promptText = msg.resume ? `${msg.text}\n\n(Note: this continues an earlier conversation. Page state may have changed; call list_tabs before acting on a tab.)` : msg.text;
          await session.prompt(promptText);
          // pi resolves prompt() even when the model call failed; surface that instead of an empty "done".
          const last = session.messages.findLast((m) => m.role === "assistant");
          const failure = last && last.stopReason === "error" ? last.errorMessage || "model request failed" : null;
          if (cancelRequested) event({ kind: "cancelled", id: msg.id, sessionFile });
          else if (failure) event({ kind: "error", id: msg.id, message: failure });
          else event({ kind: "done", id: msg.id, text: (session.getLastAssistantText() ?? "").trim(), sessionFile });
        } catch (error) {
          event({ kind: "error", id: msg.id, message: String((error as Error)?.message ?? error) });
        }
      })();
    }
  });
  port.start();
  send({ type: "ready" });
}

/** Tool results can embed base64 screenshots; keep the detail readable by replacing long data blobs. */
function summariseResult(result: unknown): string | undefined {
  if (result === undefined) return undefined;
  const scrub = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
        out[key] = key === "data" && typeof inner === "string" && inner.length > 64 ? `[${inner.slice(0, 16)}…]` : scrub(inner);
      }
      return out;
    }
    return value;
  };
  const text = summarise(scrub(result), 400);
  // codemode returns child tool output as an escaped string, so scrub long base64 runs in the text too.
  return text?.replace(/[A-Za-z0-9+/]{120,}={0,2}/g, "[binary data]").slice(0, 400);
}

function summarise(args: unknown, max = 200): string | undefined {
  if (args === undefined) return undefined;
  let text: string;
  try {
    text = typeof args === "string" ? args : JSON.stringify(args);
  } catch {
    text = String(args);
  }
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// Entry side effect when started as a utility process.
const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
if (parentPort) startAgentWorker(parentPort);
