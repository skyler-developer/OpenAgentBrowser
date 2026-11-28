// Agent core on top of the pi SDK. Everything here is Electron-free and Playwright-free.
//
// The session factory bakes in the "switch off coding-agent defaults" list that was verified
// against pi 1.7.0: an explicit tool allowlist, in-memory settings and sessions, no discovered
// extensions/skills/prompt templates/context files, host-owned credentials, and a system prompt
// that replaces pi's default coding persona.

import {
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
  type AgentSession,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";

export { createBrowserTools, BROWSER_TOOL_NAMES, CHAT_TOOL_NAMES, COMPUTER_TOOL_NAMES, type BrowserToolsHost } from "./browser-tools.js";
export { createPermissionGate, type NavigationPolicy } from "./permission-gate.js";
export { createTerminalActionGate } from "./terminal-gate.js";
export { createDeliverableTools, DELIVERABLE_TOOL_NAMES, resolveDeliverablePath } from "./deliverables.js";
export { CHAT_PROMPT, LOCAL_PROMPT } from "./prompt.js";
export type { AgentEvent, AgentMode, AgentToHost, HostToAgent, TerminalCategory } from "./protocol.js";
export type { TabInfo } from "@oab/browser-adapter";

export interface BrowserAgentSessionOptions {
  /** Working directory pi reports in its prompt. Point it at an app-owned directory, not a user one. */
  cwd: string;
  /** Directory pi would use for its own state. Keep it app-owned; nothing is written there anyway. */
  agentDir: string;
  /** Demo-stage BYOK: one provider and its key, supplied by the host from the environment. */
  credentials: { provider: string; apiKey: string };
  /** Model id within the provider. Defaults to the first model the provider offers. */
  modelId?: string;
  /** The product's own system prompt. pi's default coding prompt is never used. */
  systemPrompt: string;
  /** Inline extensions (tools, hooks, commands). Nothing is discovered from disk. */
  extensions: ExtensionFactory[];
  /** Names of the tools that stay active. Everything else, including pi's defaults, is off. */
  tools: string[];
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

/** Creates a pi agent session with every coding-agent default switched off. */
export async function createBrowserAgentSession(options: BrowserAgentSessionOptions): Promise<AgentSession> {
  const { provider, apiKey } = options.credentials;
  const modelRuntime = await ModelRuntime.create({
    credentials: memoryCredentials(provider, apiKey),
    modelsPath: null,
    refreshOnCreate: false,
  });
  const models = await modelRuntime.getAvailable(provider);
  const model = (options.modelId && models.find((m) => m.id === options.modelId)) ?? models[0];
  if (!model) throw new Error(`no models available for provider "${provider}"`);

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
    sessionManager: SessionManager.inMemory(options.cwd),
    tools: options.tools,
  });
  return session;
}
