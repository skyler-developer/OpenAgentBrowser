// App settings on disk. Everything except the API key lives in plain settings.json under userData;
// the key is encrypted with Electron's safeStorage (OS keychain) and kept in a separate file.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { safeStorage } from "electron";
import type { AgentMode, ModelProviderSettings, SearchEngine, TabLayout, ThemePreference } from "../shared/ipc";
import { HISTORY_COLUMN_WIDTH, clampHistoryColumnWidth } from "../shared/history-column";

export interface AppSettings {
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
  /** Agent sidebar width in CSS pixels (matrix A1); the page area is laid out beside it. */
  panelWidth: number;
  /** New-tab history column width in CSS pixels; user-resizable by dragging its edge. */
  historyColumnWidth: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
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
  panelWidth: 360,
  historyColumnWidth: HISTORY_COLUMN_WIDTH.default,
};

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

/** Where this build keeps settings; passed in so this module stays testable. */
export class SettingsStore {
  constructor(private readonly userData: string) {}

  load(): AppSettings {
    const file = join(this.userData, "settings.json");
    const parsed = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Partial<AppSettings>) : {};
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      provider: { ...DEFAULT_SETTINGS.provider, ...(parsed.provider ?? {}) },
      blockedSites: parsed.blockedSites ?? [],
      theme: isThemePreference(parsed.theme) ? parsed.theme : DEFAULT_SETTINGS.theme,
      historyColumnWidth: clampHistoryColumnWidth(parsed.historyColumnWidth),
    };
  }

  save(settings: AppSettings): void {
    mkdirSync(this.userData, { recursive: true });
    writeFileSync(join(this.userData, "settings.json"), JSON.stringify(settings, null, 2));
  }

  /** The API key: encrypted on disk when the OS keychain is available; falls back to the environment. */
  async loadApiKey(): Promise<string | null> {
    const file = join(this.userData, "secrets.json");
    if (existsSync(file) && (await safeStorage.isAsyncEncryptionAvailable())) {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { apiKey?: string };
      if (parsed.apiKey) return (await safeStorage.decryptStringAsync(Buffer.from(parsed.apiKey, "base64"))).result;
    }
    return process.env.DEEPSEEK_API_KEY ?? null;
  }

  async saveApiKey(key: string): Promise<{ stored: boolean }> {
    // HTTP headers must be Latin-1; a key with spaces or non-ASCII characters (a pasted comment line,
    // quotes) can never work, so refuse it instead of storing a secret that fails on first use.
    if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("API Key 含有空格或非 ASCII 字符");
    mkdirSync(this.userData, { recursive: true });
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return { stored: false };
    const encrypted: Buffer = await safeStorage.encryptStringAsync(key);
    writeFileSync(join(this.userData, "secrets.json"), JSON.stringify({ apiKey: encrypted.toString("base64") }));
    return { stored: true };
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
