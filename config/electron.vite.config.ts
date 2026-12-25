import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: path.join(root, "src/desktop/electron/main/index.ts"),
          searchIndexWorker: path.join(root, "src/session/searchIndexWorker.ts"),
          toolOptimizationWorker: path.join(root, "src/session/toolOptimizationWorker.ts"),
        }
      }
    }
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: path.join(root, "src/desktop/electron/preload/index.ts"),
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs"
        }
      }
    }
  },
  renderer: {
    root: path.join(root, "src/desktop/renderer"),
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          index: path.join(root, "src/desktop/renderer/index.html"),
          remote: path.join(root, "src/desktop/renderer/remote.html")
        }
      }
    }
  }
});
