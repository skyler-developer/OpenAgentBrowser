import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { BrowserRepl, BrowserRun, ReplReceipt } from "./browser-repl.js";

export const BROWSER_JS_TOOL = "browser_js";

type BrowserInput = Partial<BrowserRun> & {
  action?: "run" | "read_source" | "finish" | "query_receipt";
  request_id?: string;
  wait_ms?: number;
};

/** Registers the local-mode REPL tool. Structured receipts are emitted independently of tool text,
 * which pi may truncate, and continue arriving after a wait returned queued/running. */
export function createBrowserJsTool(
  getTask: () => BrowserRepl,
  readSource: (signal?: AbortSignal) => Promise<string>,
  onReceipt: (receipt: ReplReceipt) => void = () => {},
): ExtensionFactory {
  return (pi) => {
    const tool: ToolDefinition<ToolDefinition["parameters"], { request_id?: string; status?: ReplReceipt["status"] }> = {
      name: BROWSER_JS_TOOL,
      label: "Browser JavaScript",
      description: "Read the original tab without opening a page, or run Playwright JavaScript in this task's scoped browser REPL. Injected: browser, context, page (undefined when no page exists), pages(), usePage(page), artifactPath(name), assert, expect, reportIssue(code), setPageRole(role, optionalPage). Await every action and return a concise result or screenshot buffer. run wait_ms only limits waiting; deadline_ms limits execution. query_receipt waits without running code again.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["run", "read_source", "finish", "query_receipt"], description: "Defaults to run. read_source reads the original tab without code. query_receipt requires request_id and never replays it. finish releases browser access without closing tabs or deleting receipts." },
          scope: { type: "string", enum: ["task", "source"], description: "For run only. Defaults to task (dedicated pages). Use source only if the user's request calls for operating directly on their original tab." },
          code: { type: "string", description: "JavaScript body with await and return. Required for run." },
          effect: { type: "string", enum: ["read", "mutate"], description: "Required for run. Declare mutate for scripts that may change external state; use read only for observation and ordinary browsing." },
          request_id: { type: "string", description: "Required for mutate and query_receipt. Retrying the exact same run under this ID returns its receipt without running it again." },
          wait_ms: { type: "number", description: "For run/query_receipt: 0–200000 ms to wait for a receipt (default 20000). Returns as soon as the receipt is ready. A timeout returns queued/running and does not stop execution." },
          deadline_ms: { type: "number", description: "For run only: execution deadline from 1–600000 ms (default 120000), independent of wait_ms." },
        },
      },
      async execute(_id, raw, signal) {
        const input = raw as unknown as BrowserInput;
        if (input.action === "read_source") return { content: [{ type: "text", text: await readSource(signal) }], details: {} };
        if (input.action !== undefined && !["run", "finish", "query_receipt"].includes(input.action)) throw new Error("Unknown browser_js action.");
        const task = getTask();
        task.setReceiptHandler(onReceipt);
        if (input.action === "finish") {
          await task.finish();
          return { content: [{ type: "text", text: "Browser REPL finished; tabs and receipts kept." }], details: {} };
        }
        if (input.action === "query_receipt") {
          const receipt = await task.query({ request_id: input.request_id!, ...(input.wait_ms !== undefined ? { wait_ms: input.wait_ms } : {}) }, signal);
          return {
            content: [{ type: "text", text: JSON.stringify(receipt) }],
            details: { request_id: receipt.request_id, status: receipt.status },
          };
        }
        const { image, ...receipt } = await task.run(input as BrowserRun, signal).then((receipt) => receipt.status === "ok" ? receipt : { ...receipt, image: undefined });
        return {
          content: [{ type: "text", text: JSON.stringify(receipt) }, ...(image ? [{ type: "image" as const, ...image }] : [])],
          details: { request_id: receipt.request_id, status: receipt.status },
        };
      },
    };
    pi.registerTool(tool);
  };
}
