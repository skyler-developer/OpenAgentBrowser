// Terminal-action gate against a genuinely cross-origin iframe (file:// wrapper embedding an http page),
// driven without a model: the gate's tool_call hook is invoked directly with a real BrowserAdapter.
//
//   node packages/agent-core/verify/cross-gate.mjs <debugPort>
//
// Prerequisites: the shell running (`pnpm dev`); the cross-frame page is opened by this script.
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BrowserAdapter } from "@pibrowser/browser-adapter";
import { createTerminalActionGate } from "../dist/index.js";

const [port] = process.argv.slice(2);
if (!port) throw new Error("usage: cross-gate.mjs <debugPort>");
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const require = createRequire(import.meta.url);
const pw = await import(createRequire(require.resolve("@pibrowser/browser-adapter")).resolve("playwright"));
const chromium = pw.chromium ?? pw.default.chromium;

const pageHtml = readFileSync(join(ROOT, "apps/desktop/verify/pages/login-form.html"));
const server = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(pageHtml);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const http = `http://127.0.0.1:${server.address().port}`;
const wrapper = join(mkdtempSync(join(tmpdir(), "pibrowser-cross-gate-")), "cross-frame.html");
writeFileSync(wrapper, `<iframe id="remote" src="${http}/login-form.html" sandbox="allow-scripts allow-same-origin" width="600" height="400"></iframe>`);

// Open the wrapper as a tab of the shell through its UI, then hand its CDP target to the adapter.
const browser = await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${port}` });
const ctx = browser.contexts()[0];
const ui = ctx.pages().find((p) => /localhost:517\d/.test(p.url()));
await ui.fill(".input", pathToFileURL(wrapper).href);
await ui.keyboard.press("Enter");
await ui.waitForTimeout(2500);
const page = ctx.pages().find((p) => p.url().endsWith("cross-frame.html"));
const targetId = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())).find((t) => t.url === page.url())?.id;
if (!targetId) throw new Error("wrapper page target not found");

const adapter = await BrowserAdapter.connect({ debuggingPort: Number(port) });
adapter.setTabs([{ id: "t1", targetId, url: page.url(), title: "CROSS-FRAME" }], "t1");
const handoffs = [];
const hooks = {};
createTerminalActionGate({ adapter, onHandoff: (info) => handoffs.push(info.category) })({ on: (name, fn) => (hooks[name] = fn) });
const call = (toolName, input) => hooks.tool_call({ toolName, input });

const outcomes = {
  user: await call("page_fill", { tab: "t1", frame: ["#remote"], selector: "#user", value: "alice" }),
  pass: await call("page_fill", { tab: "t1", frame: ["#remote"], selector: "#pass", value: "secret123" }),
  submit: await call("page_click", { tab: "t1", frame: ["#remote"], selector: "#submit" }),
};
const frame = page.frameLocator("#remote");
const result = (await frame.locator("#result").innerText()).trim();
const filled = await frame.locator("#user").inputValue();
const summary = {
  userAllowed: outcomes.user === undefined,
  passwordBlocked: outcomes.pass?.block === true,
  loginBlocked: outcomes.submit?.block === true,
  handoffs,
  resultAfter: result,
  userTypedByHarness: filled,
};
summary.ok = summary.userAllowed && summary.passwordBlocked && summary.loginBlocked && handoffs.join() === "password,login" && result === "not submitted";
console.log(JSON.stringify(summary, null, 1));
adapter.close();
server.close();
process.exit(summary.ok ? 0 : 1);
