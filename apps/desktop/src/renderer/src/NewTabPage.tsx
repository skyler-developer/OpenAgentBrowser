import { useEffect, useRef, useState } from "react";
import type { AgentMode, AgentState } from "../../shared/ipc";

// Enter hands this draft to the Agent; Cmd-Enter keeps ordinary browsing one shortcut away.
// The shell renders the composer while TabManager keeps the blank tab's native view hidden.
export function NewTabPage({ model, railWidth, top, onTaskSent }: {
  model: string;
  railWidth: number;
  top: number;
  onTaskSent(): void;
}) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<AgentMode | null>(null);
  const [state, setState] = useState<AgentState | null>(null);
  const [pending, setPending] = useState<"agent" | "search" | "mode" | null>(null);
  const [error, setError] = useState("");
  const [readFailed, setReadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const operation = useRef(false);
  const composing = useRef(false);
  const running = state === "running";
  const canSend = !!text.trim() && !running && state !== null && mode !== null && !pending;

  useEffect(() => {
    let active = true;
    let receivedMode = false;
    let receivedState = false;
    const offMode = window.oab.agent.onMode((next) => { receivedMode = true; setMode(next); });
    const offState = window.oab.agent.onState((next) => { receivedState = true; setState(next); });
    const read = async () => {
      try {
        const [nextMode, nextState] = await Promise.all([window.oab.agent.mode(), window.oab.agent.state()]);
        if (!active) return;
        if (!receivedMode) setMode(nextMode);
        if (!receivedState) setState(nextState);
      } catch {
        if (active) setReadFailed(true);
      }
    };
    void read();
    return () => { active = false; offMode(); offState(); };
  }, [attempt]);

  useEffect(() => {
    // A shell overlay, tab, or omnibox may already own focus. Do not steal it on remount.
    if (document.activeElement === document.body) field.current?.focus({ preventScroll: true });
  }, []);

  const run = async (kind: NonNullable<typeof pending>, work: () => Promise<unknown>, failure: string) => {
    if (operation.current) return;
    operation.current = true;
    setPending(kind);
    setError("");
    try { await work(); }
    catch { setError(failure); }
    finally { operation.current = false; setPending(null); }
  };

  const send = () => {
    const task = text.trim();
    if (!canSend || composing.current) return;
    void run("agent", async () => {
      await window.oab.agent.prompt(task);
      setText((current) => current.trim() === task ? "" : current);
      onTaskSent();
    }, "任务未能发送。草稿已保留，请重试。");
  };

  const search = () => {
    const query = text.trim();
    if (!query || composing.current) return;
    void run("search", async () => {
      await window.oab.tabs.navigate(query);
      setText((current) => current.trim() === query ? "" : current);
    }, "无法打开搜索结果。草稿已保留，请重试。");
  };

  const switchMode = (next: AgentMode) => {
    if (mode === null || state === null || next === mode || running) return;
    void run("mode", () => window.oab.agent.setMode(next), "模式未切换，请重试。");
  };

  const status = pending === "agent" ? "正在发送任务…" : pending === "search" ? "正在打开搜索结果…"
    : pending === "mode" ? "正在切换模式…" : running ? "Agent 正在执行任务，可以继续编辑草稿。"
    : (!readFailed && (state === null || mode === null)) ? "正在读取 Agent 状态…" : "";

  return (
    <main className="ntp" style={{ left: railWidth, top }} aria-labelledby="ntp-heading">
      <div className="ntp-content">
        <div className="ntp-intro">
          <span className="ntp-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="16" rx="4" /><path d="M3 9h18m-12 4 2 2-2 2m4 0h3" /></svg></span>
          <h1 id="ntp-heading">你想完成什么？</h1>
          <p>问 AI 助手，或者直接搜索网页。</p>
        </div>
        <div className="ntp-composer" aria-busy={!!pending}>
          <textarea
            ref={field}
            aria-label="输入任务或网页搜索词"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || composing.current || event.keyCode === 229) return;
              event.preventDefault();
              if (event.repeat) return;
              if (event.metaKey) search();
              else send();
            }}
            placeholder={mode === "local" ? "描述要处理的网页或本机任务" : "例如：帮我找三篇关于这个主题的入门文章"}
            rows={2}
            spellCheck={false}
          />
          <div className="ntp-footer">
            <div className="ntp-modes" role="group" aria-label="Agent 模式">
              <button type="button" aria-pressed={mode === "chat"} disabled={running || !!pending || mode === null || state === null} onClick={() => switchMode("chat")} title="对话模式：只读浏览，可打开链接和翻页">对话</button>
              <button type="button" aria-pressed={mode === "local"} disabled={running || !!pending || mode === null || state === null} onClick={() => switchMode("local")} title="本机模式：可操作网页和本机，受保护的操作由你接管">本机</button>
            </div>
            <span className="ntp-model" title={model || "未配置模型"}>{model || "未配置模型"}</span>
            <div className="ntp-actions">
              <button type="button" className="ntp-search" title="网页搜索（⌘Enter）" onClick={search} disabled={!text.trim() || !!pending}>网页搜索</button>
              <button type="button" className="ntp-send send" aria-label="发送给 AI 助手" title="发送（Enter）" onClick={send} disabled={!canSend}>
                <svg className="toolbar-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5m-5 5 5-5 5 5" /></svg>
              </button>
            </div>
          </div>
        </div>
        {status ? <p className="ntp-status" role="status">{status}</p> : null}
        {error ? <p className="ntp-status ntp-error" role="alert">{error}</p> : null}
        {readFailed && (state === null || mode === null) ? <div className="ntp-status ntp-error"><span role="alert">无法读取 Agent 状态，网页搜索仍可用。</span><button type="button" className="surface-state-action" onClick={() => { setReadFailed(false); setAttempt((value) => value + 1); }}>重新读取</button></div> : null}
      </div>
    </main>
  );
}
