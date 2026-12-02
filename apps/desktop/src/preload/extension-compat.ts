// Electron exposes a partial `browser` namespace alongside `chrome`. Some MV3 extensions prefer
// `browser`, which would otherwise bypass electron-chrome-extensions and miss its injected APIs.
import { contextBridge } from "electron";

function alignBrowserNamespace(): void {
  const scope = globalThis as typeof globalThis & { browser?: unknown };
  if (!globalThis.chrome || scope.browser === globalThis.chrome) return;
  Object.defineProperty(scope, "browser", {
    value: globalThis.chrome,
    configurable: true,
    enumerable: true,
    writable: true,
  });
}

const scope = globalThis as typeof globalThis & { location?: { href?: string } };
if (process.type === "service-worker" || scope.location?.href?.startsWith("chrome-extension://")) {
  if (process.contextIsolated) contextBridge.executeInMainWorld({ func: alignBrowserNamespace });
  else alignBrowserNamespace();
}
