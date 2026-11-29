import { useEffect, useState } from "react";
import type { AgentMode, AppSettingsView, SearchEngine, TabLayout } from "../../shared/ipc";

type Section = "ai" | "appearance" | "privacy" | "shortcuts";

const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: "ai", label: "AI 与 Agent" },
  { id: "appearance", label: "外观与行为" },
  { id: "privacy", label: "隐私与安全" },
  { id: "shortcuts", label: "快捷键与手势" },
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
export function SettingsPage({ railWidth, onClose }: { railWidth: number; onClose: () => void }) {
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

  useEffect(() => {
    void window.oab.settings.get().then((v) => {
      setView(v);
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
    });
  }, []);

  const save = async () => {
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
    setStatus("已保存");
    window.setTimeout(() => setStatus(""), 1500);
  };

  const saveKey = async () => {
    try {
      const result = await window.oab.settings.setApiKey(key.trim());
      setKey("");
      setStatus(result.stored ? "Key 已加密保存" : "系统钥匙串不可用，Key 未保存（将继续使用环境变量）");
      setView((v) => (v ? { ...v, hasApiKey: result.stored } : v));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="settings" style={{ left: railWidth }}>
      <div className="settings-head">
        <h2>设置</h2>
        <button className="nav" onClick={onClose} aria-label="Close settings">✕</button>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分组">
          {SECTIONS.map((item) => (
            <button key={item.id} className={section === item.id ? "on" : ""} onClick={() => setSection(item.id)}>
              {item.label}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          {section === "ai" ? (
            <>
              <section>
                <h3>模型</h3>
                <label>提供商</label>
                <select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
                  <option value="deepseek">DeepSeek</option>
                  <option value="custom">OpenAI 兼容（自定义）</option>
                </select>
                {providerId === "custom" ? (
                  <>
                    <label>Base URL</label>
                    <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" />
                  </>
                ) : null}
                <label>模型 ID</label>
                <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={providerId === "deepseek" ? "deepseek-flash" : "model-name"} />
                <label>
                  API Key {view?.hasApiKey ? <span className="ok">已保存</span> : <span className="warn">未设置</span>}
                </label>
                <div className="row">
                  <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={view?.hasApiKey ? "••••••••（输入新 Key 以替换）" : "sk-…"} />
                  <button onClick={() => void saveKey()} disabled={!key.trim()}>保存 Key</button>
                </div>
                {!view?.keyStorageAvailable ? <p className="hint">系统钥匙串不可用：Key 无法加密保存，将回退到环境变量。</p> : null}
              </section>
              <section>
                <h3>Agent</h3>
                <label>默认模式</label>
                <select value={defaultMode} onChange={(e) => setDefaultMode(e.target.value as AgentMode)}>
                  <option value="chat">对话（只读）</option>
                  <option value="local">本机（无约束）</option>
                </select>
                <label>交付目录</label>
                <div className="row">
                  <input value={workspaceDir} onChange={(e) => setWorkspaceDir(e.target.value)} />
                  <button onClick={() => void window.oab.settings.pickDirectory().then((dir) => dir && setWorkspaceDir(dir))}>选择…</button>
                </div>
              </section>
            </>
          ) : null}

          {section === "appearance" ? (
            <section>
              <h3>外观与行为</h3>
              <label>标签页布局</label>
              <select value={tabLayout} onChange={(e) => setTabLayout(e.target.value as TabLayout)}>
                <option value="horizontal">水平（Chrome / Tabbit 形态，默认）</option>
                <option value="vertical">垂直（左侧图标栏，⌘⇧L 折叠）</option>
              </select>
              <label>默认搜索引擎</label>
              <select value={searchEngine} onChange={(e) => setSearchEngine(e.target.value as SearchEngine)}>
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

          {section === "privacy" ? (
            <>
              <section>
                <h3>AI 不可访问的网站</h3>
                <p className="hint">每行一个域名（含子域名）。名单里的网站在对话和本机模式下都不会被 Agent 打开或读取。</p>
                <textarea value={blocked} onChange={(e) => setBlocked(e.target.value)} rows={5} placeholder={"bank.example.com\ninternal.example.com"} />
              </section>
              <section>
                <h3>浏览数据</h3>
                <p className="hint">主会话会像普通浏览器一样保留登录状态。清除后所有网站退出登录，任务历史与浏览历史记录保留。</p>
                <button onClick={() => void window.oab.settings.clearBrowsingData().then(() => setStatus("已清除浏览数据"))}>清除浏览数据</button>
              </section>
            </>
          ) : null}

          {section === "shortcuts" ? (
            <section>
              <h3>快捷键</h3>
              <table className="shortcut-table">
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
      <div className="settings-foot">
        <span className="status-text">{status}</span>
        <button className="send" onClick={() => void save()}>保存</button>
      </div>
    </div>
  );
}
