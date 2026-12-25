// 按用户的安装方式核对 MyGo 安装包：挂载 DMG，把应用复制出来，检查签名，再从复制出的应用启动界面和后台进程。
// 用法：node scripts/verify-mygo-dmg.mjs <dmg>。全程使用临时目录和独立的钥匙串服务名，不读取本机的 Biny 数据。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BridgeClient, createSandbox } from "../tests/fixtures/mygo-bridge-client.mjs";

const image = path.resolve(process.argv[2] ?? "");
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(path.basename(image), `biny-mygo-beta-${version}-arm64.dmg`, "安装包名称必须带当前版本和架构");
const signed = Boolean(process.env.BINY_MYGO_SIGN_IDENTITY);
// Electron 的套接字路径有长度上限，目录要短。
const root = realpathSync(mkdtempSync("/tmp/biny-dmg-"));
const mount = path.join(root, "image");
const app = path.join(root, "Biny MyGo Beta.app");
const run = (command, args, options) => execFileSync(command, args, { encoding: "utf8", ...options });
const sandboxes = [];

async function hello(entry, node, sandbox, env) {
  const client = new BridgeClient(entry, sandbox, { node, env });
  try {
    await Promise.race([client.call("hello", { protocol: 2 }), delay(60_000).then(() => { throw new Error(`后台进程没有响应：${client.stderr}`); })]);
  } finally {
    client.child.kill();
    await Promise.race([client.exited, delay(5_000)]);
    client.child.kill("SIGKILL");
  }
}

try {
  mkdirSync(mount);
  run("hdiutil", ["attach", image, "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount]);
  try {
    assert.deepEqual(readdirSync(mount).filter(name => !name.startsWith(".")).sort(), ["Applications", "Biny MyGo Beta.app"]);
    run("ditto", [path.join(mount, "Biny MyGo Beta.app"), app]);
  } finally {
    run("hdiutil", ["detach", mount, "-force"]);
  }
  run("codesign", ["--verify", "--deep", "--strict", app]);
  assert.equal(run("/usr/libexec/PlistBuddy", ["-c", "Print CFBundleShortVersionString", path.join(app, "Contents/Info.plist")]).trim(), version);
  if (signed) {
    for (const file of [app, image]) run("xcrun", ["stapler", "validate", file]);
    run("spctl", ["--assess", "--type", "exec", app]);
  }

  const runtime = path.join(app, "Contents/Resources/runtime");
  const node = path.join(runtime, "bin/node");
  // 启用 Hardened Runtime 后，签名不完整的原生模块在加载时才会失败。
  run(node, ["-e", 'for (const name of ["node-pty", "sharp", "onnxruntime-node"]) require(name); const { DatabaseSync } = require("node:sqlite"); require("sqlite-vec").load(new DatabaseSync(":memory:", { allowExtension: true }));'], { cwd: runtime });
  run(path.join(runtime, "node_modules/@vscode/ripgrep-darwin-arm64/bin/rg"), ["--version"]);
  for (const name of ["activity-ocr", "activity-input-monitor", "activity-browser-tab", "focused-window-probe", "calendar-reader", "computer-use.app"]) {
    assert.ok(existsSync(path.join(runtime, "out/native", name)), `安装包缺少 ${name}`);
  }

  const isolated = createSandbox();
  const shared = createSandbox();
  sandboxes.push(isolated.root, shared.root);
  mkdirSync(path.join(root, "home/Library/Application Support/Biny"), { recursive: true });
  await Promise.all([
    hello(path.join(runtime, "dist/desktop/bridge/main.js"), node, isolated),
    hello(path.join(runtime, "shared"), path.join(app, "Contents/Resources/electron/Electron.app/Contents/MacOS/Electron"),
      { root, env: { HOME: path.join(root, "home"), PATH: process.env.PATH } }, { BINY_MYGO_SHARED: "1" })
  ]);

  // 界面进程要能在签名后加载自带的动态库，并拉起后台进程。
  const data = path.join(root, "data");
  const ui = spawn(path.join(app, "Contents/MacOS/Biny MyGo Beta"), {
    env: { HOME: path.join(root, "home"), PATH: process.env.PATH, TMPDIR: `${root}/`, BINY_MYGO_DATA_DIR: data, BINY_MYGO_MODE: "isolated", BINY_MYGO_KEYCHAIN_SERVICE: "com.biny.mygo-beta.test" },
    stdio: ["ignore", "ignore", "pipe"]
  });
  let stderr = "";
  ui.stderr.on("data", chunk => { stderr += chunk; });
  try {
    const log = path.join(data, "logs", "adapter.log");
    const ready = () => existsSync(log) && readFileSync(log, "utf8").includes("后台已就绪");
    for (let waited = 0; waited < 60_000 && !ready() && ui.exitCode === null; waited += 200) await delay(200);
    assert.ok(ready(), `应用没有启动成功：${stderr.slice(-4_000)}`);
    assert.equal(ui.exitCode, null, `应用启动后退出：${stderr.slice(-4_000)}`);
  } finally {
    const exited = new Promise(resolve => ui.once("exit", resolve));
    if (ui.exitCode === null) {
      ui.kill();
      await Promise.race([exited, delay(8_000)]);
      ui.kill("SIGKILL");
    }
  }
  console.log(`已验证 ${path.basename(image)}（${signed ? "Developer ID 签名并公证" : "ad-hoc 签名"}）`);
} finally {
  for (const directory of [root, ...sandboxes]) rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
