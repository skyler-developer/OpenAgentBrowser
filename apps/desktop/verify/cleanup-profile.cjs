const { spawn } = require("node:child_process");
const { rm } = require("node:fs/promises");

function removeProfile(profile) {
  if (process.platform !== "win32") return rm(profile, { recursive: true, force: true, maxRetries: 3 });
  // Chromium can keep profile databases locked until the Electron process exits. Defer recursive
  // deletion to a short-lived Node process so cleanup cannot deadlock the verification result.
  const cleanup = `
    const fs = require("node:fs");
    const deadline = Date.now() + 30000;
    for (;;) {
      try { fs.rmSync(process.argv[1], { recursive: true, force: true }); break; }
      catch (error) {
        if (Date.now() >= deadline) process.exit(1);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }
    }
  `;
  spawn(process.execPath, ["-e", cleanup, profile], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  }).unref();
}

module.exports = { removeProfile };
