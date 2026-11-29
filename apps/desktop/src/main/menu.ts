// macOS application menu (matrix C11), aligned with Chrome 157's menu structure on macOS.
// Menu accelerators are the primary keyboard path for browser shortcuts; the page-level
// Cmd+1..9 / Ctrl-Tab equivalents are handled per-window in TabManager instead (Chrome keeps
// those out of its menus too).

import { Menu } from "electron";

export interface MenuActions {
  warnBeforeQuit: boolean;
  onWarnBeforeQuitToggle: (value: boolean) => void;
  onNewTab: () => void;
  onReopenTab: () => void;
  onNewWindow: () => void;
  onNewTempWindow: () => void;
  onToggleRail: () => void;
  onCloseTab: () => void;
  onCloseWindow: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onReload: () => void;
  onHardReload: () => void;
  onStop: () => void;
  onDevTools: () => void;
  onBack: () => void;
  onForward: () => void;
  onFocusAddressBar: () => void;
  showFullUrls: boolean;
  onToggleShowFullUrls: () => void;
}

export function buildAppMenu(actions: MenuActions): Menu {
  return Menu.buildFromTemplate([
    {
      label: "OpenAgentBrowser",
      submenu: [
        { role: "about" },
        { type: "separator" },
        // Chrome hides this option in its app menu. Chrome's press-and-hold confirm cannot be
        // reproduced with Electron (it needs raw NSEvent monitoring), so the setting drives a
        // confirmation dialog at quit time instead; noted as a known deviation in the matrix.
        { label: "Warn Before Quitting", type: "checkbox", checked: actions.warnBeforeQuit, click: (item) => actions.onWarnBeforeQuitToggle(item.checked) },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        { label: "New Tab", accelerator: "CmdOrCtrl+T", click: actions.onNewTab },
        { label: "New Window", accelerator: "CmdOrCtrl+N", click: actions.onNewWindow },
        { label: "New Temporary Window", accelerator: "CmdOrCtrl+Shift+N", click: actions.onNewTempWindow },
        { type: "separator" },
        { label: "Open Location…", accelerator: "CmdOrCtrl+L", click: actions.onFocusAddressBar },
        { type: "separator" },
        { label: "Close Tab", accelerator: "CmdOrCtrl+W", click: actions.onCloseTab },
        { label: "Close Window", accelerator: "CmdOrCtrl+Shift+W", click: actions.onCloseWindow },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { label: "Hard Reload", accelerator: "CmdOrCtrl+Shift+R", click: actions.onHardReload },
        { label: "Stop", accelerator: "CmdOrCtrl+.", click: actions.onStop },
        { type: "separator" },
        { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: actions.onZoomIn },
        { label: "Zoom In", accelerator: "CmdOrCtrl+=", visible: false, click: actions.onZoomIn },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: actions.onZoomOut },
        { label: "Actual Size", accelerator: "CmdOrCtrl+0", click: actions.onZoomReset },
        { type: "separator" },
        { label: "Collapse Tab Rail", accelerator: "CmdOrCtrl+Shift+L", click: actions.onToggleRail },
        { type: "separator" },
        { label: "Always Show Full URLs", type: "checkbox", checked: actions.showFullUrls, click: actions.onToggleShowFullUrls },
        { type: "separator" },
        { label: "Toggle Developer Tools", accelerator: "Alt+CmdOrCtrl+I", click: actions.onDevTools },
      ],
    },
    {
      label: "History",
      submenu: [
        { label: "Back", accelerator: "CmdOrCtrl+[", click: actions.onBack },
        { label: "Forward", accelerator: "CmdOrCtrl+]", click: actions.onForward },
        { type: "separator" },
        { label: "Reopen Closed Tab", accelerator: "CmdOrCtrl+Shift+T", click: actions.onReopenTab },
        { type: "separator" },
        // Back/Forward history is per-tab; the full History page (Cmd+Y) arrives with the E batch.
        { label: "Show Full History…", enabled: false },
      ],
    },
    {
      label: "Bookmarks",
      submenu: [
        { label: "Bookmark This Tab", accelerator: "CmdOrCtrl+D", enabled: false },
        { label: "Show Bookmarks Bar", accelerator: "CmdOrCtrl+Shift+B", enabled: false },
      ],
    },
    {
      label: "Window",
      role: "windowMenu",
    },
    {
      label: "Help",
      role: "help",
    },
  ]);
}
