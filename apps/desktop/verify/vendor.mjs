// Copies the terminal runtime files the verification pages need out of node_modules into a git-ignored
// vendor directory, so the pages can be opened over file:// without a bundler.
//   node apps/desktop/verify/vendor.mjs
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const files = [
  ["@xterm/xterm/lib/xterm.js", "xterm.js"],
  ["@xterm/xterm/css/xterm.css", "xterm.css"],
  ["@xterm/addon-fit/lib/addon-fit.js", "addon-fit.js"],
  ["@xterm/addon-canvas/lib/addon-canvas.js", "addon-canvas.js"],
];
const out = join(here, "pages", "vendor");
mkdirSync(out, { recursive: true });
for (const [from, to] of files) {
  copyFileSync(require.resolve(from), join(out, to));
  console.log(`vendored ${to}`);
}
