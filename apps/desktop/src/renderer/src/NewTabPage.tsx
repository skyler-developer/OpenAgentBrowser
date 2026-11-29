import { useEffect, useRef, useState } from "react";
import type { AgentMode } from "../../shared/ipc";

// The new-tab page (matrix N1–N4, Tabbit's composer form): the agent input is the page, not a
// shortcut grid. Enter sends a task in the current mode; Cmd-Enter falls back to a web search.
// The native page view stays hidden while this is shown (see TabManager.applyVisibility).
export function NewTabPage({ model, railWidth, top }: { model: string; railWidth: number; top: number }) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<AgentMode>("chat");
  const [running, setRunning] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void window.oab.agent.mode().then(setMode);
    void window.oab.agent.state().then((state) => setRunning(state === "running"));
    const offMode = window.oab.agent.onMode(setMode);
    const offState = window.oab.agent.onState((state) => setRunning(state === "running"));
    field.current?.focus();
    return () => {
      offMode();
      offState();
    };
  }, []);

  const send = () => {
    const task = text.trim();
    if (!task || running) return;
    setText("");
    void window.oab.agent.prompt(task);
  };

  const search = () => {
    const query = text.trim();
    if (!query) return;
    setText("");
    void window.oab.tabs.navigate(query);
  };

  const switchMode = (next: AgentMode) => {
    setMode(next);
    void window.oab.agent.setMode(next);
  };

  return (
    <div className="ntp" style={{ left: railWidth, top }}>
      <div className="ntp-composer">
        <textarea
          ref={field}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.metaKey) {
              event.preventDefault();
              search();
            } else if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
          placeholder={running ? "Agent 正在执行任务…" : "描述你要完成的事，Agent 会打开网页并与本地文件协作"}
          rows={2}
          spellCheck={false}
        />
        <div className="ntp-footer">
          <div className="ntp-modes" role="radiogroup" aria-label="权限模式">
            <button className={mode === "chat" ? "on" : ""} onClick={() => switchMode("chat")} title="只读：可打开链接、翻页">
              对话
            </button>
            <button className={mode === "local" ? "on" : ""} onClick={() => switchMode("local")} title="无约束：浏览器、本机文件、bash">
              本机
            </button>
          </div>
          <span className="ntp-model" title="当前模型（设置页可改）">
            {model || "未配置模型"}
          </span>
          <span className="ntp-hint">↵ 交给 Agent · ⌘↵ 搜索</span>
        </div>
      </div>
    </div>
  );
}
