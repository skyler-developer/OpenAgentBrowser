import { useEffect, useRef, useState } from "react";
import type { AgentMode, AppSettingsView, SearchEngine, TabLayout, ThemePreference } from "../../shared/ipc";

import { PluginSettings } from "./installed-plugin-ui/PluginUi";

type Section = "ai" | "appearance" | "privacy" | "shortcuts" | "plugins";

const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: "ai", label: "AI 与 Agent" },
  { id: "appearance", label: "外观与行为" },
  { id: "privacy", label: "隐私与安全" },
  { id: "shortcuts", label: "快捷键与手势" },
  { id: "plugins", label: "插件" },
];

/** Read-only shortcut reference (matrix S1); the source of truth is the app menu + matrix C9/D3/E2. */
const SHORTCUTS: Array<[string, string]> = [
  ["⌘T / ⌘W", "新建标签 / 关闭标签"],
  ["⇧⌘T", "恢复最近关闭的标签"],
  ["⌘1–⌘8 / ⌘9", "选择第 n 个标签 / 最后一个标签"],
  ["⌃⇥ / ⌃⇧⇥", "切换到下一个 / 上一个标签"],
  ["⌘L", "聚焦地址栏"],
  ["⌘⇧L", "折叠标签栏（垂直布局）"],
  ["⌘\\", "显示 / 隐藏 Agent 面板"],
  ["⌘F / ⌘G", "页内查找 / 下一个匹配"],
  ["⌘D / ⇧⌘B", "收藏当前页 / 显示书签栏"],
  ["⌘Y / ⌘⇧J", "历史记录 / 下载内容"],
  ["⌘P", "打印"],
  ["⌘R / ⇧⌘R", "刷新 / 硬刷新"],
  ["⌘[ / ⌘]", "后退 / 前进"],
  ["⌘+ / ⌘- / ⌘0", "放大 / 缩小 / 实际大小"],
];

// Settings page (matrix S1): left section nav, chrome://settings-style groups. Covers the page area
// while open; the shell hides the page views.
export function SettingsPage({ railWidth, onClose, productPluginOptions }: {
  railWidth: number;
  onClose: () => void;
  productPluginOptions: readonly { id: string; label: string; description: string; enabled: boolean; toggle: () => void }[];
}) {
  const [section, setSection] = useState<Section>("ai");
  const [view, setView] = useState<AppSettingsView | null>(null);
  const [providerId, setProviderId] = useState("deepseek");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [defaultMode, setDefaultMode] = useState<AgentMode>("chat");
  const [workspaceDir, setWorkspaceDir] = useState("");
  const [blocked, setBlocked] = useState("");
  const [warnQuit, setWarnQuit] = useState(false);
  const [searchEngine, setSearchEngine] = useState<SearchEngine>("google");
  const [fullUrls, setFullUrls] = useState(false);
  const [tabLayout, setTabLayout] = useState<TabLayout>("horizontal");
  const [key, setKey] = useState("");
  const [status, setStatus] = useState("");

  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState("");
  const actionPending = useRef(false);
  const [pendingTheme, setPendingTheme] = useState<ThemePreference | null>(null);
  const [themeStatus, setThemeStatus] = useState("");
  const themeRequest = useRef(0);

  useEffect(() => {
    let active = true;
    let latestTheme: ThemePreference | undefined;
    const offTheme = window.oab.settings.onThemeChanged((theme) => {
      latestTheme = theme;
      setView((current) => current && { ...current, theme });
    });
    void window.oab.settings.get().then((v) => {
      if (!active) return;
      setView({ ...v, theme: latestTheme ?? v.theme });
      setProviderId(v.provider.id === "deepseek" ? "deepseek" : "custom");
      setBaseUrl(v.provider.baseUrl ?? "");
      setModel(v.provider.model);
      setDefaultMode(v.defaultMode);
      setWorkspaceDir(v.workspaceDir);
      setBlocked(v.blockedSites.join("\n"));
      setWarnQuit(v.warnBeforeQuit);
      setSearchEngine(v.searchEngine);
      setFullUrls(v.alwaysShowFullUrls);
      setTabLayout(v.tabLayout);
    }).catch(() => {
      if (active) setLoadError("设置加载失败，请重试。插件和快捷键仍可查看。");
    });
    return () => {
      active = false;
      offTheme();
    };
  }, [loadAttempt]);

  const changeTheme = async (theme: ThemePreference) => {
    const request = ++themeRequest.current;
    setPendingTheme(theme);
    setThemeStatus("正在保存主题…");
    try {
      await window.oab.settings.setTheme(theme);
      if (request === themeRequest.current) setThemeStatus("主题已保存到本机。");
    } catch {
      if (request === themeRequest.current) setThemeStatus("主题切换失败，请重新选择。");
    } finally {
      if (request === themeRequest.current) setPendingTheme(null);
    }
  };

  const runAction = async (label: string, action: () => Promise<void>) => {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(label);
    setStatus("");
    try {
      await action();
    } catch {
      setStatus(`${label}失败，请重试。输入已保留。`);
    } finally {
      actionPending.current = false;
      setBusy("");
    }
  };

  const save = () => runAction("保存设置", async () => {
    await window.oab.settings.save({
      provider: providerId === "deepseek" ? { id: "deepseek", name: "DeepSeek", model } : { id: "custom", name: "Custom (OpenAI compatible)", baseUrl, api: "openai-completions", model },
      defaultMode,
      workspaceDir,
      blockedSites: blocked.split("\n").map((s) => s.trim()).filter(Boolean),
      warnBeforeQuit: warnQuit,
      searchEngine,
      alwaysShowFullUrls: fullUrls,
      tabLayout,
    });
    setStatus("设置已保存");
  });

  const saveKey = () => runAction("保存 Key", async () => {
    const submittedKey = key;
    const result = await window.oab.settings.setApiKey(submittedKey.trim());
    if (result.stored) setKey((current) => current === submittedKey ? "" : current);
    setStatus(result.stored ? "Key 已加密保存" : "系统钥匙串不可用，Key 未保存（将继续使用环境变量）");
    setView((v) => (v ? { ...v, hasApiKey: result.stored } : v));
  });

  const pickDirectory = () => runAction("选择交付目录", async () => {
    const originalDir = workspaceDir;
    const dir = await window.oab.settings.pickDirectory();
    if (dir) setWorkspaceDir((current) => current === originalDir ? dir : current);
  });

  const clearBrowsingData = () => runAction("清除浏览数据", async () => {
    await window.oab.settings.clearBrowsingData();
    setStatus("已清除浏览数据");
  });

  return (
    <div className="settings" style={{ left: railWidth }} role="dialog" aria-label="设置" tabIndex={-1}>
      <div className="settings-head">
        <h2>设置</h2>
        <button className="nav" onClick={onClose} aria-label="Close settings" title="关闭设置（Esc）"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分组">
          {SECTIONS.map((item) => (
            <button key={item.id} className={section === item.id ? "on" : ""} aria-current={section === item.id ? "page" : undefined} onClick={() => setSection(item.id)}>
              {item.label}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          {!view && section !== "plugins" && section !== "shortcuts" ? (
            <div className="surface-state" role={loadError ? "alert" : "status"} aria-busy={!loadError}>
              <p className="surface-state-title">{loadError ? "设置加载失败" : "正在加载设置…"}</p>
              {loadError ? <><p>{loadError}</p><button className="surface-state-action" onClick={() => { setLoadError(""); setLoadAttempt((attempt) => attempt + 1); }}>重新加载设置</button></> : null}
            </div>
          ) : null}
          {view && section === "ai" ? (
            <>
              <section>
                <h3>模型</h3>
                <label htmlFor="settings-provider">提供商</label>
                <select id="settings-provider" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
                  <option value="deepseek">DeepSeek</option>
                  <option value="custom">OpenAI 兼容（自定义）</option>
                </select>
                {providerId === "custom" ? (
                  <>
                    <label htmlFor="settings-base-url">Base URL</label>
                    <input id="settings-base-url" spellCheck={false} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" />
                  </>
                ) : null}
                <label htmlFor="settings-model">模型 ID</label>
                <input id="settings-model" spellCheck={false} value={model} onChange={(e) => setModel(e.target.value)} placeholder={providerId === "deepseek" ? "deepseek-flash" : "model-name"} />
                <label htmlFor="settings-api-key">
                  API Key {view?.hasApiKey ? <span className="ok">已保存</span> : <span className="warn">未设置</span>}
                </label>
                <div className="row">
                  <input id="settings-api-key" type="password" autoComplete="off" aria-describedby="settings-key-hint" value={key} onChange={(e) => setKey(e.target.value)} placeholder={view?.hasApiKey ? "••••••••（输入新 Key 以替换）" : "sk-…"} />
                  <button onClick={() => void saveKey()} disabled={!key.trim() || !!busy}>{busy === "保存 Key" ? "正在保存 Key…" : "保存 Key"}</button>
                </div>
                <p id="settings-key-hint" className="hint">{!view.keyStorageAvailable ? "系统钥匙串不可用：Key 无法加密保存，将回退到环境变量。" : "输入 Key 后可保存；留空不会替换已有 Key。"}</p>
              </section>
              <section>
                <h3>Agent</h3>
                <label htmlFor="settings-default-mode">默认模式</label>
                <select id="settings-default-mode" value={defaultMode} onChange={(e) => setDefaultMode(e.target.value as AgentMode)}>
                  <option value="chat">对话（只读）</option>
                  <option value="local">本机（无约束）</option>
                </select>
                <label htmlFor="settings-workspace">交付目录</label>
                <div className="row">
                  <input id="settings-workspace" value={workspaceDir} onChange={(e) => setWorkspaceDir(e.target.value)} />
                  <button onClick={() => void pickDirectory()} disabled={!!busy}>{busy === "选择交付目录" ? "正在选择…" : "选择目录…"}</button>
                </div>
              </section>
            </>
          ) : null}

          {view && section === "appearance" ? (
            <section>
              <h3>外观与行为</h3>
              <label htmlFor="settings-theme">主题</label>
              <select id="settings-theme" aria-describedby="settings-theme-hint" value={pendingTheme ?? view.theme} onChange={(e) => void changeTheme(e.target.value as ThemePreference)}>
                <option value="system">跟随系统</option>
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </select>
              <p id="settings-theme-hint" className="hint">选择后立即生效，无需点击保存。</p>
              <div className="hint" role="status">{themeStatus}</div>
              <label htmlFor="settings-tab-layout">标签页布局</label>
              <select id="settings-tab-layout" value={tabLayout} onChange={(e) => setTabLayout(e.target.value as TabLayout)}>
                <option value="horizontal">水平（Chrome / Tabbit 形态，默认）</option>
                <option value="vertical">垂直（左侧图标栏，⌘⇧L 折叠）</option>
              </select>
              <label htmlFor="settings-search-engine">默认搜索引擎</label>
              <select id="settings-search-engine" value={searchEngine} onChange={(e) => setSearchEngine(e.target.value as SearchEngine)}>
                <option value="google">Google</option>
                <option value="duckduckgo">DuckDuckGo</option>
                <option value="bing">Bing</option>
              </select>
              <label className="checkbox-row">
                <input type="checkbox" checked={fullUrls} onChange={(e) => setFullUrls(e.target.checked)} />
                地址栏始终显示完整 URL（与「显示」菜单同一开关）
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={warnQuit} onChange={(e) => setWarnQuit(e.target.checked)} />
                退出前确认（⌘Q）
              </label>
              <p className="hint">与 Chrome 的「按住 ⌘Q 确认」不同，这里弹确认框（菜单栏同一开关）。</p>
            </section>
          ) : null}

          {view && section === "privacy" ? (
            <>
              <section>
                <h3>AI 不可访问的网站</h3>
                <p id="settings-blocked-hint" className="hint">每行一个域名（含子域名）。名单里的网站在对话和本机模式下都不会被 Agent 打开或读取。</p>
                <textarea aria-label="AI 不可访问的网站" aria-describedby="settings-blocked-hint" value={blocked} onChange={(e) => setBlocked(e.target.value)} rows={5} placeholder={"bank.example.com\ninternal.example.com"} />
              </section>
              <section>
                <h3>浏览数据</h3>
                <p className="hint">主会话会像普通浏览器一样保留登录状态。清除后所有网站退出登录，任务历史与浏览历史记录保留。</p>
                <button onClick={() => void clearBrowsingData()} disabled={!!busy}>{busy === "清除浏览数据" ? "正在清除…" : "清除浏览数据"}</button>
              </section>
            </>
          ) : null}

          {section === "plugins" && <>
            {productPluginOptions.length > 0 && <section>
              <h3>内置可选插件</h3>
              {productPluginOptions.map(({ id, label, description, enabled, toggle }) => (
                <div className="plugin-settings-entry" key={id}>
                  <label><input type="checkbox" checked={enabled} onChange={toggle} /> {label}</label>
                  <p className="hint">{description}（仅当前窗口）</p>
                </div>
              ))}
            </section>}
            <PluginSettings />
          </>}

          {section === "shortcuts" ? (
            <section>
              <h3>快捷键</h3>
              <table className="shortcut-table" aria-label="浏览器快捷键参考">
                <tbody>
                  {SHORTCUTS.map(([keys, description]) => (
                    <tr key={keys}>
                      <td>{keys}</td>
                      <td>{description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}
        </div>
      </div>
      {section !== "plugins" && <div className="settings-foot">
        <span className="status-text" role="status" aria-live="polite">{busy ? `${busy}…` : status}</span>
        <button className="send" onClick={() => void save()} disabled={!view || !!busy}>{busy === "保存设置" ? "正在保存…" : "保存"}</button>
      </div>}
    </div>
  );
}
