// 按用户的安装方式核对 Windows 安装包：静默安装到临时目录，加载原生模块，启动界面和后台进程，最后卸载。
// 用法：node scripts/verify-mygo-setup.mjs <setup.exe>。数据写在临时目录，但安装会登记开始菜单、biny:// 和卸载信息，本机已装有 Beta 时拒绝运行。
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BridgeClient, createSandbox } from "../tests/fixtures/mygo-bridge-client.mjs";

assert.equal(process.platform, "win32", "只能在 Windows 上核对安装包");
const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const { version } = read("../package.json");
const { identifier } = read("../native/mygo-desktop/mygo.json");
const setup = path.resolve(process.argv[2] ?? "");
assert.equal(path.basename(setup), `biny-mygo-beta-setup-${version}-${process.arch === "x64" ? "amd64" : process.arch}.exe`, "安装包名称必须带当前版本和架构");
const registered = () => spawnSync("reg", ["query", `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${identifier}`]).status === 0;
assert.ok(!registered(), "本机已安装 Biny MyGo Beta，请先卸载");

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "biny-setup-")));
// 路径带空格和中文，与真实的用户目录接近。
const install = path.join(root, "安装 目录");
const sandboxes = [];

async function hello(name, entry, node, sandbox, env) {
  const started = Date.now();
  const client = new BridgeClient(entry, sandbox, { node, env });
  try {
    await Promise.race([
      client.call("hello", { protocol: 2 }), client.exited.then(() => { throw new Error(`后台进程提前退出：${client.stderr}`); }),
      delay(90_000).then(() => { throw new Error(`后台进程没有响应：${client.stderr}`); })
    ]);
    console.log(`${name}后台启动用时 ${Date.now() - started} ms\n${client.stderr}`);
  } finally {
    client.child.kill();
    await Promise.race([client.exited, delay(5_000)]);
  }
}

// 卸载程序删掉主程序和登记信息后还在清理其余文件，正在删除的目录会报 EPERM，rmSync 自带的重试不覆盖读取目录这一步。
async function removeDirectory(directory) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      return;
    } catch (error) {
      if (!["EPERM", "EBUSY", "ENOTEMPTY"].includes(error.code) || Date.now() >= deadline) throw error;
      await delay(500);
    }
  }
}

try {
  // /D 必须在最后，并且不能加引号。
  execFileSync(setup, ["/S", `/D=${install}`], { windowsVerbatimArguments: true, stdio: "inherit", timeout: 600_000 });
  const app = path.join(install, "Biny MyGo Beta.exe");
  const runtime = path.join(install, "runtime"), electron = path.join(install, "electron", "electron.exe");
  const node = path.join(runtime, "bin", "node.exe");
  for (const file of [app, electron, node, path.join(install, "ghostty-vt.dll")]) assert.ok(existsSync(file), `安装后缺少 ${file}`);
  execFileSync(node, ["-e", 'for (const name of ["node-pty", "sharp", "onnxruntime-node"]) require(name); const { DatabaseSync } = require("node:sqlite"); require("sqlite-vec").load(new DatabaseSync(":memory:", { allowExtension: true }));'], { cwd: runtime, stdio: "inherit" });
  execFileSync(path.join(runtime, "node_modules", "@vscode", `ripgrep-win32-${process.arch}`, "bin", "rg.exe"), ["--version"], { stdio: "inherit" });

  const isolated = createSandbox(), shared = createSandbox(), ui = createSandbox();
  sandboxes.push(isolated.root, shared.root, ui.root);
  const { BINY_AGENT_DIR: _agent, BINY_KEYCHAIN_SERVICE: _service, ...clean } = shared.env;
  await hello("隔离模式", path.join(runtime, "dist", "desktop", "bridge", "main.js"), node, isolated);
  await hello("共享模式", path.join(runtime, "shared"), electron, { root: shared.root, env: clean }, { BINY_MYGO_SHARED: "1" });

  const { BINY_AGENT_DIR: _uiAgent, BINY_KEYCHAIN_SERVICE: _uiService, ...uiEnv } = ui.env;
  const data = path.join(root, "data"), log = path.join(data, "logs", "adapter.log");
  mkdirSync(data);
  const child = spawn(app, {
    env: { ...uiEnv, BINY_MYGO_DATA_DIR: data, BINY_MYGO_MODE: "isolated", BINY_MYGO_KEYCHAIN_SERVICE: "com.biny.mygo-beta.test" },
    stdio: ["ignore", "ignore", "pipe"]
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    const output = () => existsSync(log) ? readFileSync(log, "utf8") : "";
    for (let waited = 0; waited < 90_000 && !output().includes("后台已就绪") && child.exitCode === null; waited += 200) await delay(200);
    assert.ok(output().includes("后台已就绪"), `应用没有启动成功：${stderr.slice(-4_000)}\n${output().slice(-4_000)}`);
    assert.equal(child.exitCode, null, `应用启动后退出：${stderr.slice(-4_000)}`);
    console.log(`应用已启动：\n${output()}`);
  } finally {
    child.kill();
    await Promise.race([exited, delay(8_000)]);
  }

  // 卸载程序会先把自己复制到临时目录再删除，命令返回时还没有结束；安装目录最后才删，要等它整个消失。
  execFileSync(path.join(install, "Uninstall.exe"), ["/S"], { stdio: "inherit", timeout: 120_000 });
  for (let waited = 0; waited < 120_000 && (existsSync(install) || registered()); waited += 500) await delay(500);
  assert.ok(!existsSync(install) && !registered(), "卸载后仍有残留");
  console.log(`已验证 ${path.basename(setup)}（未签名）`);
  // 托管机器用完即销毁，不必再花一分多钟等卸载程序清完临时目录。
  if (process.env.GITHUB_ACTIONS === "true") process.exit(0);
} finally {
  // 中途失败时程序和登记信息还在，同样要卸载干净。
  const uninstaller = path.join(install, "Uninstall.exe");
  if (existsSync(uninstaller) && registered()) {
    spawnSync(uninstaller, ["/S"], { timeout: 120_000 });
    for (let waited = 0; waited < 60_000 && (existsSync(install) || registered()); waited += 500) await delay(500);
  }
  for (const directory of [root, ...sandboxes]) await removeDirectory(directory);
}
