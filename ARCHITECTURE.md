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
  src/permission-gate.ts Minimal policy on the tool_call event (not registered in the Demo: permissions are open)
  src/prompt.ts          The agent's persona and guidance (SYSTEM_PROMPT)
  src/protocol.ts        MessagePort message shapes between shell and agent (types only)
  src/worker.ts          Utility-process entry: owns the BrowserAdapter and the pi session
  verify/                Phase 1 script and the phase 4 utility-process agent worker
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

## Browser tools

Registered by `packages/agent-core/src/browser-tools.ts`; names follow Playwright's `page` API so the model's existing knowledge transfers:

| Tool | Playwright equivalent |
|---|---|
| `list_tabs` | — (shell tab registry; call first) |
| `page_goto` | `page.goto(url)` |
| `page_click` | `locator(selector).click()` |
| `page_fill` | `locator(selector).fill(value)` |
| `page_inner_text` | `locator(selector).innerText()` |
| `page_type` | `locator(selector).pressSequentially(text)` |
| `page_press` | `locator(selector).press(key)` |
| `page_select_option` | `locator(selector).selectOption(value)` |
| `page_hover` | `locator(selector).hover()` |
| `page_scroll_into_view` | `locator(selector).scrollIntoViewIfNeeded()` |
| `page_read` | `locator("body").innerText()`, truncated |
| `page_wait_for` | `locator(selector).waitFor({ state })` |
| `page_screenshot` | `page.screenshot()` |
| `page_evaluate` | `page.evaluate(expression)` (escape hatch) |

Every tool takes an optional `tab` id (defaults to the active tab). Tool calls made from inside a codemode script are reported as ordinary tool executions, so the agent panel can show them.

## Shell <-> agent protocol

`packages/agent-core/src/protocol.ts`. The main process forks `@oab/agent-core/worker` (resolved by path, never imported), hands it a `MessagePort`, and then:

- shell -> agent: `init` (debugging port, provider, key), `tabs` (registry with target ids, pushed on every change and on request), `prompt`, `cancel`
- agent -> shell: `ready`, `tabs.request`, `event` (`tool` start/end, assistant `message`, `done`, `error`)

Stop is two-step: `cancel` asks the session to abort; if it has not finished within 2 s the shell kills the process. The next prompt starts a fresh one.

## Demo-stage settings

- Permissions are open: the permission gate is not registered (decided for the trial phase).
- Tabs use an in-memory session partition, so every launch starts with a clean login state. The partition is a `TabManager` option, so persistent, user-selectable sessions can be added later.
- New tabs open Bing; the address bar turns non-URL input into a Bing search.
- The model key is read from `DEEPSEEK_API_KEY`; in development the main process also loads the repo's `.env`.

## Build outputs and resolution

- Packages compile with `tsc -b` (project references) to `dist/`; `@oab/*` packages resolve to each other's `dist` through workspace links.
- The shell is bundled by electron-vite into `apps/desktop/out/` (`main` is ESM, `preload` is CJS because it runs sandboxed).
- The agent worker is forked by the main process by file path, not imported, so the shell never pulls agent code into its own bundle.
- pnpm 12 blocks dependency build scripts by default; the only reviewed decision so far is in `pnpm-workspace.yaml` (`allowBuilds`).
