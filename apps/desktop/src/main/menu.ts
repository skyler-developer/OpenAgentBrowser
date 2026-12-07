// macOS application menu (matrix C11), aligned with Chrome 157's menu structure on macOS.
// Menu accelerators are the primary keyboard path for browser shortcuts; the page-level
// Cmd+1..9 / Ctrl-Tab equivalents are handled per-window in TabManager instead (Chrome keeps
// those out of its menus too).

import { Menu, app } from "electron";

export interface MenuActions {
  warnBeforeQuit: boolean;
  pluginItems: Electron.MenuItemConstructorOptions[];
  onWarnBeforeQuitToggle: (value: boolean) => void;
  onNewTab: () => void;
  onReopenTab: () => void;
  onNewWindow: () => void;
  onNewTempWindow: () => void;
  onToggleRail: () => void;
  verticalTabs: boolean;
  onToggleVerticalTabs: () => void;
  onCloseTab: () => void;
  onCloseWindow: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onReload: () => void;
  onHardReload: () => void;
  onStop: () => void;
  onNextTab: () => void;
  onPreviousTab: () => void;
  onDevTools: () => void;
  onBack: () => void;
  onForward: () => void;
  onFocusAddressBar: () => void;
  showFullUrls: boolean;
  onToggleShowFullUrls: () => void;
  showBookmarksBar: boolean;
  onToggleBookmarksBar: () => void;
  onFind: () => void;
  onFindNext: () => void;
  onFindPrevious: () => void;
  onPrint: () => void;
  onOpenSettings: () => void;
  onOpenHistory: () => void;
  onOpenDownloads: () => void;
  onToggleBookmark: () => void;
  onTogglePanel: () => void;
}

export function buildAppMenu(actions: MenuActions): Menu {
  // The app-name menu and its services/hide roles are macOS-only; Windows gets a File menu with Exit
  // and no app menu, since its name and About already live in the window frame and Help.
  const isMac = process.platform === "darwin";
  const appMenu: Electron.MenuItemConstructorOptions = {
    label: app.getName(),
    submenu: [
      { role: "about" },
      { label: "设置…", accelerator: "CmdOrCtrl+,", click: actions.onOpenSettings },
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
  };
  const items: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [appMenu] : []),
    {
      label: "File",
      submenu: [
        { label: "New Tab", accelerator: "CmdOrCtrl+T", click: actions.onNewTab },
        { label: "New Window", accelerator: "CmdOrCtrl+N", click: actions.onNewWindow },
        { label: "New Temporary Window", accelerator: "CmdOrCtrl+Shift+N", click: actions.onNewTempWindow },
        { type: "separator" },
        { label: "Open Location…", accelerator: "CmdOrCtrl+L", click: actions.onFocusAddressBar },
        { type: "separator" },
        { label: "Print…", accelerator: "CmdOrCtrl+P", click: actions.onPrint },
        { type: "separator" },
        { label: "Close Tab", accelerator: "CmdOrCtrl+W", click: actions.onCloseTab },
        { label: "Close Window", accelerator: "CmdOrCtrl+Shift+W", click: actions.onCloseWindow },
        ...(isMac ? [] : [{ type: "separator" as const }, { role: "quit" as const }]),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: "Find",
          submenu: [
            { label: "Find…", accelerator: "CmdOrCtrl+F", click: actions.onFind },
            { label: "Find Next", accelerator: "CmdOrCtrl+G", click: actions.onFindNext },
            { label: "Find Previous", accelerator: "CmdOrCtrl+Shift+G", click: actions.onFindPrevious },
          ],
        },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Reload", accelerator: "CmdOrCtrl+R", click: actions.onReload },
        { label: "Hard Reload", accelerator: "CmdOrCtrl+Shift+R", click: actions.onHardReload },
        { label: "Stop", accelerator: "CmdOrCtrl+.", click: actions.onStop },
        { type: "separator" },
        { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: actions.onZoomIn },
        { label: "Zoom In", accelerator: "CmdOrCtrl+=", visible: false, click: actions.onZoomIn },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: actions.onZoomOut },
        { label: "Actual Size", accelerator: "CmdOrCtrl+0", click: actions.onZoomReset },
        { type: "separator" },
        // Chrome 158 exposes vertical tabs from the tab strip's context menu; a View checkbox keeps
        // the choice discoverable and lets us default to the horizontal Chrome-like strip.
        { label: "Show Vertical Tabs", type: "checkbox", checked: actions.verticalTabs, click: actions.onToggleVerticalTabs },
        { label: "Collapse Tab Rail", accelerator: "CmdOrCtrl+Shift+L", enabled: actions.verticalTabs, click: actions.onToggleRail },
        { label: "Toggle Agent Panel", accelerator: "CmdOrCtrl+\\", click: actions.onTogglePanel },
        { label: "Show Next Tab", accelerator: "Alt+CmdOrCtrl+Right", click: actions.onNextTab },
        { label: "Show Previous Tab", accelerator: "Alt+CmdOrCtrl+Left", click: actions.onPreviousTab },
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
        { label: "Back", accelerator: "CmdOrCtrl+Left", visible: false, click: actions.onBack },
        { label: "Forward", accelerator: "CmdOrCtrl+Right", visible: false, click: actions.onForward },
        { type: "separator" },
        { label: "Reopen Closed Tab", accelerator: "CmdOrCtrl+Shift+T", click: actions.onReopenTab },
        { type: "separator" },
        { label: "Show Full History", accelerator: "CmdOrCtrl+Y", click: actions.onOpenHistory },
        { label: "Downloads", accelerator: "CmdOrCtrl+Shift+J", click: actions.onOpenDownloads },
      ],
    },
    {
      label: "Bookmarks",
      submenu: [
        { label: "Bookmark This Page", accelerator: "CmdOrCtrl+D", click: actions.onToggleBookmark },
        { label: "Show Bookmarks Bar", type: "checkbox", checked: actions.showBookmarksBar, accelerator: "CmdOrCtrl+Shift+B", click: actions.onToggleBookmarksBar },
      ],
    },
    {
      label: "Window",
      role: "windowMenu",
    },
  ];
  if (actions.pluginItems.length) items.push({ label: "插件", submenu: actions.pluginItems });
  items.push({ label: "Help", role: "help" });
  return Menu.buildFromTemplate(items);
}
