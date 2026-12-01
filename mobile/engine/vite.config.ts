import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// 引擎打成单个 IIFE 脚本，由原生侧内联进后台 WKWebView；依赖从仓库根 node_modules 解析。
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
