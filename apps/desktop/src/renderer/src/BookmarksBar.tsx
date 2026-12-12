import { useState } from "react";
import type { BookmarkEntry } from "../../shared/ipc";

// Bookmarks bar (matrix H4/H5): a flat, drag-free strip under the omnibox row. Folders are out of
// scope (scope decision: lightweight bookmarks), so each item is a single button showing the site's
// favicon and title, as Chrome does. In the horizontal tab layout the bar runs the full window
// width, as Tabbit and Chrome do. An empty bar is never rendered: the caller hides the strip until
// the first bookmark exists.
export function BookmarksBar({ bookmarks, railWidth, top }: { bookmarks: BookmarkEntry[]; railWidth: number; top: number }) {
  return (
    <div className="bookmarks-bar" style={{ left: railWidth, top }} role="toolbar" aria-label="书签栏">
      {bookmarks.map((bookmark) => (
        <button key={bookmark.id} className="bookmark" title={bookmark.url} onClick={() => void window.piBrowser.tabs.navigate(bookmark.url)}>
          <BookmarkIcon bookmark={bookmark} />
          <span className="bookmark-title">{bookmark.title || bookmark.url}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Bookmark favicon: the icon captured when the bookmark was saved, otherwise the site's
 * conventional `/favicon.ico`, otherwise a letter tile. Chrome falls back to its default favicon
 * in the same case.
 */
function BookmarkIcon({ bookmark }: { bookmark: BookmarkEntry }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="bookmark-fallback">{letterOf(bookmark)}</span>;
  const src = bookmark.favicon || `${originOf(bookmark.url)}/favicon.ico`;
  return <img className="bookmark-icon" src={src} alt="" draggable={false} onError={() => setFailed(true)} />;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function letterOf(bookmark: BookmarkEntry): string {
  const host = originOf(bookmark.url).replace(/^https?:\/\//, "").replace(/^www\./, "");
  return (host[0] ?? bookmark.title[0] ?? "?").toUpperCase();
}
