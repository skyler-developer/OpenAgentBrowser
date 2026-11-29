import { useEffect, useState } from "react";
import type { AgentMode, AppSettingsView, SearchEngine } from "../../shared/ipc";

// Settings page: model provider and key, default mode, deliverables directory, site blocklist,
// warn-before-quit, clearing browsing data. Covers the page area while open (the shell hides the page views).
export function SettingsPage({ railWidth, onClose }: { railWidth: number; onClose: () => void }) {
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
      <div className="settings-body">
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
          <label>API Key {view?.hasApiKey ? <span className="ok">已保存</span> : <span className="warn">未设置</span>}</label>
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
          <label>AI 不可访问的网站（每行一个域名，含子域名）</label>
          <textarea value={blocked} onChange={(e) => setBlocked(e.target.value)} rows={4} placeholder={"bank.example.com\ninternal.example.com"} />
        </section>
        <section>
          <h3>外观与行为</h3>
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
        <section>
          <h3>浏览数据</h3>
          <p className="hint">主会话会像普通浏览器一样保留登录状态。清除后所有网站退出登录，任务历史保留。</p>
          <button onClick={() => void window.oab.settings.clearBrowsingData().then(() => setStatus("已清除浏览数据"))}>清除浏览数据</button>
        </section>
      </div>
      <div className="settings-foot">
        <span className="status-text">{status}</span>
        <button className="send" onClick={() => void save()}>保存</button>
      </div>
    </div>
  );
}
