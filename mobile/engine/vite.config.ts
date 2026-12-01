import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  build: {
    outDir: path.join(here, "../ios/BinyMobile/Resources"),
    emptyOutDir: false,
    minify: true,
    target: "safari16",
    lib: { entry: path.join(here, "engine.ts"), formats: ["iife"], name: "BinyEngineBundle", fileName: () => "engine.js" }
  }
});
