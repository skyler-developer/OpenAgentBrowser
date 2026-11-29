// Agent core on top of the pi SDK. Everything here is Electron-free and Playwright-free.
//
// The session factory bakes in the "switch off coding-agent defaults" list that was verified
// against pi 1.7.0: an explicit tool allowlist, in-memory settings, no discovered
// extensions/skills/prompt templates/context files, host-owned credentials, and a system prompt
// that replaces pi's default coding persona. Conversations themselves are persisted when the caller
// passes a file-backed SessionManager.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
  type AgentSession,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import type { ModelProviderSettings } from "./protocol.js";

export { createBrowserTools, BROWSER_TOOL_NAMES, CHAT_TOOL_NAMES, COMPUTER_TOOL_NAMES, type BrowserToolsHost } from "./browser-tools.js";
export { createPermissionGate, type NavigationPolicy } from "./permission-gate.js";
export { createSiteBlocklist } from "./site-blocklist.js";
export { createTerminalActionGate } from "./terminal-gate.js";
export { createDeliverableTools, DELIVERABLE_TOOL_NAMES, resolveDeliverablePath } from "./deliverables.js";
export { CHAT_PROMPT, LOCAL_PROMPT, networkLogSection, withNetworkLog } from "./prompt.js";
export type { AgentEvent, AgentMode, AgentSettings, AgentToHost, HostToAgent, ModelProviderSettings, TerminalCategory } from "./protocol.js";
export type { TabInfo } from "@oab/browser-adapter";

export interface BrowserAgentSessionOptions {
  /** Working directory pi reports in its prompt. Point it at an app-owned directory, not a user one. */
  cwd: string;
  /** Directory pi would use for its own state. Keep it app-owned. */
  agentDir: string;
  /** Model provider and key, supplied by the host from its settings. */
  provider: ModelProviderSettings;
  apiKey: string;
  /** The product's own system prompt. pi's default coding prompt is never used. */
  systemPrompt: string;
  /** Inline extensions (tools, hooks, commands). Nothing is discovered from disk. */
  extensions: ExtensionFactory[];
  /** Names of the tools that stay active. Everything else, including pi's defaults, is off. */
  tools: string[];
  /** File-backed to persist the conversation, in-memory otherwise. */
  sessionManager?: SessionManager;
}

/** Minimal in-memory credential store; the host owns credential storage, not pi. */
function memoryCredentials(provider: string, apiKey: string) {
  let entry: { type: "api_key"; key: string } | undefined = { type: "api_key", key: apiKey };
  return {
    async read(providerId: string) {
      return providerId === provider ? entry : undefined;
    },
    async list() {
      return entry ? [{ providerId: provider, type: entry.type }] : [];
    },
    async modify(providerId: string, update: (current: typeof entry) => Promise<typeof entry>) {
      if (providerId === provider) entry = await update(entry);
      return entry;
    },
    async delete(providerId: string) {
      if (providerId === provider) entry = undefined;
    },
  };
}

/** Writes pi's models.json for a custom OpenAI-compatible provider (no key inside; credentials come from the host). */
function writeModelsConfig(agentDir: string, provider: ModelProviderSettings): string {
  const path = join(agentDir, "models.json");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({
      providers: {
        [provider.id]: {
          name: provider.name,
          baseUrl: provider.baseUrl,
          api: provider.api ?? "openai-completions",
          models: [
            {
              id: provider.model,
              name: provider.name,
              input: ["text", "image"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128000,
              maxTokens: 16384,
            },
          ],
        },
      },
    }),
  );
  return path;
}

/** Creates a pi agent session with every coding-agent default switched off. */
export async function createBrowserAgentSession(options: BrowserAgentSessionOptions): Promise<AgentSession> {
  const { provider, apiKey } = options;
  const modelRuntime = await ModelRuntime.create({
    credentials: memoryCredentials(provider.id, apiKey),
    modelsPath: provider.baseUrl ? writeModelsConfig(options.agentDir, provider) : null,
    refreshOnCreate: false,
  });
  const models = await modelRuntime.getAvailable(provider.id);
  // Strict: pi otherwise substitutes the provider's default model for an unknown id, and the user
  // picked this one explicitly.
  const model = models.find((m) => m.id === provider.model);
  if (!model) throw new Error(`模型 ${provider.model} 不在提供商 ${provider.id} 的模型列表中`);

  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd: options.cwd,
    agentDir: options.agentDir,
    settingsManager,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: options.systemPrompt,
    extensionFactories: options.extensions,
  });
  await resourceLoader.reload();

  const { session } = await createAgentSession({
    cwd: options.cwd,
    agentDir: options.agentDir,
    modelRuntime,
    model,
    resourceLoader,
    settingsManager,
    sessionManager: options.sessionManager ?? SessionManager.inMemory(options.cwd),
    tools: options.tools,
  });
  return session;
}
