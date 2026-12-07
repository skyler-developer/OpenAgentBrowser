// App settings on disk. Everything except provider API keys lives in plain settings.json under
// userData; keys are encrypted with the OS keychain (via ./keychain.ts) and kept in a separate
// secrets.json, one slot per provider id. Loading an old single-provider layout migrates it in place:
// the old global key moves to the old provider's slot and the old "custom" endpoint becomes one
// custom provider. SettingsStore itself stays Electron-free so node:test can drive it with a fake
// keychain.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LAYOUT, type AgentMode, type CustomProviderConfig, type ModelProviderSettings, type SearchEngine, type TabLayout, type ThemePreference } from "../shared/ipc";
import { HISTORY_COLUMN_WIDTH, clampHistoryColumnWidth } from "../shared/history-column";

/** Encrypts/decrypts provider keys; the safeStorage-backed adapter lives in ./keychain.ts. */
export interface KeyEncryption {
  isAvailable(): Promise<boolean>;
  encrypt(plain: string): Promise<Buffer>;
  decrypt(encrypted: Buffer): Promise<string>;
}

export interface AppSettings {
  /** Default model for new conversations: a built-in provider id or a custom provider id. */
  selectedModel: { providerId: string; modelId: string };
  /** Last model picked per provider, so switching back restores the previous choice. */
  modelByProvider: Record<string, string>;
  /** User-defined providers; the built-in catalog is never copied into settings. */
  customProviders: CustomProviderConfig[];
  /** Legacy single-provider shape the current settings page still edits; derived from the fields above. */
  provider: ModelProviderSettings;
  defaultMode: AgentMode;
  workspaceDir: string;
  /** Domains the agent may not touch; one per line in the settings page. */
  blockedSites: string[];
  /** Chrome's app-menu option: confirm before Cmd-Q quits while windows are open. */
  warnBeforeQuit: boolean;
  /** Default search engine (matrix decision: Google, switchable, no commercial tie). */
  searchEngine: SearchEngine;
  /** View menu's Always Show Full URLs (matrix D8). */
  alwaysShowFullUrls: boolean;
  /** Bookmarks bar visible under the top bar (matrix H5). */
  showBookmarksBar: boolean;
  /** Tab strip placement: horizontal (Chrome-like, default) or the left vertical rail. */
  tabLayout: TabLayout;
  theme: ThemePreference;
  /** Preferred sidebar width in CSS pixels; each window applies its own size limit. */
  panelWidth: number;
  /** New-tab history column width in CSS pixels; user-resizable by dragging its edge. */
  historyColumnWidth: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  selectedModel: { providerId: "deepseek", modelId: "deepseek-flash" },
  modelByProvider: {},
  customProviders: [],
  provider: { id: "deepseek", name: "DeepSeek", model: "deepseek-flash" },
  defaultMode: "chat",
  workspaceDir: join(homedir(), "Downloads", "OpenAgentBrowser"),
  blockedSites: [],
  warnBeforeQuit: false,
  searchEngine: "google",
  alwaysShowFullUrls: false,
  // Tabbit shows the bookmarks bar by default and the three-row header is the target UI shape.
  showBookmarksBar: true,
  tabLayout: "horizontal",
  theme: "system",
  panelWidth: LAYOUT.sidebarWidth,
  historyColumnWidth: HISTORY_COLUMN_WIDTH.default,
};

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

interface LegacySettingsFile extends Partial<AppSettings> {
  provider?: ModelProviderSettings;
}

/** Extracts { selectedModel, customProviders } from a parsed file, migrating the old single-provider
 * layout: the old "custom" OpenAI-compatible endpoint becomes one custom provider with its model. */
function migrateModelSelection(parsed: LegacySettingsFile): { selectedModel: AppSettings["selectedModel"]; customProviders: CustomProviderConfig[] } {
  const selected = parsed.selectedModel as { providerId?: unknown; modelId?: unknown } | undefined;
  if (
    selected &&
    typeof selected.providerId === "string" && selected.providerId.length > 0 && selected.providerId.length <= 64 &&
    typeof selected.modelId === "string" && selected.modelId.length > 0 && selected.modelId.length <= 256
  ) {
    const customProviders = Array.isArray(parsed.customProviders) ? parsed.customProviders : [];
    return { selectedModel: { providerId: selected.providerId, modelId: selected.modelId }, customProviders };
  }
  const legacy = parsed.provider;
  if (legacy && typeof legacy.id === "string" && legacy.id && typeof legacy.model === "string" && legacy.model) {
    if (legacy.id === "custom" && typeof legacy.baseUrl === "string" && legacy.baseUrl) {
      const provider: CustomProviderConfig = {
        id: "custom",
        name: legacy.name?.trim() || "自定义供应商",
        baseUrl: legacy.baseUrl,
        api: legacy.api === "anthropic-messages" ? "anthropic-messages" : "openai-completions",
        models: [{ id: legacy.model }],
      };
      return { selectedModel: { providerId: provider.id, modelId: legacy.model }, customProviders: [provider] };
    }
    return { selectedModel: { providerId: legacy.id, modelId: legacy.model }, customProviders: [] };
  }
  return { selectedModel: DEFAULT_SETTINGS.selectedModel, customProviders: [] };
}

/** The legacy `provider` field as the current settings page still shows it; derived, never authoritative. */
export function legacyProviderView(settings: Pick<AppSettings, "selectedModel" | "customProviders" | "provider">): ModelProviderSettings {
  const { providerId, modelId } = settings.selectedModel;
  const custom = settings.customProviders.find((provider) => provider.id === providerId);
  if (custom) {
    return { id: custom.id, name: custom.name, baseUrl: custom.baseUrl, api: custom.api, model: modelId };
  }
  const name = settings.provider.id === providerId && settings.provider.name ? settings.provider.name : providerId;
  return { id: providerId, name, model: modelId };
}

/** The provider/model/key configuration the agent process needs: one provider, one model, no key map. */
export function resolveAgentProvider(settings: Pick<AppSettings, "selectedModel" | "customProviders" | "provider">): ModelProviderSettings {
  const { providerId, modelId } = settings.selectedModel;
  const custom = settings.customProviders.find((provider) => provider.id === providerId);
  if (custom) {
    return {
      id: custom.id,
      name: custom.name,
      baseUrl: custom.baseUrl,
      api: custom.api,
      model: modelId,
      custom: { baseUrl: custom.baseUrl, api: custom.api, authStyle: custom.authStyle, models: custom.models },
    };
  }
  const name = settings.provider.id === providerId && settings.provider.name ? settings.provider.name : providerId;
  return { id: providerId, name, model: modelId };
}

interface SecretsFile {
  /** Pre-migration single key; moved into `keys` on first load. */
  apiKey?: string;
  /** provider id -> base64-encrypted key. */
  keys?: Record<string, string>;
}

/** Where this build keeps settings; passed in so this module stays testable. */
export class SettingsStore {
  private readonly userData: string;
  private readonly encryption: KeyEncryption;

  constructor(userData: string, encryption: KeyEncryption) {
    this.userData = userData;
    this.encryption = encryption;
  }

  private get secretsFile(): string {
    return join(this.userData, "secrets.json");
  }

  load(): AppSettings {
    const file = join(this.userData, "settings.json");
    const parsed = (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as LegacySettingsFile) : {}) as LegacySettingsFile;
    const { selectedModel, customProviders } = migrateModelSelection(parsed);
    const modelByProvider: Record<string, string> = {};
    if (parsed.modelByProvider && typeof parsed.modelByProvider === "object") {
      for (const [providerId, modelId] of Object.entries(parsed.modelByProvider as Record<string, unknown>)) {
        if (typeof providerId !== "string" || typeof modelId !== "string" || Object.keys(modelByProvider).length >= 200) continue;
        modelByProvider[providerId] = modelId;
      }
    }
    modelByProvider[selectedModel.providerId] = selectedModel.modelId;
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      selectedModel,
      modelByProvider,
      customProviders,
      provider: legacyProviderView({ selectedModel, customProviders, provider: parsed.provider ?? DEFAULT_SETTINGS.provider }),
      blockedSites: parsed.blockedSites ?? [],
      theme: isThemePreference(parsed.theme) ? parsed.theme : DEFAULT_SETTINGS.theme,
      historyColumnWidth: clampHistoryColumnWidth(parsed.historyColumnWidth),
    };
    this.migrateSecrets(parsed.provider?.id ?? selectedModel.providerId);
    return settings;
  }

  save(settings: AppSettings): void {
    mkdirSync(this.userData, { recursive: true });
    writeFileSync(join(this.userData, "settings.json"), JSON.stringify(settings, null, 2));
  }

  /** One-time migration of the pre-multi-provider secrets.json: the single encrypted key moves to
   * the old settings' provider slot before the legacy field is dropped. Never touches settings.json. */
  private migrateSecrets(oldProviderId: string): void {
    const file = this.secretsFile;
    if (!existsSync(file)) return;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as SecretsFile;
    if (parsed.apiKey === undefined || parsed.keys) return;
    const keys: Record<string, string> = { [oldProviderId]: parsed.apiKey };
    mkdirSync(this.userData, { recursive: true });
    writeFileSync(file, JSON.stringify({ keys }));
  }

  private readSecrets(): SecretsFile {
    const file = this.secretsFile;
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as SecretsFile) : {};
  }

  private writeSecrets(secrets: SecretsFile): void {
    mkdirSync(this.userData, { recursive: true });
    writeFileSync(this.secretsFile, JSON.stringify(secrets));
  }

  /** Provider ids with a stored key, without decrypting anything. */
  listStoredKeys(): string[] {
    return Object.keys(this.readSecrets().keys ?? {});
  }

  /** A provider's key: encrypted on disk when the OS keychain is available; DeepSeek falls back to
   * the development environment key so `pnpm dev` works before the settings page is visited. */
  async loadApiKey(providerId: string): Promise<string | null> {
    if (typeof providerId !== "string" || !providerId) return null;
    const stored = this.readSecrets().keys?.[providerId];
    if (stored && (await this.encryption.isAvailable())) {
      const decrypted = await this.encryption.decrypt(Buffer.from(stored, "base64"));
      return decrypted || null;
    }
    if (providerId === "deepseek") return process.env.DEEPSEEK_API_KEY ?? null;
    return null;
  }

  async saveApiKey(providerId: string, key: string): Promise<{ stored: boolean }> {
    // HTTP headers must be Latin-1; a key with spaces or non-ASCII characters (a pasted comment
    // line, quotes) can never work, so refuse it instead of storing a secret that fails on first use.
    if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("API Key 含有空格或非 ASCII 字符");
    if (typeof providerId !== "string" || !providerId || providerId.length > 64) throw new Error("无效的供应商 ID");
    if (!(await this.encryption.isAvailable())) return { stored: false };
    const encrypted: Buffer = await this.encryption.encrypt(key);
    const secrets = this.readSecrets();
    this.writeSecrets({ keys: { ...secrets.keys, [providerId]: encrypted.toString("base64") } });
    return { stored: true };
  }

  async clearApiKey(providerId: string): Promise<void> {
    if (typeof providerId !== "string" || !providerId) return;
    const secrets = this.readSecrets();
    const keys = { ...secrets.keys };
    delete keys[providerId];
    this.writeSecrets({ keys });
  }
}

/** Development convenience: the repo's .env, so `pnpm dev` works before the settings page is visited. */
export function loadDevEnv(app: { getAppPath(): string }): void {
  const candidates = [join(app.getAppPath(), ".env"), join(app.getAppPath(), "../../.env")];
  for (const file of candidates) {
    if (existsSync(file)) {
      process.loadEnvFile(file);
      break;
    }
  }
}
