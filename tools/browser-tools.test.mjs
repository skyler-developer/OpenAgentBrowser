import assert from "node:assert/strict";
import { test } from "node:test";
import { createBrowserTools } from "../packages/agent-core/src/browser-tools.ts";

function toolsForPage(url, overrides = {}) {
  const tools = new Map();
  const page = { url: () => url, ...overrides };
  const host = {
    adapter: {
      activeTab: () => ({ id: "tab-1" }),
      pageFor: async () => page,
      tabs: () => [],
    },
    refreshTabs: async () => {},
  };
  createBrowserTools(host)({ registerTool: (tool) => tools.set(tool.name, tool) });
  return tools;
}

const extensionUrl = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/options.html";

test("Agent browser tools refuse to navigate to extension documents", async () => {
  const tools = toolsForPage("https://example.com/");
  for (const url of [extensionUrl, ` ${extensionUrl.toUpperCase()} `]) {
    await assert.rejects(tools.get("page_goto").execute("call", { url }), /isolated from Agent tools/);
  }
});

test("Agent browser tools do not report a navigation that ended on an extension document", async () => {
  let currentUrl = "https://example.com/";
  const tools = toolsForPage(currentUrl, { url: () => currentUrl, goto: async () => { currentUrl = extensionUrl; } });
  await assert.rejects(tools.get("page_goto").execute("call", { url: currentUrl }), /isolated from Agent tools/);
});

test("Agent browser tools reject extension frames before reading content", async () => {
  const tools = toolsForPage("https://example.com/", {
    frameLocator: () => ({
      locator: (selector) => {
        assert.equal(selector, ":root");
        return { evaluate: async () => "chrome-extension:" };
      },
    }),
  });
  await assert.rejects(tools.get("page_read").execute("call", { frame: ["iframe"] }), /isolated from Agent tools/);
});

test("Agent browser tools refuse an already open extension document", async () => {
  const tools = toolsForPage(extensionUrl);
  await assert.rejects(tools.get("page_read").execute("call", {}), /isolated from Agent tools/);
});
