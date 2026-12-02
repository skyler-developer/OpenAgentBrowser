import { createElement, useEffect, useRef, useState } from "react";
import type { ChromeExtensionsView } from "../../shared/ipc";

const MAIN_PARTITION = "persist:oab-main";

/** The upstream web component owns native action popups, badges and per-tab icons. */
export function ChromeExtensionActions({ tabId }: { tabId: number }) {
  return createElement("browser-action-list", {
    className: "chrome-extension-actions",
    partition: MAIN_PARTITION,
    tab: tabId,
    alignment: "bottom right",
    "aria-label": "Chrome 扩展",
  });
}

export function ChromeExtensionSettings({ onOpenStore }: { onOpenStore(): void }) {
  const [view, setView] = useState<ChromeExtensionsView | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const request = useRef(0);

  useEffect(() => {
    let active = true;
    const update = (next: ChromeExtensionsView) => {
      if (active) setView((current) => latestView(current, next));
    };
    const off = window.oab.chromeExtensions.onChanged(update);
    void window.oab.chromeExtensions.view().then(update).catch((reason) => {
      if (active) setError(messageOf(reason));
    });
    return () => { active = false; off(); };
  }, []);

  const apply = async (label: string, action: () => Promise<ChromeExtensionsView | null>) => {
    const id = ++request.current;
    setBusy(label);
    setError("");
    try {
      const next = await action();
      if (id === request.current && next) setView((current) => latestView(current, next));
    } catch (reason) {
      if (id === request.current) setError(`${label}失败：${messageOf(reason)}`);
    } finally {
      if (id === request.current) setBusy("");
    }
  };

  if (!view) {
    return <section className="settings-group"><div className="settings-group-heading"><h4>Chrome 扩展</h4>
      {error ? <p className="settings-notice error" role="alert">读取扩展失败：{error}</p> : <p>正在读取扩展…</p>}
    </div></section>;
  }
  if (!view.managementAvailable) {
    return <section className="settings-group"><div className="settings-group-heading"><h4>Chrome 扩展</h4><p>临时窗口不加载主浏览器的扩展。</p></div></section>;
  }

  return (
    <section className="settings-group chrome-extension-settings" aria-labelledby="settings-chrome-extensions">
      <div className="settings-group-heading">
        <h4 id="settings-chrome-extensions">Chrome 扩展</h4>
        <p>优先支持 Manifest V3。扩展可访问其权限范围内的网站数据，请只安装信任的扩展。</p>
      </div>
      <div className="settings-plugin-actions chrome-extension-install-actions">
        <button className="settings-button primary" type="button" disabled={Boolean(busy)} onClick={() => void apply("打开应用商店", async () => {
          await window.oab.chromeExtensions.openStore();
          onOpenStore();
          return null;
        })}>{busy === "打开应用商店" ? "正在打开…" : "打开 Chrome 应用商店"}</button>
        <button className="settings-button" type="button" disabled={Boolean(busy)} onClick={() => void apply("安装扩展", window.oab.chromeExtensions.installUnpacked)}>
          {busy === "安装扩展" ? "正在安装…" : "加载本地扩展…"}
        </button>
      </div>
      {error ? <p className="settings-notice error" role="alert">{error}</p> : null}
      {view.entries.length === 0 ? (
        <div className="chrome-extension-empty">
          <strong>尚未安装 Chrome 扩展</strong>
          <p>可从应用商店安装，或选择包含 manifest.json 的本地扩展目录。</p>
        </div>
      ) : (
        <div className="chrome-extension-list">
          {view.entries.map((extension) => (
            <article className="chrome-extension-entry" key={extension.id} data-extension-id={extension.id}>
              <div className="chrome-extension-icon" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 4.5a2 2 0 0 1 4 0V6h3.5A1.5 1.5 0 0 1 18 7.5V11h-1.5a2 2 0 0 0 0 4H18v3.5a1.5 1.5 0 0 1-1.5 1.5H13v-1.5a2 2 0 0 0-4 0V20H5.5A1.5 1.5 0 0 1 4 18.5V15h1.5a2 2 0 0 0 0-4H4V7.5A1.5 1.5 0 0 1 5.5 6H9V4.5Z" />
                </svg>
              </div>
              <div className="chrome-extension-copy">
                <div className="chrome-extension-title-line">
                  <strong>{extension.name}</strong>
                  <span>{extension.version} · MV{extension.manifestVersion || "?"}</span>
                </div>
                <p>{extension.description || extension.id}</p>
                <div className="chrome-extension-meta">
                  <span>{extension.source === "store" ? "Chrome 应用商店" : "本地扩展"}</span>
                  <span>{extension.enabled ? "已启用" : "已停用"}</span>
                  {extension.permissions.length ? (
                    <details>
                      <summary>{extension.permissions.length} 项权限</summary>
                      <ul>{extension.permissions.map((permission) => <li key={permission}>{permission}</li>)}</ul>
                    </details>
                  ) : <span>无特殊权限</span>}
                </div>
                {extension.error ? <p className="chrome-extension-error" role="alert">扩展错误：{extension.error}</p> : null}
                <div className="chrome-extension-entry-actions">
                  <button className="settings-button" type="button" disabled={Boolean(busy) || !extension.enabled || !extension.hasOptions}
                    onClick={() => void apply("打开扩展选项", async () => { await window.oab.chromeExtensions.openOptions(extension.id); onOpenStore(); return null; })}>选项</button>
                  <button className="settings-button danger" type="button" disabled={Boolean(busy)}
                    onClick={() => void apply("移除扩展", () => window.oab.chromeExtensions.uninstall(extension.id))}>
                    {busy === "移除扩展" ? "正在移除…" : "移除"}
                  </button>
                </div>
              </div>
              <input className="settings-switch" type="checkbox" role="switch" checked={extension.enabled} disabled={Boolean(busy)}
                aria-label={`${extension.enabled ? "停用" : "启用"} ${extension.name}`}
                onChange={(event) => void apply(extension.enabled ? "停用扩展" : "启用扩展", () => window.oab.chromeExtensions.setEnabled(extension.id, event.target.checked))} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function latestView(current: ChromeExtensionsView | null, next: ChromeExtensionsView): ChromeExtensionsView {
  return current && current.revision >= next.revision ? current : next;
}

function messageOf(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "").slice(0, 300);
}
