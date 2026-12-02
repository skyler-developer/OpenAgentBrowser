import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: "src/main/index.ts", "plugin-worker": "src/main/plugin-worker.ts" },
        output: { entryFileNames: "[name].js" },
      },
    },
  },
  // The preload runs sandboxed, so it must stay CommonJS even though the package is ESM.
  // Browser-action support must be bundled: sandboxed preloads cannot require arbitrary packages
  // from node_modules at runtime.
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { index: "src/preload/index.ts", "extension-compat": "src/preload/extension-compat.ts" },
        output: { format: "cjs", entryFileNames: "[name].js" },
      },
    },
  },
  renderer: {
    plugins: [react()],
  },
});
