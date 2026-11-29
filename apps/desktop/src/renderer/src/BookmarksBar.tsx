import type { BookmarkEntry } from "../../shared/ipc";

// Bookmarks bar (matrix H5): a flat, drag-free strip under the top bar. Folders are out of scope
// (scope decision: lightweight bookmarks), so each item is a single button.
export function BookmarksBar({ bookmarks, railWidth }: { bookmarks: BookmarkEntry[]; railWidth: number }) {
  return (
    <div className="bookmarks-bar" style={{ left: railWidth }} role="toolbar" aria-label="书签栏">
      {bookmarks.map((bookmark) => (
        <button key={bookmark.id} className="bookmark" title={bookmark.url} onClick={() => void window.oab.tabs.navigate(bookmark.url)}>
          {bookmark.title || bookmark.url}
        </button>
      ))}
      {bookmarks.length === 0 ? <span className="hint">用 ⌘D 收藏当前页面</span> : null}
    </div>
  );
}
