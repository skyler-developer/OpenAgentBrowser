chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.local.set({ installed: true });
});

chrome.storage.local.get("workerStarts").then(({ workerStarts = 0 }) => {
  return chrome.storage.local.set({ workerStarted: true, workerStarts: workerStarts + 1 });
});

void chrome.action.setBadgeText({ text: "MV3" });

if (globalThis.browser !== globalThis.chrome) throw new Error("browser namespace is not aligned with chrome");

browser.commands.onCommand.addListener((command) => {
  void chrome.storage.local.set({ lastCommand: command });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "probe") return;
  void (async () => {
    const stored = await chrome.storage.local.get(["installed", "optionsProbe", "workerStarted", "workerStarts"]);
    const tabs = await chrome.tabs.query({});
    let created = null;
    if (message.createUrl) created = await chrome.tabs.create({ url: message.createUrl, active: true });
    sendResponse({
      ok: true,
      stored,
      tabCount: tabs.length,
      tabUrls: tabs.map((tab) => tab.url),
      hasHttpTab: tabs.some((tab) => tab.url?.startsWith("http://127.0.0.1:")),
      created: created ? { id: created.id, url: created.url } : null,
    });
  })().catch((error) => sendResponse({ ok: false, error: String(error) }));
  return true;
});
