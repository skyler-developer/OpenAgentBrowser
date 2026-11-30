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
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: { output: { format: "cjs", entryFileNames: "[name].js" } },
    },
  },
  renderer: {
    plugins: [react()],
  },
});
