# ARCHITECTURE.md — 源码地图

This file maps the repository as it is built. Design intent lives in the architecture document and ADRs; this file only says what each directory is for and how the pieces are wired. Update it when a directory, a build command or a boundary rule changes.

## Layout

```
apps/desktop/            Electron shell
  src/main/              Main process: window, TabManager (WebContentsView per tab), address normalisation,
                         AgentProcess (forks the agent utility process), IPC, loopback remote debugging
  src/preload/           Sand preload exposing window.oab.tabs and window.oab.agent to the renderer
  src/renderer/          React UI: top strip (tabs + address bar) and the right-side agent panel
  src/shared/            IPC channel names and shapes shared by main, preload and renderer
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
| `chat` (default) | `CHAT_TOOL_NAMES`: read, navigate, `page_click_link`, screenshot | `CHAT_PROMPT` |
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

- shell -> agent: `init` (debugging port, settings, agent directory), `settings` (on every change; drops open conversations), `tabs` (registry with target ids, pushed on every change and on request), `prompt` (with `mode` and an optional `resume` session file), `reset`, `cancel`
- agent -> shell: `ready`, `tabs.request`, `event` (`tool` start/end, assistant `message`, `handoff`, `blocked`, `file`, `session` (the conversation file, so the task record can point back to it), `done`, `cancelled`, `error`)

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

- The settings page is a renderer view (`SettingsPage`) that covers the page area; the shell hides the `WebContentsView`s meanwhile (`shell.setPageHidden`).
- History drawer: list → detail → 「继续对话」, which sends the next prompt with `resume` = that task's conversation file; the agent is told that page state may have changed and should call `list_tabs` first.
- If `safeStorage` is unavailable the key is not stored and the page says so; `DEEPSEEK_API_KEY` from the environment (or the repo's `.env` in development) is the fallback.
- The app takes Electron's single-instance lock: a second launch on the same profile quits immediately (two instances would fight over the profile's databases).
- New tabs open Bing; the address bar turns non-URL input into a Bing search.
- Deliverables go to the configured directory (default `~/Downloads/OpenAgentBrowser/`), which is also the local-mode working directory.

## Build outputs and resolution

- Packages compile with `tsc -b` (project references) to `dist/`; `@oab/*` packages resolve to each other's `dist` through workspace links.
- The shell is bundled by electron-vite into `apps/desktop/out/` (`main` is ESM, `preload` is CJS because it runs sandboxed).
- The agent worker is forked by the main process by file path, not imported, so the shell never pulls agent code into its own bundle.
- pnpm 12 blocks dependency build scripts by default; the only reviewed decision so far is in `pnpm-workspace.yaml` (`allowBuilds`).
