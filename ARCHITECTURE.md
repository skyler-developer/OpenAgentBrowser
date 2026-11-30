# ARCHITECTURE.md — 源码地图

This file maps the repository as it is built. Design intent lives in the architecture document and ADRs; this file only says what each directory is for and how the pieces are wired. Update it when a directory, a build command or a boundary rule changes.

## Layout

```
apps/desktop/            Electron shell
  src/main/              Main process:
    index.ts             windows, IPC registration, shell layout bounds, page context menus, permission routing
    tabs.ts              TabManager: one WebContentsView per tab, rail order, pin/mute, find, zoom, error pages
    menu.ts              macOS application menu (Chrome-aligned) with menu accelerators
    address.ts           omnibox input resolution (URL vs search) and engine search URLs
    history-store.ts     browser history (500 entries) behind omnibox suggestions and the Cmd-Y page
    search.ts            engine suggestion proxy (Google / DuckDuckGo / Bing) for the omnibox
    bookmarks.ts         flat bookmark store (Cmd-D, bookmarks bar)
    downloads.ts         will-download tracking for the bubble and the Cmd-Shift-J page
    zoom-store.ts        per-site zoom memory persisted to userData
    error-page.ts        self-contained error page for failed main-frame loads
    agent.ts             AgentProcess: forks the agent utility process and relays MessagePort events
    settings.ts          settings.json / secrets.json (safeStorage) and the dev .env loader
    task-store.ts        task records (task.json + task.jsonl, newest 500)
    network-log.ts       per-tab API log (ADR 0008): CDP Network session per page view -> index.jsonl + <seq>.json / .jsonl
  src/preload/           Sandboxed preload exposing window.oab.{tabs,omnibox,agent,history,browserHistory,
                         bookmarks,downloads,permissions,settings,shell}
  src/renderer/src/      React UI: TabRail, top bar (AddressBar), AgentPanel sidebar, BookmarksBar, FindBar,
                         NewTabPage, HistoryPage, Downloads, PermissionPrompt, SettingsPage, HistoryDrawer
  src/shared/            IPC channel names, payload shapes and the LAYOUT constants shared with the main process
  verify/                Phase 2 and phase 4 verification (Electron + CDP / real model from a utility process)
packages/agent-core/     Agent core on the pi SDK. No Electron, no Playwright.
  src/index.ts           createBrowserAgentSession: pi session with coding-agent defaults off
  src/browser-tools.ts   Browser tools as a pi extension, mirroring Playwright's page API (BROWSER_TOOL_NAMES)
  src/permission-gate.ts Minimal URL-allowlist policy on the tool_call event (unused; kept as a verified example)
  src/terminal-gate.ts  The terminal-action gate (ADR 0006): login, password, payment, captcha, destructive commands
  src/deliverables.ts    create_docx / create_xlsx tools, written under the deliverables directory only
  src/prompt.ts          Personas per mode: CHAT_PROMPT (read and browse), LOCAL_PROMPT (act)
  src/protocol.ts        MessagePort message shapes between shell and agent (types only)
  src/worker.ts          Utility-process entry: owns the BrowserAdapter and the pi session
  verify/                Phase 1 script, the phase 4 agent worker, and the capability benchmark driver (bench.mjs)
packages/browser-adapter/ Browser access layer. The only place that imports Playwright.
  src/index.ts           BrowserAdapter: connect over CDP, tab registry, tab -> Page by target id
  verify/                Utility-process CDP worker used by the phase 2 verification
tools/                   Repository-level tests (package boundary rules)
docs/                    Project knowledge base (see docs/README.md); not part of the build
```

## Process model (ADR 0003)

```
+--------------------- apps/desktop (Electron) --------------------+
|  main process: window, TabManager, remote debugging :PORT        |
|     ^  IPC (tabs)                  | MessagePort (tabs, confirm)   |
|  renderer (React)                 v                               |
+-------------------------------- agent utility process -----------+
|  agent-core (pi session, tools, codemode)                        |
|     |  calls the abstraction                                     |
|  browser-adapter (Playwright connectOverCDP -> 127.0.0.1:PORT)  |
+-------------------------------------------------------------------+
```

The main process is the only place that touches `WebContents`. The agent process never imports Electron; it identifies tabs by the CDP target id the main process sends it.

## Shell UI (Chrome-aligned, Tabbit-shaped agent panel)

Every feature that adds or changes desktop UI must use the [UI and interaction guidelines](docs/reference/ui-interaction-guidelines.md) for design, implementation, and review. Apply the checklist to the affected surfaces; this does not require a rewrite of untouched screens.

The renderer draws the Chrome/Tabbit header in three rows: a horizontal tab strip (default) ending
in `+`, an omnibox row (back/forward/reload, site info, address pill with the bookmark star, zoom
chip, window actions, `» Chat` panel toggle), and an optional bookmarks bar. Below it the page area
and the agent sidebar sit side by side. The vertical rail (collapsible to icons) is still available
from View > Show Vertical Tabs; `tabLayout` is a persisted setting. Page content is native: every tab
is a `WebContentsView` laid out by the main process, so all geometry must agree on both sides.
`src/shared/ipc.ts` exports `LAYOUT` (strip/omnibox/tab-strip heights, rail widths, sidebar width)
and the main process's `contentBounds` uses the same numbers plus the live `panelWidth`/
`railCollapsed`/`showBookmarksBar` state; the renderer mirrors them through the CSS variables
`--panel-w`, `--rail-w`, `--strip-top`, `--header-h`, `--page-top` (page area, below the bookmarks
band) and `--panel-top` (sidebar top: vertical layout keeps it beside the bookmarks bar).

Consequences worth remembering:

- A React element cannot sit above a page view. Anything that must cover the page either hides the
  views (`shell.setPageHidden`, used by settings/history/downloads overlays) or replaces the page
  (the new-tab composer hides the view of an `about:blank` tab).
- Handles that belong next to the page edge (the panel resizer) live inside the sidebar, not in the
  page rectangle, and the drag resizes the views live so nothing flashes.
- The shell mirrors main-process state rather than owning it: tab layout, rail collapse, panel
  width/visibility, full-URL display and the bookmarks bar all round-trip through main and come back
  as `layout`.

## Boundaries (enforced by ESLint, asserted by `pnpm test`)

| From | May not import | Because |
|---|---|---|
| `packages/agent-core` | `electron`, `playwright`, `@oab/desktop` | Agent core must stay embeddable; browser access goes through `@oab/browser-adapter` |
| `packages/browser-adapter` | `electron` (type imports allowed), `@oab/agent-core`, `@oab/desktop` | Lowest layer; it runs inside Electron's utility process through globals, not the module |
| `apps/desktop` | `playwright`, `@oab/agent-core` (type imports allowed) | Playwright lives in the agent process; the shell only locates the worker and talks over a MessagePort |

`tools/boundary-rules.test.mjs` lints deliberate violations and asserts each rule fires exactly once, so a rule cannot be silently weakened.

## Commands

Run from the repository root with Node 24 (`.nvmrc`) and the pnpm version pinned in `package.json`.

| Command | What it does |
|---|---|
| `pnpm install` | Installs dependencies from the official registry, then downloads the Electron binary (warns if GitHub is unreachable; retry with `pnpm electron:install`) |
| `pnpm dev` | Builds main/preload, starts the Vite dev server, launches Electron |
| `pnpm build` | `tsc -b` for packages, `electron-vite build` for the shell |
| `pnpm typecheck` | Type-checks packages and both shell tsconfigs |
| `pnpm lint` | ESLint over the whole repo, including boundary rules |
| `pnpm test` | Boundary-rule tests (`node --test`) |
| `pnpm verify:pi` | Phase 1 check: pi embedded with defaults off, against a real model (needs `DEEPSEEK_API_KEY` in `.env`) |
| `pnpm verify:cdp` | Phase 2 check: Playwright over CDP from a utility process (opens a window briefly) |
| `pnpm verify:agent` | Phase 4 check: a real model driving tabs from a utility process — observe-act, a codemode script filling 20 rows, and the permission gate (needs `DEEPSEEK_API_KEY` in `.env`) |
| `pnpm verify:bench [--repeat N] [--only a,b] [--json file]` | Capability benchmark against the running shell (`pnpm dev` first): 3 M0 tasks, 9 complex-page tasks (nested iframes, virtualised list, canvas terminal), a 400-row table export, cross-origin iframes (read + the terminal-action gate) and the Stop fallback. Reads the shell's debug port from its user-data directory |
| `node packages/agent-core/verify/cross-gate.mjs <debugPort>` | Terminal-action gate inside a genuinely cross-origin (http page inside a file page) iframe, driven without a model |

## Browser tools

Registered by `packages/agent-core/src/browser-tools.ts`; names follow Playwright's `page` API so the model's existing knowledge transfers:

| Tool | Playwright equivalent |
|---|---|
| `list_tabs` | — (shell tab registry; call first) |
| `page_click_link` | `locator(selector).click()`, anchors only (chat mode's way to follow links) |
| `page_goto` | `page.goto(url)` |
| `page_click` | `locator(selector).click({ force })` |
| `page_fill` | `locator(selector).fill(value)` |
| `page_inner_text` | `locator(selector).innerText()` |
| `page_type` | `locator(selector).pressSequentially(text)` |
| `page_press` | `locator(selector).press(key)` |
| `page_keyboard_type` | `page.keyboard.type(text)`, into whatever has focus |
| `page_key_press` | `page.keyboard.press(key)` |
| `page_select_option` | `locator(selector).selectOption(value)` |
| `page_hover` | `locator(selector).hover()` |
| `page_scroll` | `element.scrollBy` / `scrollTo`, page or a scroll container |
| `page_scroll_into_view` | `locator(selector).scrollIntoViewIfNeeded()` |
| `page_read` | `locator(selector ?? "body").innerText()`, truncated |
| `page_wait_for` | `locator(selector).waitFor({ state })` |
| `page_screenshot` | `page.screenshot()` |
| `page_evaluate` | `page.evaluate(expression)` (escape hatch) |

Every tool takes an optional `tab` id (defaults to the active tab). Selector-based tools also take `frame`: an array of iframe selectors, outermost first, which maps to Playwright's `page.frameLocator().frameLocator()`. Tool calls made from inside a codemode script are reported as ordinary tool executions, so the agent panel can show them.

Complex pages: virtualised lists render only rows near the viewport, so the agent scrolls with `page_scroll` and reads with `page_read(selector)`; canvas widgets (terminals, editors) are focused with `page_click` (`force` when a canvas covers the container), driven with `page_keyboard_type` / `page_key_press`, and their output is read from `page_screenshot`.

## Permission modes (ADR 0005 / 0006)

| Mode | Tools | System prompt |
|---|---|---|
| `chat` (default) | `CHAT_TOOL_NAMES`: read, navigate, `page_click_link`, screenshot, pi's built-in `read` (for the network logs, ADR 0008) | `CHAT_PROMPT` |
| `local` | every browser tool + pi's built-in `bash` / `read` / `write` / `edit` + `codemode` | `LOCAL_PROMPT` |

- The mode is fixed when a prompt is sent (`AgentPrompt.mode`); the switch is disabled while a task runs.
- Each mode has its own pi session (the prompt and tool set are fixed at session creation), so the modes keep separate memory.
- The local session's `cwd` is the deliverables directory (`~/Downloads/OpenAgentBrowser`), which is also where pi's bash and file tools operate.
- `createTerminalActionGate` is registered only in the local session. It withholds login submissions, password fields, payment / order buttons, captcha pages and a fixed list of destructive shell commands, emits a `handoff` event, and the model tells the user what to do. Matching is by command text, URL fragments and DOM facts of the target element; no model judgement is involved. In a login form only the password field and the submit control are withheld.
- `createSiteBlocklist` is registered in both sessions: any tool call whose `url` argument points at a host in the user's "AI 不可访问的网站" list (suffix match, subdomains included) is refused and reported as a `blocked` event.

## Deliverables

| File kind | Tool | Written to |
|---|---|---|
| `.docx` | `create_docx` (title, headings, paragraphs, bullets, tables) | deliverables directory |
| `.xlsx` | `create_xlsx` (one sheet, header row, data rows) | deliverables directory |
| `.md`, `.html`, anything else | pi's built-in `write` | working directory = deliverables directory |

Every produced file is reported as a `file` event and shown as a card with "在 Finder 中显示"; the shell only reveals paths inside the deliverables directory.

## Task outcome line

Each prompt ends with one summary line in the panel: outcome (`完成` / `已停止` / `失败`), elapsed time, number of tool calls, number of files produced. A task the user stopped reports `cancelled`, not `done`. A failed model call (bad key, unknown model id, network) is reported as `失败` with the provider's message; the factory never substitutes another model for an unknown id.

## Shell <-> agent protocol

`packages/agent-core/src/protocol.ts`. The main process forks `@oab/agent-core/worker` (resolved by path, never imported), hands it a `MessagePort`, and then:

- shell -> agent: `init` (debugging port, settings, agent directory, the window's network log directory), `settings` (on every change; drops open conversations), `tabs` (registry with target ids, pushed on every change and on request), `prompt` (with `mode` and an optional `resume` session file), `reset`, `cancel`
- agent -> shell: `ready`, `tabs.request`, `event` (`tool` start/end with the raw tool name, arguments and a scrubbed result summary, assistant `message`, `usage` (per-turn token counts for the panel footer), `handoff`, `blocked`, `file`, `session` (the conversation file, so the task record can point back to it), `done`, `cancelled`, `error`)

Stop is two-step: `cancel` asks the session to abort; if it has not finished within 2 s the shell kills the process. The next prompt starts a fresh one. Verified with the process frozen: the panel reports `失败 · agent process stopped` about 4 s after Stop and the next prompt works.

## User data and settings

Everything lives under Electron's `userData` (`~/Library/Application Support/@oab/desktop` on macOS):

| Path | What | Cleared by |
|---|---|---|
| `settings.json` | provider / model, default mode, deliverables directory, blocked sites | — |
| `secrets.json` | the API key, encrypted with Electron `safeStorage` (OS keychain); never sent to the renderer | 保存新 Key |
| `Partitions/oab-main` | the persistent browser profile (logins, storage, cache); temporary windows use in-memory `oab-temp-*` partitions | 设置 → 清除浏览数据 |
| `tasks/<id>/task.json` + `task.jsonl` | one record per task: the prompt, mode, outcome, conversation file, and every agent event as a JSON line; newest 500 kept | — |
| `agent/sessions/<mode>/*.jsonl` | pi conversation files, one current conversation per mode | 「新对话」 drops the open one; files stay |
| `history.json` | browser history (title, URL, visited time; newest 500, 30 s de-duplication) | 历史页「清空」 |
| `bookmarks.json` | flat bookmarks (no folders by design) | 取消收藏 |
| `zoom.json` | per-site zoom levels | 重置缩放 |
| `network/<window>/<tabId>/` | per-tab network log (below) | tab close; wiped on every launch |

- The settings page is a renderer view (`SettingsPage`, left section nav) that covers the page area; the shell hides the `WebContentsView`s meanwhile (`shell.setPageHidden`). Settings hold provider/model, default mode, deliverables directory, blocked sites, warn-before-quit, search engine, full-URL display, bookmarks bar and panel width.
- History drawer: list → detail → 「继续对话」, which sends the next prompt with `resume` = that task's conversation file; the agent is told that page state may have changed and should call `list_tabs` first.
- If `safeStorage` is unavailable the key is not stored and the page says so; `DEEPSEEK_API_KEY` from the environment (or the repo's `.env` in development) is the fallback.
- The app takes Electron's single-instance lock: a second launch on the same profile quits immediately (two instances would fight over the profile's databases).
- New tabs open the in-shell new-tab composer (`about:blank`, page view hidden); the address bar
  resolves input through `address.ts` — explicit schemes and host-like input navigate, everything
  else searches the configured engine (Google by default, DuckDuckGo or Bing selectable).
- Deliverables go to the configured directory (default `~/Downloads/OpenAgentBrowser/`), which is also the local-mode working directory.

## Network log (ADR 0008)

Every page view gets a CDP `Network` session through `webContents.debugger` (`network-log.ts`), attached before its first load. Only API traffic is recorded (`XHR`, `Fetch`, `EventSource`, `WebSocket`); headers are never written and values of secret-looking keys (`password`, `token`, `secret`, `apikey`, `authorization`, suffix match) are `***` in urls and bodies. Per tab, under `network/<window>/<tabId>/`:

| File | Content |
|---|---|
| `index.jsonl` | one line per request in `seq` (start) order, written when the request completes: `t`, `type`, `method`, `url`, `status`, `mime`, `ms`, `reqBytes`, `resBytes`, `redirectedFrom`, `error`, and `detail` pointing at the body file; `ws-close` / `eventsource-close` lines reuse the connection's seq |
| `<seq>.json` | the request and response bodies of request `seq`: JSON / form bodies as `body` objects, other text as `lines` arrays (every line stays under pi `read`'s 50 KB per-line limit); `truncated` past 64 KB; binary bodies are only sized |
| `<seq>.jsonl` | WebSocket frames (`dir: sent/recv`) or EventSource messages (`event`) |

- Writes go through one async queue per tab; a finished line waits up to 2 s for earlier requests still in flight, so the index stays in seq order.
- Caps: the index is cut to the newest 1500 requests at 2000 lines (their detail files go too); frame files stop at 20 MB.
- The agent reads the log with pi's `read` (both modes) or `bash` (local mode); the directory is passed in `init.networkDir` and spelled out in the system prompt (`networkLogSection`). There is no dedicated tool.
- Verified by a standalone Electron check (26 checks: masking, truncation, binary, redirect, WS/SSE, ordering, compaction, close cleanup) and `node packages/agent-core/verify/network-log-session.mjs` (chat session exposes `read`, prompts carry the directory). A real-model run of a diagnosis prompt is still open.

## Build outputs and resolution

- Packages compile with `tsc -b` (project references) to `dist/`; `@oab/*` packages resolve to each other's `dist` through workspace links.
- The shell is bundled by electron-vite into `apps/desktop/out/` (`main` is ESM, `preload` is CJS because it runs sandboxed).
- The agent worker is forked by the main process by file path, not imported, so the shell never pulls agent code into its own bundle.
- pnpm 12 blocks dependency build scripts by default; the only reviewed decision so far is in `pnpm-workspace.yaml` (`allowBuilds`).
