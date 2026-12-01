// Dev runs launch the shared Electron.app binary, so the Dock label and About panel read that copy's
// Info.plist rather than ours. Rewrite its display name before `electron-vite dev` starts, and
// re-register the bundle so LaunchServices drops the cached "Electron" name it hands to the Dock.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

if (process.platform !== "darwin") process.exit(0);

const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

const { productName } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (!productName) throw new Error("package.json has no productName");

const binary = createRequire(import.meta.url)("electron");
const bundle = resolve(dirname(binary), "../..");
const plist = resolve(bundle, "Contents/Info.plist");

for (const key of ["CFBundleName", "CFBundleDisplayName"]) {
  const current = execFileSync("plutil", ["-extract", key, "raw", plist], { encoding: "utf8" }).trim();
  if (current === productName) continue;
  execFileSync("plutil", ["-replace", key, "-string", productName, plist]);
  console.log(`[dev-app-name] ${key} -> ${productName}`);
}

// LaunchServices keeps the first-seen name per bundle id; re-registering is what updates the Dock tile.
execFileSync(LSREGISTER, ["-f", bundle], { stdio: "ignore" });
