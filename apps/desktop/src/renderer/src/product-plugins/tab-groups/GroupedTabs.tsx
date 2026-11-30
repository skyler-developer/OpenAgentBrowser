import { useState, type DragEvent, type KeyboardEvent } from "react";
import type { ProductTabs, ProductUiRegions } from "../../product-plugin-host/contracts";
import "./grouped-tabs.css";

type Props = ProductUiRegions["window.topTabs" | "window.verticalTabs"];
type Tab = ProductTabs["items"][number];
type Group = { id: string; name: string; members: readonly string[] };

const label = (tab: Tab) => tab.title || (tab.url === "about:blank" ? "新标签页" : tab.url) || "新标签页";

export function GroupedTabs(props: Props) {
  const { tabs, orientation } = props;
  const slim = orientation === "vertical" && props.collapsed;
  const [groups, setGroups] = useState<Group[]>([]);
  const [serial, setSerial] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const active = tabs.items.find((tab) => tab.active);
  const eligible = new Set(tabs.items.filter((tab) => !tab.pinned).map(({ id }) => id));
  const liveGroups = groups.map((group) => ({ ...group, members: group.members.filter((id) => eligible.has(id)) }));
  if (liveGroups.some((group, index) => group.members.length !== groups[index]?.members.length)) setGroups(liveGroups);
  const byTab = new Map(liveGroups.flatMap((group) => group.members.map((id) => [id, group.id] as const)));
  const opened = liveGroups.find(({ id }) => id === openId);

  function assign(tabId: string, groupId: string | null) {
    if (!eligible.has(tabId)) return;
    setGroups(liveGroups.map((group) => ({
      ...group,
      members: [...group.members.filter((id) => id !== tabId), ...(group.id === groupId ? [tabId] : [])],
    })));
  }

  function createGroup() {
    if (!active || active.pinned) return;
    const id = `group-${serial}`;
    setSerial(serial + 1);
    setGroups([...liveGroups.map((group) => ({ ...group, members: group.members.filter((id) => id !== active.id) })),
      { id, name: `分组 ${serial}`, members: [active.id] }]);
    if (orientation === "vertical") setOpenId(id);
    else setOpenId(null);
    setEditing(false);
  }

  const clearDrag = () => { setDragId(null); setDropId(null); };
  function groupDrop(groupId: string) {
    const allowed = dragId && eligible.has(dragId) && byTab.get(dragId) !== groupId;
    return {
      "data-drop": dropId === groupId || undefined,
      onDragOver(event: DragEvent) {
        if (!allowed) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropId(groupId);
      },
      onDragLeave(event: DragEvent) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropId((current) => current === groupId ? null : current);
      },
      onDrop(event: DragEvent) {
        if (!allowed || !dragId) return;
        event.preventDefault();
        assign(dragId, groupId);
        clearDrag();
      },
    };
  }

  function renderTab(tab: Tab) {
    const groupId = byTab.get(tab.id);
    return <div key={tab.id} className="grouped-tab" data-active={tab.active || undefined}
      {...(groupId ? groupDrop(groupId) : {})}>
      <button type="button" className="grouped-tab-link" role="tab" aria-selected={tab.active} title={label(tab)} aria-label={label(tab)}
        draggable={!tab.pinned} onDragStart={(event) => {
          setDragId(tab.id);
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", tab.id);
        }} onDragEnd={clearDrag}
        onClick={() => void tabs.activate(tab.id)}
        onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); void tabs.close(tab.id); } }}
        onContextMenu={(event) => { event.preventDefault(); void tabs.openContextMenu(tab.id); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            void tabs.openContextMenu(tab.id);
          }
        }}>
        {tab.loading ? <span className="spinner" aria-hidden /> : tab.favicon ? <img className="favicon" alt="" draggable={false} src={tab.favicon} /> : <Icon name="page" />}
        {!slim && <span className="grouped-label">{label(tab)}</span>}
      </button>
      {!tab.pinned && !slim && <button type="button" className="grouped-close" aria-label={`关闭 ${label(tab)}`} onClick={() => void tabs.close(tab.id)}><Icon name="close" /></button>}
    </div>;
  }

  function navigateTabs(event: KeyboardEvent<HTMLElement>) {
    if (!(event.target instanceof HTMLButtonElement) || !event.target.matches('[role="tab"]')) return;
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const back = orientation === "horizontal" ? "ArrowLeft" : "ArrowUp";
    const next = orientation === "horizontal" ? "ArrowRight" : "ArrowDown";
    if (![back, next, "Home", "End"].includes(event.key)) return;
    const visible = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const current = visible.indexOf(event.target);
    const index = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : (current + (event.key === back ? -1 : 1) + visible.length) % visible.length;
    event.preventDefault();
    visible[index]?.focus();
  }

  function renderGroup(group: Group) {
    return <button key={group.id} type="button" className="grouped-heading" title={group.name} aria-label={group.name}
      aria-expanded={openId === group.id} data-active={group.members.includes(active?.id ?? "") || undefined}
      {...groupDrop(group.id)} onClick={() => { setOpenId(openId === group.id ? null : group.id); setEditing(false); }}>
      <span className="grouped-label">{slim ? group.members.length : `${group.name} · ${group.members.length}`}</span>
    </button>;
  }

  function renderMembers(group: Group) {
    return <div className="grouped-members" aria-label={`${group.name}的标签`}>
      {tabs.items.filter(({ id }) => group.members.includes(id)).map(renderTab)}
      {!group.members.length && !slim && <span className="grouped-empty">暂无标签</span>}
      {!slim && (editing ? <form className="grouped-edit" onSubmit={(event) => {
        event.preventDefault();
        const next = name.trim();
        if (!next) return;
        setGroups(liveGroups.map((item) => item.id === group.id ? { ...item, name: next } : item));
        setEditing(false);
      }}>
        <input autoFocus aria-label="分组名称" value={name} maxLength={48} onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setEditing(false); } }} />
        <button type="submit" disabled={!name.trim()}>保存</button>
      </form> : <button type="button" onClick={() => { setName(group.name); setEditing(true); }}>改名</button>)}
      {!slim && <button type="button" onClick={() => { setGroups(liveGroups.filter(({ id }) => id !== group.id)); setOpenId(null); setEditing(false); }}>解散</button>}
    </div>;
  }

  const showGroup = orientation === "horizontal" && opened;
  return <section className="grouped-tabs" data-orientation={orientation} data-compact={slim || undefined} aria-label="标签页分组">
    <div className="grouped-list" role="tablist" aria-label="标签页" aria-orientation={orientation} onKeyDown={navigateTabs}>
      {showGroup ? <>
        <button type="button" onClick={() => { setOpenId(null); setEditing(false); }}>返回标签栏</button>
        {renderMembers(showGroup)}
      </> : <>
        {tabs.items.filter(({ id }) => !byTab.has(id)).map(renderTab)}
        {liveGroups.map((group) => <div key={group.id} className="grouped-section">
          {renderGroup(group)}
          {orientation === "vertical" && openId === group.id && renderMembers(group)}
        </div>)}
      </>}
    </div>
    <div className="grouped-actions">
      <button type="button" aria-label="新建标签页" title="新建标签页" onClick={() => void tabs.create()}><Icon name="plus" /></button>
      <button type="button" aria-label="为当前标签新建分组" title="为当前标签新建分组" disabled={!active || active.pinned} onClick={createGroup}>{slim ? "组" : "新建组"}</button>
      {active && !active.pinned && liveGroups.length > 0 && <select aria-label="当前标签所属分组" title="当前标签所属分组"
        value={byTab.get(active.id) ?? ""} onChange={(event) => assign(active.id, event.target.value || null)}>
        <option value="">不分组</option>
        {liveGroups.map(({ id, name: optionName }) => <option value={id} key={id}>{optionName}</option>)}
      </select>}
    </div>
  </section>;
}

function Icon({ name }: { name: "plus" | "close" | "page" }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    {name === "page" ? <><rect x="3" y="2" width="10" height="12" rx="2" /><path d="M6 6h4M6 9h4" /></>
      : name === "plus" ? <path d="M3 8h10M8 3v10" /> : <path d="m4 4 8 8m0-8-8 8" />}
  </svg>;
}
