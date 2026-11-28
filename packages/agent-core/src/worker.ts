// Entry point of the agent utility process. Started by the shell with utilityProcess.fork(); it never
// imports Electron, it only uses the `process.parentPort` global that utility processes expose.
//
// Protocol: see ./protocol.ts. The process owns one BrowserAdapter (CDP connection to the shell) and
// one pi session per mode, each persisting across prompts so the agent remembers the conversation.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCodemodeExtension, type AgentSession } from "@earendil-works/pi-coding-agent";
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
  createDeliverableTools,
  createTerminalActionGate,
} from "./index.js";
import type { AgentMode, AgentToHost, HostToAgent } from "./protocol.js";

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
    void run(port, init.debuggingPort, init.provider, init.apiKey, init.workspaceDir);
  });
}

async function run(port: PortLike, debuggingPort: number, provider: string, apiKey: string, workspaceDir: string): Promise<void> {
  const send = (message: AgentToHost) => port.postMessage(message);
  const agentDir = mkdtempSync(join(tmpdir(), "oab-agent-"));
  const chatDir = mkdtempSync(join(tmpdir(), "oab-chat-"));
  const adapter = await BrowserAdapter.connect({ debuggingPort });

  // The shell pushes the tab registry on every change; a tool that needs it can also ask for a fresh copy.
  let tabsArrived: (() => void) | null = null;
  let cancelRequested = false;
  const requestTabs = () =>
    new Promise<void>((resolve) => {
      tabsArrived = resolve;
      send({ type: "tabs.request" });
    });

  const sessionStarts = new Map<string, number>();
  const sessions = new Map<AgentMode, Promise<AgentSession>>();
  const reportFile = (requested: string) => send({ type: "event", event: { kind: "file", path: resolve(workspaceDir, requested) } });

  // One session per mode: the tool set and the system prompt differ, and each keeps its own memory.
  function sessionFor(mode: AgentMode): Promise<AgentSession> {
    const existing = sessions.get(mode);
    if (existing) return existing;
    const created = createBrowserAgentSession({
      cwd: mode === "local" ? workspaceDir : chatDir,
      agentDir,
      credentials: { provider, apiKey },
      systemPrompt: mode === "local" ? LOCAL_PROMPT : CHAT_PROMPT,
      extensions:
        mode === "local"
          ? [
              createBrowserTools({ adapter, refreshTabs: requestTabs }),
              createDeliverableTools({ workspaceDir, onFile: (path) => send({ type: "event", event: { kind: "file", path } }) }),
              createTerminalActionGate({
                adapter,
                onHandoff: (info) => send({ type: "event", event: { kind: "handoff", callId: "", ...info } }),
              }),
              createCodemodeExtension({ mode: "on" }),
            ]
          : [createBrowserTools({ adapter, refreshTabs: requestTabs })],
      tools: mode === "local" ? [...BROWSER_TOOL_NAMES, ...COMPUTER_TOOL_NAMES, ...DELIVERABLE_TOOL_NAMES, "codemode"] : [...CHAT_TOOL_NAMES],
    }).then((session) => {
      session.subscribe((event) => {
        const e = event as { type: string; toolCallId?: string; toolName?: string; args?: unknown; isError?: boolean; message?: { role?: string; content?: unknown } };
        if (e.type === "tool_execution_start" && e.toolCallId && e.toolName) {
          sessionStarts.set(e.toolCallId, Date.now());
          send({ type: "event", event: { kind: "tool", phase: "start", callId: e.toolCallId, tool: e.toolName, input: summarise(e.args) } });
        } else if (e.type === "tool_execution_end" && e.toolCallId && e.toolName) {
          const started = sessionStarts.get(e.toolCallId);
          send({
            type: "event",
            event: { kind: "tool", phase: "end", callId: e.toolCallId, tool: e.toolName, isError: Boolean(e.isError), durationMs: started ? Date.now() - started : undefined },
          });
          // pi's built-in write tool is how markdown and HTML deliverables get produced.
          if (e.toolName === "write" && !e.isError && typeof (e.args as { path?: unknown } | undefined)?.path === "string") reportFile((e.args as { path: string }).path);
        } else if (e.type === "message_end" && e.message?.role === "assistant") {
          const text = (e.message.content as { type: string; text?: string }[] | undefined)
            ?.filter((c) => c.type === "text")
            .map((c) => c.text ?? "")
            .join("");
          if (text) send({ type: "event", event: { kind: "message", text } });
        }
      });
      return session;
    });
    sessions.set(mode, created);
    return created;
  }

  port.on("message", (event: { data: unknown }) => {
    const msg = event.data as HostToAgent;
    if (msg.type === "tabs") {
      adapter.setTabs(msg.tabs, msg.activeTabId);
      tabsArrived?.();
      tabsArrived = null;
    } else if (msg.type === "cancel") {
      cancelRequested = true;
      for (const [mode, pending] of sessions) void pending.then((s) => s.abort(), () => sessions.delete(mode));
    } else if (msg.type === "prompt") {
      void (async () => {
        cancelRequested = false;
        try {
          const s = await sessionFor(msg.mode);
          await s.prompt(msg.text);
          if (cancelRequested) send({ type: "event", event: { kind: "cancelled", id: msg.id } });
          else send({ type: "event", event: { kind: "done", id: msg.id, text: (s.getLastAssistantText() ?? "").trim() } });
        } catch (error) {
          send({ type: "event", event: { kind: "error", id: msg.id, message: String((error as Error)?.message ?? error) } });
        }
      })();
    }
  });
  port.start();
  send({ type: "ready" });
}

function summarise(args: unknown): string | undefined {
  if (args === undefined) return undefined;
  const text = typeof args === "string" ? args : JSON.stringify(args);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

// Entry side effect when started as a utility process.
const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
if (parentPort) startAgentWorker(parentPort);
