// End-to-end sidebar and history regression. Uses a disposable Electron profile and a local mock model.
// Run from the repo root: pnpm build && node packages/agent-core/verify/replay-check.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(import.meta.url);
const desktop = new URL("../../../apps/desktop/", import.meta.url);

if (process.versions.electron) {
  // Set paths before loading the product entry point; never open the user's profile.
  const { app } = await import("electron");
  assert.ok(process.env.OAB_HISTORY_TEST_PROFILE);
  app.setPath("userData", process.env.OAB_HISTORY_TEST_PROFILE);
  await import(new URL("out/main/index.js", desktop));
} else {
  await verify();
}

async function verify() {
  const require = createRequire(import.meta.url);
  const desktopRequire = createRequire(new URL("package.json", desktop));
  const electron = desktopRequire("electron");
  const { chromium } = createRequire(require.resolve("@oab/browser-adapter"))("playwright");
  const profile = mkdtempSync(join(tmpdir(), "oab-history-"));
  const requests = [];
  const slowResponse = Promise.withResolvers();
  const slowRequest = Promise.withResolvers();
  const closeRequest = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><title>Sidebar test page</title>");
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const users = messages.filter((message) => message.role === "user").map(({ content }) =>
      typeof content === "string" ? content : content.map((part) => part.text ?? "").join(""),
    );
    requests.push(users);
    const question = users.at(-1);
    if (question === "Keep running until stopped" || question === "Keep running until window closes") {
      (question === "Keep running until stopped" ? slowRequest : closeRequest).resolve();
      await slowResponse.promise;
      if (res.destroyed) return;
    }
    if (users.at(-1) === "Trigger a model error") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Mock model rejected the request" } }));
      return;
    }
    const chunk = {
      id: "mock-response",
      object: "chat.completion.chunk",
      created: 1,
      model: "history-fixture",
    };
    const callTool = users.at(-1) === "First question" && messages.at(-1).role === "user";
    const delta = callTool
      ? { role: "assistant", tool_calls: [{ index: 0, id: "mock-tool", type: "function", function: { name: "list_tabs", arguments: "{}" } }] }
      : { role: "assistant", content: `Mock reply ${requests.length}` };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: callTool ? "tool_calls" : "stop" }], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } })}\n\ndata: [DONE]\n\n`);
  });

  let child;
  let exited;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    writeFileSync(join(profile, "settings.json"), JSON.stringify({
      provider: { id: "history-mock", name: "History Mock", model: "history-fixture", baseUrl: `http://127.0.0.1:${server.address().port}/v1` },
      workspaceDir: join(profile, "workspace"),
    }));
    // Two similar failures without a session must remain two independent history rows.
    for (let i = 1; i <= 2; i++) {
      const id = `standalone-${i}`;
      const dir = join(profile, "tasks", id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "task.json"), JSON.stringify({ id, startedAt: `2026-01-01T00:00:0${i}.000Z`, text: "Standalone failure", mode: "chat", outcome: "failed" }));
      writeFileSync(join(dir, "task.jsonl"), `${JSON.stringify({ kind: "error", id: i, message: "No session was saved" })}\n`);
    }

    const env = { ...process.env, OAB_HISTORY_TEST_PROFILE: profile, DEEPSEEK_API_KEY: "test-key" };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(electron, [here], { env, stdio: "inherit" });
    exited = once(child, "exit");
    const portFile = join(profile, "debug-port");
    const deadline = Date.now() + 15_000;
    let endpointURL;
    while (!endpointURL && Date.now() < deadline && child.exitCode === null) {
      if (existsSync(portFile)) {
        const url = `http://127.0.0.1:${readFileSync(portFile, "utf8")}`;
        if (await fetch(`${url}/json/version`).then((response) => response.ok, () => false)) endpointURL = url;
      }
      if (!endpointURL) await delay(50);
    }
    assert.ok(endpointURL, "isolated shell did not expose its debug port");
    const browser = await chromium.connectOverCDP({ endpointURL });
    const context = browser.contexts()[0];
    const ui = context.pages()[0] ?? await context.waitForEvent("page");
    const screenshotDir = process.env.OAB_PANEL_SCREENSHOT_DIR;
    if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });
    const capture = async (name) => {
      if (screenshotDir) await ui.locator(".sidebar").screenshot({ path: join(screenshotDir, `${name}.png`), animations: "disabled" });
    };
    const composer = ui.getByRole("textbox", { name: "输入任务", exact: true });
    const mode = ui.getByRole("button", { name: "权限模式", exact: true });
    const selectMode = async (value) => {
      await mode.click();
      await ui.getByRole("menuitemradio", { name: value === "local" ? /本机/ : /对话/ }).click();
      await ui.waitForFunction((value) => document.querySelector(".mode-trigger")?.dataset.mode === value, value);
    };
    const sendButton = ui.getByRole("button", { name: "发送", exact: true });
    const historyButton = ui.getByRole("button", { name: "历史会话", exact: true });
    const historyRows = ui.locator(".history-item");
    const userTexts = async () => (await ui.locator(".agent-log .entry.user").allInnerTexts()).map((text) => text.trim());
    const list = () => ui.evaluate(() => window.oab.history.list());
    const get = (id) => ui.evaluate((key) => window.oab.history.get(key), id);

    async function send(text, outcome) {
      const results = ui.locator(".agent-log .entry.result");
      const before = await results.count();
      await composer.fill(text);
      await composer.press("Enter");
      await ui.waitForFunction((count) => document.querySelectorAll(".agent-log .entry.result").length === count + 1, before);
      const errorText = await ui.locator(".agent-log .entry.agent.error").last().textContent().catch(() => "");
      assert.match(await results.last().textContent(), outcome === "failed" ? /失败/ : /完成/, `task "${text}" ended unexpectedly; last error: ${errorText}`);
      await ui.waitForFunction(() => document.querySelector('button[aria-label="新对话"]')?.disabled === false);
    }

    await composer.waitFor();
    const initialTab = await ui.waitForFunction(async () => (await window.oab.tabs.list()).find((tab) => tab.active)?.id);
    const blankTabId = await initialTab.jsonValue();
    await initialTab.dispose();
    const activeTabId = (id) => ui.waitForFunction(async (expected) => (await window.oab.tabs.list()).find((tab) => tab.active)?.id === expected, id);
    await ui.emulateMedia({ colorScheme: "light" });
    await capture("01-empty-light-360");
    await ui.emulateMedia({ colorScheme: "dark" });
    await capture("02-empty-dark-360");
    await ui.emulateMedia({ colorScheme: null });
    assert.equal(await sendButton.isDisabled(), true);
    assert.equal(await ui.locator(".agent-page").count(), 0, "no page row on the blank new tab");
    const fixtureUrl = `http://127.0.0.1:${server.address().port}/sidebar?detail=${"x".repeat(240)}`;
    const fixtureTab = await ui.evaluate((url) => window.oab.tabs.create(url), fixtureUrl);
    const pageTitle = ui.locator(".agent-page-title").filter({ hasText: /^Sidebar test page$/ });
    await pageTitle.waitFor();
    assert.equal(await ui.locator(".agent-page-url").textContent(), fixtureUrl);
    assert.equal(await ui.locator(".agent-page").getByRole("button").count(), 0);
    await ui.evaluate(() => window.oab.tabs.create());
    await pageTitle.waitFor({ state: "detached" });
    await ui.evaluate((id) => window.oab.tabs.activate(id), fixtureTab.id);
    await pageTitle.waitFor();

    assert.equal(await mode.getAttribute("data-mode"), "chat");
    const messages = ui.locator(".agent-log .entry");
    await selectMode("local");
    await ui.locator(".badge-local").waitFor();
    assert.equal(await ui.evaluate(() => window.oab.agent.mode()), "local");
    assert.equal(await messages.count(), 0, "switching to local mode leaves the conversation empty");
    await selectMode("chat");
    await ui.locator(".badge-local").waitFor({ state: "detached" });
    assert.equal(await ui.evaluate(() => window.oab.agent.mode()), "chat");
    assert.equal(await messages.count(), 0, "switching back to chat mode leaves the conversation empty");

    await mode.focus();
    await mode.press("Enter");
    const chatOption = ui.getByRole("menuitemradio", { name: /对话/ });
    const localOption = ui.getByRole("menuitemradio", { name: /本机/ });
    await chatOption.waitFor();
    await ui.waitForFunction(() => document.activeElement?.getAttribute("aria-checked") === "true");
    assert.equal(await chatOption.evaluate((option) => option === document.activeElement), true, "the selected mode takes initial menu focus");
    await ui.keyboard.press("ArrowDown");
    assert.equal(await localOption.evaluate((option) => option === document.activeElement), true);
    await ui.keyboard.press("Home");
    assert.equal(await chatOption.evaluate((option) => option === document.activeElement), true);
    await ui.keyboard.press("End");
    assert.equal(await localOption.evaluate((option) => option === document.activeElement), true);
    await ui.emulateMedia({ colorScheme: "dark" });
    await capture("03-mode-menu-dark-360");
    await ui.keyboard.press("Escape");
    assert.equal(await mode.evaluate((trigger) => trigger === document.activeElement), true, "Escape returns focus to the mode trigger");
    assert.equal(await ui.getByRole("menu", { name: "选择权限模式" }).count(), 0);
    await mode.click();
    await localOption.click();
    await ui.locator(".badge-local").waitFor();
    await selectMode("chat");

    await mode.click();
    await ui.locator(".agent-log").click({ position: { x: 20, y: 20 } });
    assert.equal(await ui.getByRole("menu", { name: "选择权限模式" }).count(), 0, "an outside click dismisses the mode menu");
    await ui.emulateMedia({ colorScheme: null });

    for (const [width, colorScheme] of [[280, "dark"], [560, "light"]]) {
      await ui.emulateMedia({ colorScheme });
      await ui.evaluate((next) => window.oab.shell.setPanelWidth(next), width);
      await ui.waitForFunction((expected) => document.querySelector(".sidebar").clientWidth === expected - 1, width);
      assert.equal(await ui.locator(".agent-input").evaluate((card) => card.scrollWidth <= card.clientWidth), true);
      assert.equal(await ui.locator(".agent-page").evaluate((row) => row.scrollWidth <= row.clientWidth), true);
      await capture(`04-empty-${colorScheme}-${width}`);
    }
    await ui.emulateMedia({ colorScheme: null });

    await send("First question", "done");
    await send("Trigger a model error", "failed");
    await send("Third question", "done");
    await ui.evaluate(() => window.oab.shell.setPanelWidth(360));
    await ui.emulateMedia({ colorScheme: "dark" });
    await capture("05-conversation-dark-360");
    await ui.locator(".agent-log .tool-group-head").first().click();
    await ui.locator(".agent-log .tool-stage-head").first().click();
    await capture("06-tool-group-dark-360");
    await ui.locator(".agent-log .tool-stage-head").first().click();
    await ui.locator(".agent-log .tool-group-head").first().click();
    await ui.emulateMedia({ colorScheme: "light" });
    await capture("07-conversation-light-360");
    await ui.locator(".agent-log .tool-group-head").first().click();
    await ui.locator(".agent-log .tool-stage-head").first().click();
    await capture("08-tool-group-light-360");
    await ui.locator(".agent-log .tool-stage-head").first().click();
    await ui.locator(".agent-log .tool-group-head").first().click();
    await ui.getByRole("button", { name: "复制回答", exact: true }).first().click();
    await ui.getByRole("button", { name: "已复制", exact: true }).waitFor();
    await ui.emulateMedia({ colorScheme: null });
    assert.deepEqual((await list()).map(({ title, turnCount }) => [title, turnCount]), [
      ["First question", 3], ["Standalone failure", 1], ["Standalone failure", 1],
    ]);
    const [conversation, standalone] = await list();
    const detail = await get(conversation.id);
    assert.ok(detail.sessionFile);
    assert.deepEqual(detail.turns.map(({ text, outcome }) => [text, outcome]), [
      ["First question", "done"], ["Trigger a model error", "failed"], ["Third question", "done"],
    ]);
    assert.ok(detail.turns.every((turn) => turn.sessionFile === detail.sessionFile));
    assert.deepEqual((await get(standalone.id)).turns.map((turn) => turn.id), [standalone.id]);
    assert.equal(await get("unknown-conversation"), null);

    // Reload so the displayed rounds can only come from the history API.
    await ui.reload();
    await historyButton.click();
    await historyRows.first().waitFor();
    assert.equal(await historyRows.count(), 3);
    assert.match(await historyRows.first().getAttribute("aria-label"), /3 轮/);
    assert.equal(await ui.locator(".history-overlay").getAttribute("aria-modal"), "true");
    assert.equal(await ui.locator(".history-backdrop").count(), 1);
    assert.equal(await ui.locator(".history-overlay").evaluate((dialog) => {
      // Offset geometry is independent of the in-flight translateX entrance animation.
      return dialog.offsetLeft === 8 && dialog.offsetParent.clientWidth - dialog.offsetLeft - dialog.offsetWidth === 8;
    }), true, "the history modal keeps an 8px visual inset");
    await ui.emulateMedia({ colorScheme: "dark" });
    await capture("12-history-dark-360");
    await ui.emulateMedia({ colorScheme: "light" });
    await capture("13-history-light-360");
    await ui.emulateMedia({ colorScheme: null });
    await historyRows.first().click();
    await ui.locator(".history").waitFor({ state: "detached" });
    assert.deepEqual(await userTexts(), detail.turns.map(({ text }) => text));
    assert.match(await ui.locator(".entry.agent.error").textContent(), /Mock model rejected the request/);
    assert.equal(await ui.locator(".entry.result").count(), 0);
    await ui.waitForFunction(() => document.activeElement === document.querySelector(".agent-input textarea"));
    await ui.locator(".agent-log .tool-group-head").first().click();
    await ui.locator(".agent-log .tool-stage-head").first().click();
    const toolRow = ui.locator(".agent-log .entry.tool").first();
    await toolRow.locator(".tool-toggle").click();
    // The node keeps the raw tool name verifiable and shows the call as command / return / exit code.
    assert.match(await toolRow.locator(".tool-toggle").getAttribute("title"), /list_tabs/);
    assert.equal(await toolRow.locator(".tool-command").count(), 1);
    assert.match(await toolRow.locator(".tool-output").innerText(), /\S/);

    await send("Follow-up question", "done");
    const resumed = await get(conversation.id);
    assert.equal(resumed.sessionFile, detail.sessionFile);
    assert.equal(resumed.turns.length, 4);
    assert.ok(requests.at(-1).includes("First question"), "model receives earlier turns on resume");
    assert.equal((await list())[0].id, conversation.id);

    await historyButton.click();
    await historyRows.filter({ hasText: "Standalone failure" }).first().click();
    await ui.locator(".history").waitFor({ state: "detached" });
    assert.deepEqual(await userTexts(), ["Standalone failure"]);
    assert.match(await ui.locator(".entry.mode").last().textContent(), /新的提问会开启新对话/);
    const requestCount = requests.length;
    await composer.fill("Fresh question");
    await composer.press("End");
    await composer.press("Shift+Enter");
    await composer.pressSequentially("Second line");
    assert.equal(await composer.inputValue(), "Fresh question\nSecond line");
    await composer.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    assert.equal(await composer.inputValue(), "Fresh question\nSecond line", "IME confirmation leaves the draft intact");
    assert.equal(requests.length, requestCount);
    await composer.press("Enter");
    const result = ui.locator(".agent-log .entry.result");
    await result.waitFor();
    assert.match(await result.textContent(), /完成/);
    assert.deepEqual(requests.at(-1), ["Fresh question\nSecond line"]);
    assert.equal(await ui.locator(".agent-log .entry.user").innerText(), "Fresh question\nSecond line");
    assert.equal((await list()).length, 4);
    assert.equal((await get(conversation.id)).turns.length, 4);

    await composer.fill("Keep running until stopped");
    await sendButton.click();
    const stopButton = ui.getByRole("button", { name: "停止当前任务" });
    await stopButton.waitFor();
    await Promise.race([slowRequest.promise, delay(5_000, false, { ref: false }).then(() => assert.fail("mock model did not receive the slow request"))]);
    assert.equal(await mode.isDisabled(), true);
    const draft = "Draft\nSecond line\nThird line\nFourth line";
    const shortHeight = (await composer.boundingBox()).height;
    await composer.fill(draft);
    assert.ok((await composer.boundingBox()).height > shortHeight);
    await composer.press("Enter");
    assert.equal(await composer.inputValue(), draft, "running tasks do not submit the draft");
    const blankOpenedWhileRunning = await ui.evaluate(() => window.oab.tabs.create());
    await ui.locator(".agent-panel.new-tab:not(.empty)").waitFor();
    await ui.evaluate((id) => window.oab.tabs.activate(id), blankTabId);
    await activeTabId(blankTabId);
    assert.equal(await composer.inputValue(), draft, "switching to an existing blank tab preserves the running draft");
    await ui.evaluate((id) => window.oab.tabs.activate(id), blankOpenedWhileRunning.id);
    await activeTabId(blankOpenedWhileRunning.id);
    await stopButton.click();
    await stopButton.waitFor({ state: "detached" });
    await result.filter({ hasText: "已停止" }).waitFor();
    await ui.waitForFunction(() => document.querySelector('button[aria-label="新对话"]')?.disabled === false);
    assert.equal(await composer.inputValue(), draft, "opening a blank tab during a task never queues a reset");
    assert.deepEqual(await userTexts(), ["Fresh question\nSecond line", "Keep running until stopped"]);

    await ui.evaluate((id) => window.oab.tabs.activate(id), fixtureTab.id);
    await pageTitle.waitFor();
    await ui.evaluate((id) => window.oab.tabs.activate(id), blankTabId);
    await ui.locator(".agent-panel.new-tab:not(.empty)").waitFor();
    await send("Follow up after switching tabs", "done");
    assert.ok(requests.at(-1).includes("Fresh question\nSecond line"), "selecting an existing blank tab preserves the model conversation");
    await composer.fill(draft);

    await ui.evaluate(() => window.oab.tabs.create());
    await ui.locator(".agent-panel.new-tab.empty").waitFor();
    assert.equal(await composer.inputValue(), "", "a newly created tab starts a fresh conversation and draft");
    assert.equal(await composer.count(), 1, "the new tab owns the only composer");
    assert.equal(await ui.locator(".chat-toggle").count(), 0);
    assert.equal(await ui.locator(".agent-panel.new-tab.empty .agent-thread").isVisible(), false);
    const emptyComposer = await ui.locator(".agent-panel.new-tab.empty .agent-input").boundingBox();
    const surface = await ui.locator(".sidebar.new-tab-surface").boundingBox();
    assert.ok(emptyComposer.width >= Math.min(1120, surface.width - 64) - 1);
    await ui.emulateMedia({ colorScheme: "dark" });
    await capture("09-new-tab-empty-dark");
    await send("New tab full-page question", "done");
    await ui.locator(".agent-panel.new-tab:not(.empty)").waitFor();
    assert.equal(await composer.count(), 1, "sending does not mount a second sidebar composer");
    assert.equal(await ui.locator(".agent-panel.new-tab .agent-head").count(), 0, "the session surface has no page header");
    assert.match(await ui.locator(".entry.user").last().textContent(), /New tab full-page question/);
    assert.deepEqual(requests.at(-1), ["New tab full-page question"], "creating a blank tab while idle resets the model conversation");
    assert.match(await ui.locator(".entry.agent").last().textContent(), /Mock reply/);
    await capture("10-new-tab-conversation-dark");
    await ui.emulateMedia({ colorScheme: "light" });
    await capture("11-new-tab-conversation-light");
    await composer.fill("Keep running until window closes");
    await sendButton.click();
    await Promise.race([closeRequest.promise, delay(5_000, false, { ref: false }).then(() => assert.fail("mock model did not receive the closing window's request"))]);
    await ui.evaluate(() => window.oab.shell.newTemporaryWindow());
    const isOtherShell = (page) => page !== ui && page.url().endsWith("/renderer/index.html");
    const otherWindow = context.pages().find(isOtherShell) ?? await context.waitForEvent("page", { predicate: isOtherShell, timeout: 5_000 });
    assert.ok(otherWindow, "the temporary shell window is open");
    const lastTabId = await ui.evaluate(async () => {
      const active = (await window.oab.tabs.list()).find((tab) => tab.active);
      await window.oab.tabs.closeOthers(active.id);
      return active.id;
    });
    await ui.waitForFunction(async () => (await window.oab.tabs.list()).length === 1);
    const closed = ui.waitForEvent("close", { timeout: 5_000 });
    // The final tab destroys this shell; observe closure from Playwright, not the IPC reply.
    await Promise.all([
      closed,
      ui.evaluate((id) => { void window.oab.tabs.close(id); }, lastTabId).catch(() => closed),
    ]);
    const failed = await otherWindow.waitForFunction(async () => {
      const history = await window.oab.history.list();
      for (const row of history) {
        const detail = await window.oab.history.get(row.id);
        if (detail?.turns.some((turn) => turn.text === "Keep running until window closes" && turn.outcome === "failed")) return true;
      }
      return false;
    }, undefined, { timeout: 5_000 });
    await failed.dispose();
    assert.equal(child.exitCode, null, "closing a window with a running Agent leaves the other window alive");
    await browser.close();
    console.log("PASS: sidebar composer, stop and draft, page context, mode selector, grouped history, replay, session resume, safe new-tab flow and active-task window shutdown");
  } finally {
    slowResponse.resolve();
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    if (exited) await exited;
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
}
