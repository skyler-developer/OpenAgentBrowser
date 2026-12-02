(async () => {
  try {
    const [stored, probe] = await Promise.all([
      chrome.storage.local.get(["installed", "workerStarted"]),
      chrome.runtime.sendMessage({ type: "probe" }),
    ]);
    document.querySelector("#result").textContent = JSON.stringify({ stored, probe });
    document.body.dataset.ready = "true";
  } catch (error) {
    document.querySelector("#result").textContent = String(error);
    document.body.dataset.error = "true";
  }
})();
