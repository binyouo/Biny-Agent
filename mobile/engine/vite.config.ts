import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [{
    name: "mobile-terminal",
    generateBundle() {
      const asset = (file: string) => readFileSync(path.join(here, "../../node_modules/@xterm", file), "utf8");
      const licenses = ["xterm", "addon-fit"].map(name => asset(name + "/LICENSE")).join("\n");
      const source = readFileSync(path.join(here, "terminal.html"), "utf8")
        .replace("/* xterm.css */", () => asset("xterm/css/xterm.css"))
        .replace("/* xterm.js */", () => asset("xterm/lib/xterm.js"))
        .replace("/* addon-fit.js */", () => asset("addon-fit/lib/addon-fit.js"));
      this.emitFile({ type: "asset", fileName: "terminal.html", source: source + `\n<!-- ${licenses} -->` });
    }
  }],
  build: {
    outDir: path.join(here, "../ios/BinyMobile/Resources"),
    emptyOutDir: false,
    minify: true,
    target: "safari16",
    lib: { entry: path.join(here, "engine.ts"), formats: ["iife"], name: "BinyEngineBundle", fileName: () => "engine.js" }
  }
});
