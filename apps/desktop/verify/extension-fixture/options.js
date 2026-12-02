async function runProbe(createUrl) {
  await chrome.storage.local.set({ optionsProbe: true });
  const result = await chrome.runtime.sendMessage({ type: "probe", createUrl });
  document.querySelector("#result").textContent = JSON.stringify(result);
  document.body.dataset.ready = "true";
  return result;
}

document.querySelector("#probe").addEventListener("click", () => void runProbe());
window.runProbe = runProbe;
void runProbe();
