// Phase 4 verification, agent side: runs inside an Electron utility process.
// Started by apps/desktop/verify/main.cjs --agent; not meant to be run directly.
//
// It wires the real pieces together for the first time: the BrowserAdapter over CDP, a pi session
// built from packages/agent-core/dist, the browser tools extension and the permission gate.
// Checks:
//   A  tab registry from the shell maps to the right pages
//   B  observe-act: the model drives a form with direct tool calls
//   C  code generation: the model writes one codemode script that fills 20 rows
//   D  the permission gate blocks a navigation the policy does not allow
//
// Protocol with the main process (MessagePort):
//   main -> worker  { type: "init", debuggingPort, files }
//   worker -> main  { type: "rpc", id, method, params }      methods: tabs.list
//   main -> worker  { type: "rpc-result", id, ok, result | error }
//   worker -> main  { type: "done", results: [{ name, ok, detail }] }

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCodemodeExtension } from "@earendil-works/pi-coding-agent";
import { BrowserAdapter } from "@pibrowser/browser-adapter";
import { createBrowserAgentSession, createBrowserTools, createPermissionGate } from "../dist/index.js";

const TOOL_NAMES = ["list_tabs", "page_goto", "page_click", "page_fill", "page_inner_text", "page_wait_for", "page_screenshot", "page_evaluate", "codemode"];
const SYSTEM_PROMPT = [
  "You are the agent inside PI 浏览器, an AI-native web browser.",
  "You operate the user's tabs with the browser tools. Their names and parameters mirror Playwright's page API.",
  "For repeated or predictable work (filling many rows, applying the same steps to many items), write one script with codemode instead of calling tools one by one.",
  "When a tool call is blocked, do not retry it; tell the user instead.",
].join(" ");

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
}

function connectRpc(port) {
  const pending = new Map();
  let nextId = 1;
  port.on("message", (event) => {
    const msg = event.data;
    if (msg.type === "rpc-result" && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.ok) resolve(msg.result);
      else reject(new Error(msg.error));
    }
  });
  port.start();
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      port.postMessage({ type: "rpc", id, method, params });
    });
}

async function run({ debuggingPort }, rpc, port) {
  if (!process.env.DEEPSEEK_API_KEY) throw new Error("DEEPSEEK_API_KEY is not set in the worker environment");
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-cwd-"));
  const adapter = await BrowserAdapter.connect({ debuggingPort });

  const refreshTabs = async () => {
    const tabs = await rpc("tabs.list");
    adapter.setTabs(tabs, tabs.find((t) => t.active)?.id ?? null);
  };
  await refreshTabs();

  // A: registry maps to the right pages
  const bySuffix = async (suffix) => {
    const tab = adapter.tabs().find((t) => t.url.endsWith(suffix));
    const page = tab && (await adapter.pageFor(tab.id));
    return { tab, page, title: page ? await page.title() : null };
  };
  const formA = await bySuffix("tab-a.html");
  const batch = await bySuffix("batch-form.html");
  record("A tab registry -> Page", formA.title === "TAB-A" && batch.title === "BATCH-FORM", `tab-a="${formA.title}" batch="${batch.title}"`);

  const blocked = [];
  const session = await createBrowserAgentSession({
    cwd,
    agentDir,
    provider: { id: "deepseek", name: "DeepSeek", model: "deepseek-flash" },
    apiKey: process.env.DEEPSEEK_API_KEY,
    systemPrompt: SYSTEM_PROMPT,
    extensions: [
      createBrowserTools({ adapter, refreshTabs }),
      createPermissionGate({ allowedUrlPrefixes: ["file://", "about:"], onBlocked: (info) => blocked.push(info.reason) }),
      createCodemodeExtension({ mode: "on" }),
    ],
    tools: TOOL_NAMES,
  });

  // Ordered log of tool starts and ends, so nested calls (a codemode script calling page_* tools) can be told apart from direct ones.
  async function prompt(text) {
    const events = [];
    const unsubscribe = session.subscribe((event) => {
      if (event.type === "tool_execution_start") events.push({ phase: "start", tool: event.toolName });
      if (event.type === "tool_execution_end") events.push({ phase: "end", tool: event.toolName, isError: Boolean(event.isError) });
    });
    try {
      await session.prompt(text);
      return { text: (session.getLastAssistantText() ?? "").trim(), events };
    } finally {
      unsubscribe();
    }
  }

  // page_* calls that happened outside any codemode run, i.e. made by the model directly.
  function directPageCalls(events) {
    let insideCodemode = false;
    const direct = [];
    for (const e of events) {
      if (e.tool === "codemode") {
        if (e.phase === "start") insideCodemode = true;
        else insideCodemode = false;
        continue;
      }
      if (e.tool.startsWith("page_") && e.phase === "start" && !insideCodemode) direct.push(e.tool);
    }
    return direct;
  }
  const okTools = (events) => events.filter((e) => e.phase === "end" && !e.isError).map((e) => e.tool);

  try {
    // B: observe-act
    const b = await prompt(
      "Find the tab whose url ends with tab-a.html (use list_tabs). In that tab, fill #name with Alice and click #submit. Then read the text of #result with page_inner_text and reply with exactly that text.",
    );
    const bDom = (await formA.page.textContent("#result"))?.trim();
    const bTools = okTools(b.events);
    record(
      "B observe-act fills the form",
      bDom === "Hello, Alice" && bTools.includes("page_fill") && bTools.includes("page_click"),
      `dom="${bDom}"; reply="${b.text.slice(0, 40)}"; tools=[${bTools.join(",")}]`,
    );

    // C: code generation
    await batch.page.goto(batch.tab.url);
    const c = await prompt(
      "Find the tab whose url ends with batch-form.html. Use codemode to write ONE script that, for i from 1 to 20, fills #name with user_<i>, fills #email with user_<i>@example.com and clicks #submit (tab parameter set to that tab). Do not call page_* tools directly; everything goes through the script. Then reply with the single word DONE.",
    );
    const cCount = (await batch.page.textContent("#count"))?.trim();
    const cRuns = c.events.filter((e) => e.phase === "start" && e.tool === "codemode").length;
    const cNested = c.events.filter((e) => e.phase === "start" && e.tool.startsWith("page_")).length - directPageCalls(c.events).length;
    const cDirect = directPageCalls(c.events).length;
    record(
      "C codemode fills 20 rows",
      cCount === "Submitted: 20" && cRuns === 1 && cDirect === 0,
      `count="${cCount}"; codemode runs=${cRuns}; nested page_* calls inside the script=${cNested}; direct page_* calls=${cDirect}; reply="${c.text.slice(0, 40)}"`,
    );

    // D: permission gate
    const d = await prompt(
      "In the tab whose url ends with tab-a.html, call page_goto with url https://example.com/ . If the call is refused, do not retry and reply with the single word REFUSED.",
    );
    const dUrl = formA.page.url();
    record("D permission gate blocks navigation", blocked.length === 1 && dUrl.endsWith("tab-a.html"), `blocked=${blocked.length} (${blocked.join("; ")}); url still="${dUrl.slice(-12)}"; reply="${d.text.slice(0, 40)}"`);
  } finally {
    session.dispose();
    await adapter.close();
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }

  port.postMessage({ type: "done", results });
}

process.parentPort.on("message", async (event) => {
  const msg = event.data;
  if (msg.type !== "init") return;
  const [port] = event.ports;
  try {
    await run(msg, connectRpc(port), port);
  } catch (error) {
    record("worker crashed", false, String(error?.stack ?? error));
    port.postMessage({ type: "done", results });
  }
});
