// MyGo 开发窗口只监视 Go 源码，运行时和开发数据放在应用包外，避免每次重启复制 Node 依赖。
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const project = path.join(root, "native/mygo-desktop");
const runtime = path.join(root, "out/mygo/runtime");
const windows = process.platform === "win32";
const electron = windows ? "../electron/electron.exe" : "../electron/Electron.app/Contents/MacOS/Electron";
const appData = windows ? process.env.APPDATA ?? path.join(homedir(), "AppData/Roaming") : path.join(homedir(), "Library/Application Support");
const shared = process.argv.includes("--shared");
if (process.argv.includes("--rebuild") || shared && !["shared/main.mjs", electron].every((file) => existsSync(path.join(runtime, file))) || !["dist/desktop/bridge/main.js", windows ? "bin/node.exe" : "bin/node", "package.json", "node_modules"].every((file) => existsSync(path.join(runtime, file)))) {
  execFileSync(process.execPath, ["scripts/build-mygo-beta.mjs", "--runtime-only"], { cwd: root, stdio: "inherit" });
}

const preview = path.join(project, ".mygo/preview");
mkdirSync(preview, { recursive: true });
const { name, slug, identifier, version, macos } = JSON.parse(readFileSync(path.join(project, "mygo.json"), "utf8"));
copyFileSync(path.join(root, "build/icon-master.png"), path.join(preview, "icon.png"));
writeFileSync(path.join(preview, "mygo.json"), JSON.stringify({
  name, slug, identifier, version, macos, icon: "icon.png", main: "../.."
}, null, 2) + "\n");

execFileSync("go", ["tool", "mygo", "dev", "-sign", "-", ".mygo/preview"], {
  cwd: project, stdio: "inherit",
  env: {
    ...process.env,
    BINY_MYGO_RUNTIME: runtime,
    BINY_MYGO_MODE: shared ? "shared" : "isolated",
    BINY_MYGO_DATA_DIR: process.env.BINY_MYGO_DATA_DIR || path.join(appData, "Biny MyGo Beta Dev"),
    BINY_MYGO_KEYCHAIN_SERVICE: process.env.BINY_MYGO_KEYCHAIN_SERVICE || "com.biny.mygo-beta.dev"
  }
});
