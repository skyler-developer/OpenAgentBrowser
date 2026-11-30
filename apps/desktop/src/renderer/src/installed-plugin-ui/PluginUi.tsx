import { useEffect, useState } from "react";
import type { PluginResult, PluginView } from "../../../shared/plugins";

export function usePluginView(): PluginView | null {
  const [view, setView] = useState<PluginView | null>(null);
  useEffect(() => {
    let live = true;
    let received = false;
    const off = window.oab.plugins.onChanged((next) => { received = true; setView(next); });
    void window.oab.plugins.view().then((initial) => { if (live && !received) setView(initial); }).catch(() => undefined);
    return () => { live = false; off(); };
  }, []);
  return view;
}

export function PluginSettings() {
  const view = usePluginView();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const apply = async (operation: () => Promise<PluginResult | null>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await operation();
      if (result && !result.ok) setError(result.error);
    } catch { setError("无法完成插件操作"); }
    finally { setBusy(false); }
  };
  if (!view) return <section><h3>插件</h3><p>正在读取插件…</p></section>;
  if (!view.managementAvailable) return <section><h3>插件</h3><p>临时窗口不加载或管理插件。</p></section>;
  return (
    <section>
      <h3>插件</h3>
      <p className="hint">开发者预览。选择含 plugin.json 的本地目录；安装后默认停用，启用即授权下方列出的能力。</p>
      <button type="button" disabled={busy} onClick={() => void apply(window.oab.plugins.install)}>安装本地插件…</button>
      {error && <p className="warn" role="alert">{error}</p>}
      {!view.installed.length && <p className="hint">尚未安装插件</p>}
      {view.installed.map((plugin) => (
        <div className="plugin-settings-entry" key={plugin.id}>
          <strong>{plugin.name}</strong> <span className="hint">v{plugin.version} · {plugin.status === "enabled" ? "已启用" : plugin.status === "failed" ? "运行失败" : "未启用"}</span>
          <p className="hint">{plugin.id} · {plugin.capabilities.includes("tabs.read") ? "读取标签 ID、激活与固定状态（不读取标题或网址）" : "无额外浏览器权限"}</p>
          {plugin.error && <p className="warn">{plugin.error}</p>}
          <div className="row">
            <button type="button" disabled={busy} onClick={() => void apply(() => window.oab.plugins.setEnabled(plugin.id, plugin.status !== "enabled"))}>
              {plugin.status === "enabled" ? "停用" : "启用"}
            </button>
            <button type="button" disabled={busy} onClick={() => void apply(() => window.oab.plugins.uninstall(plugin.id))}>卸载</button>
          </div>
        </div>
      ))}
    </section>
  );
}
