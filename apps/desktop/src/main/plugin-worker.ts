// Trusted Worker bootstrap. Guest code receives no Node objects, callbacks, or extensions.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { Intrinsics, QuickJS } from "quickjs-wasi";
import { MAX_PLUGIN_INPUT, MAX_PLUGIN_OUTPUT } from "./plugin-contract";

const port = parentPort;
if (!port) throw new Error("plugin worker requires a parent");
const source: string = workerData;
const binary = createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm");
const wasm = new Uint8Array(await readFile(binary));
let busy = false;
port.on("message", async ({ id, input }: { id: number; input: string }) => {
  if (busy) { port.postMessage({ id, error: true }); return; }
  busy = true;
  try {
    if (Buffer.byteLength(input) > MAX_PLUGIN_INPUT) throw new Error("input too large");
    let deadline = Infinity;
    const vm = await QuickJS.create({
      wasm,
      memoryLimit: 8 * 1024 * 1024,
      maxStackSize: 256 * 1024,
      interruptHandler: () => performance.now() > deadline,
      // The embedding evalCode API also needs EVAL; it exposes no host functions.
      intrinsics: Intrinsics.EVAL | Intrinsics.JSON | Intrinsics.MAP_SET,
      wasi: () => ({ fd_write: () => 8 }),
    });
    deadline = performance.now() + 150;
    try {
      const output = vm.withScope(() => {
        const run = vm.evalCode(`(function (wire) { "use strict";
          const parse = JSON.parse, stringify = JSON.stringify;
          const operation = (${source}\n);
          if (typeof operation !== "function") throw new TypeError("expected a synchronous function");
          const value = stringify(operation(parse(wire)));
          if (typeof value !== "string" || value.length > ${MAX_PLUGIN_OUTPUT}) throw new TypeError("invalid result size");
          return value;
        })`, "plugin.js");
        const arg = vm.newString(input);
        const result = vm.callFunction(run, vm.undefined, arg);
        if (result.typeof !== "string") throw new Error("invalid result type");
        return result.toString();
      });
      if (Buffer.byteLength(output) > MAX_PLUGIN_OUTPUT) throw new Error("output too large");
      port.postMessage({ id, output });
    } finally {
      vm.dispose();
    }
  } catch {
    // Don't project guest-provided exceptions, stack traces or source into privileged UI.
    port.postMessage({ id, error: true });
  } finally {
    busy = false;
  }
});
