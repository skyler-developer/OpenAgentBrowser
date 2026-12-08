import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { start as startRepl } from "node:repl";
import { PassThrough } from "node:stream";
import { runInContext } from "node:vm";
import { parentPort, workerData } from "node:worker_threads";
import { BrowserAdapter, loadBrowserExpect, type ConnectOverCDPTransport, type Page, type TabInfo } from "@oab/browser-adapter";
import type { ReplResult } from "./browser-repl.js";
import { BrowserReceiptCollector, emptyBrowserEvidence, type BrowserIssueCode } from "./browser-evidence.js";

interface RunMessage {
  type: "run";
  code: string;
  tabs?: TabInfo[];
  activeTabId?: string | null;
}
const { debuggingPort, scoped, scope, taskDir } = workerData as { debuggingPort?: number; scoped: boolean; scope?: "task" | "source"; taskDir: string };
const port = parentPort;
if (!port) throw new Error("The browser REPL entry must run in a worker thread.");
const transport: ConnectOverCDPTransport = {
  send: (message) => port.postMessage({ type: "cdp", message }),
  close: () => {
    port.postMessage({ type: "cdp.close" });
    transport.onclose?.();
  },
};
let adapter: BrowserAdapter | undefined;
let repl: ReturnType<typeof startRepl> | undefined;
let collector: BrowserReceiptCollector | undefined;
const artifactsDir = join(taskDir, "browser-artifacts");
const REPORT_CODES = new Set(["AUTHENTICATION_REQUIRED", "SITE_ACCESS_BLOCKED", "BROWSER_ERROR_PAGE", "TARGET_NOT_READY"]);

function artifactPath(name: string): string {
  if (typeof name !== "string" || !/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,127}$/u.test(name)) throw new Error("artifactPath expects a single file name.");
  return join(artifactsDir, name);
}

type WorkerResult =
  | { status: "ok"; value?: string; image?: { data: string; mimeType: "image/png" | "image/jpeg" } }
  | { status: "error"; message: string };

async function evaluate({ code, tabs, activeTabId }: RunMessage): Promise<ReplResult> {
  let mark: ReturnType<BrowserReceiptCollector["begin"]> | undefined;
  let result: WorkerResult;
  try {
    if (!adapter) {
      mkdirSync(artifactsDir, { recursive: true, mode: 0o700 });
      if (!scoped && debuggingPort === undefined) throw new Error("Missing browser connection");
      adapter = scoped
        ? await BrowserAdapter.connect({ transport, artifactsDir })
        : await BrowserAdapter.connect({ debuggingPort: debuggingPort!, artifactsDir });
    }
    if (!scoped) {
      adapter.setTabs(tabs ?? [], activeTabId ?? null);
      await adapter.reindex();
    }
    if (!repl) {
      const { browser, context, page, pages } = scoped ? adapter.scopedReplHandles() : await adapter.replHandles();
      const expect = await loadBrowserExpect();
      const server = startRepl({ input: new PassThrough(), output: new PassThrough(), terminal: false, useGlobal: false, prompt: "" });
      const receipts = new BrowserReceiptCollector(context, scope === "source" || !scoped ? "user-original" : "scratch");
      collector = receipts;
      const selectedPage = () => server.context.page as Page | undefined;
      Object.assign(server.context, {
        browser, context, page, pages, artifactPath, assert, expect,
        usePage: (selected: Page) => {
          if (!pages().includes(selected)) throw new Error("usePage expects a Page returned by pages().");
          server.context.page = selected;
          return selected;
        },
        reportIssue: (code: BrowserIssueCode) => {
          if (!REPORT_CODES.has(code)) throw new Error("reportIssue only accepts AUTHENTICATION_REQUIRED, SITE_ACCESS_BLOCKED, BROWSER_ERROR_PAGE or TARGET_NOT_READY.");
          receipts.report(code as Parameters<BrowserReceiptCollector["report"]>[0], selectedPage());
        },
        setPageRole: (role: string, selected?: Page) => {
          if (role !== "scratch" && role !== "result") throw new Error("setPageRole only accepts scratch or result.");
          const target = selected ?? selectedPage();
          if (!target || !pages().includes(target)) throw new Error("setPageRole expects the current page or a Page returned by pages().");
          receipts.setRole(role, target);
          return target;
        },
      });
      repl = server;
    }
    const visiblePages = repl.context.pages() as Page[];
    if (!visiblePages.includes(repl.context.page as Page)) repl.context.page = visiblePages[0];
    mark = collector?.begin(repl.context.page as Page | undefined);
    const value: unknown = await runInContext(`(async () => {\n${code}\n})()`, repl.context, { filename: "browser_js" });
    if (Buffer.isBuffer(value)) {
      const png = value.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const jpeg = value[0] === 255 && value[1] === 216 && value[2] === 255;
      if ((!png && !jpeg) || value.length > 2_000_000) throw new Error("Return a PNG/JPEG screenshot up to 2 MB or save it with artifactPath().");
      result = { status: "ok", image: { data: value.toString("base64"), mimeType: png ? "image/png" : "image/jpeg" } };
    } else {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      if (value !== undefined && text === undefined) throw new Error("Return a JSON value, a string, or a screenshot buffer.");
      result = text === undefined ? { status: "ok" } : { status: "ok", value: text.length > 100_000 ? text.slice(0, 100_000) + "\n[Output truncated; return only the required fields.]" : text };
    }
  } catch (error) {
    const message = (error as Error | null)?.message ?? String(error);
    result = { status: "error", message: message.slice(0, 4000) };
  }
  const evidence = mark && collector ? collector.finish(mark, repl?.context.page as Page | undefined) : emptyBrowserEvidence();
  return { ...result, ...evidence } as ReplResult;
}

port.on("message", (message: RunMessage | { type: "cdp"; message: object }) => {
  if (message.type === "cdp") transport.onmessage?.(message.message);
  else void evaluate(message).then((result) => port.postMessage({ type: "result", result }));
});
