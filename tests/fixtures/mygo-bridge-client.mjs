// 适配器的测试客户端：独立临时目录、假的 security 命令，绝不接触正式数据与真实 Keychain。
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

const windows = process.platform === "win32";

export function createSandbox(name = "biny-mygo-test-") {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), name)));
  const bin = path.join(root, "bin");
  const project = path.join(root, "示例 项目");
  for (const directory of [bin, project, path.join(root, "home"), path.join(root, "data", "agent")]) mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(project, "README.md"), "# 示例\n");
  const keychain = path.join(root, "keychain.jsonl");
  const security = path.join(bin, "security");
  // 只记录服务名、账号与动作，值保存在临时目录，用来核对三个进程实际访问的命名空间。
  writeFileSync(security, `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), option = (flag) => args[args.indexOf(flag) + 1];
const store = path.join(${JSON.stringify(root)}, "items.json"), key = option("-s") + "|" + option("-a");
const items = fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, "utf8")) : {};
fs.appendFileSync(${JSON.stringify(keychain)}, JSON.stringify({ action: args[0], service: option("-s"), account: option("-a") }) + "\\n");
if (args[0] === "add-generic-password") { items[key] = fs.readFileSync(0, "utf8").trim(); fs.writeFileSync(store, JSON.stringify(items)); }
else if (!(key in items)) { process.stderr.write("The specified item could not be found in the keychain."); process.exit(44); }
else if (args[0] === "delete-generic-password") { delete items[key]; fs.writeFileSync(store, JSON.stringify(items)); }
else process.stdout.write(items[key] + "\\n");
`);
  chmodSync(security, 0o755);
  const home = path.join(root, "home");
  const system = windows
    ? { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: os.tmpdir(), TMP: os.tmpdir(), USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local") }
    : { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, TMPDIR: `${os.tmpdir()}/` };
  return {
    root, project, agentDir: path.join(root, "data", "agent"), desktopRoot: path.join(root, "data", "desktop"),
    keychainCalls: () => existsSync(keychain) ? readFileSync(keychain, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [],
    env: {
      ...system, LANG: "zh_CN.UTF-8",
      BINY_AGENT_DIR: path.join(root, "data", "agent"), BINY_KEYCHAIN_SERVICE: "com.biny.isolated.test"
    }
  };
}

/** 打包版随带的 Node。 */
export const packagedNode = (runtime) => path.join(runtime, "bin", windows ? "node.exe" : "node");

let hostProgram;
/** 编译代替界面进程的网页宿主，返回程序路径。 */
function buildWebHost() {
  if (hostProgram) return hostProgram;
  const project = fileURLToPath(new URL("../../native/mygo-desktop", import.meta.url));
  const target = path.join(mkdtempSync(path.join(os.tmpdir(), "biny-webhost-")), windows ? "testhost.exe" : "testhost");
  process.once("exit", () => rmSync(path.dirname(target), { recursive: true, force: true }));
  execFileSync("go", ["build", "-o", target, "./internal/webhost/testhost"], { cwd: project, stdio: "inherit" });
  return hostProgram = target;
}

/** 启动网页宿主。后台的网页请求转给它，它的事件按顺序送回后台。 */
function startWebHost(client) {
  const child = spawn(buildWebHost(), { stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.on("error", () => {});
  let sending = Promise.resolve();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const { id, result, error, name, payload } = JSON.parse(line);
    if (id) client.call("window.reply", { id, result, error }).catch(() => {});
    else sending = sending.then(() => client.call("native.event", { name, payload })).catch(() => {});
  });
  return child;
}

/** 共享模式用的临时主目录，正式数据、配置和系统目录都落在里面。 */
export function createSharedSandbox(name) {
  // macOS 限制本地套接字的路径长度，临时目录要短。
  const root = windows ? realpathSync.native(mkdtempSync(path.join(os.tmpdir(), name))) : mkdtempSync(path.join("/tmp", name));
  const project = path.join(root, "project"), roaming = path.join(root, "AppData", "Roaming");
  for (const directory of [project, path.join(windows ? roaming : path.join(root, "Library/Application Support"), "Biny"), path.join(root, "Downloads"), path.join(root, ".config/biny")]) mkdirSync(directory, { recursive: true });
  // Windows 的程序依赖 PATHEXT、ProgramFiles 等系统变量，其余照旧，只换掉用户目录。
  const system = windows
    ? { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(HOME|(BINY|NODE)_.*)$/iu.test(name))), USERPROFILE: root, APPDATA: roaming, LOCALAPPDATA: path.join(root, "AppData", "Local") }
    : { HOME: root, PATH: process.env.PATH, LANG: "zh_CN.UTF-8" };
  return { root, project, key: randomBytes(32), env: { ...system, BINY_MYGO_SHARED: "1" } };
}

/** 命令行里带有这段文字的进程，每行以进程号开头。 */
export function processesWith(text) {
  const listing = windows
    ? execFileSync("powershell.exe", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"], { encoding: "utf8", maxBuffer: 16_000_000 })
    : execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" });
  return listing.split(/\r?\n/u).filter((line) => line.includes(text));
}

export class BridgeClient {
  constructor(entry, sandbox, { node = process.execPath, env = {}, web = false } = {}) {
    // Windows 上和界面进程一样走命名管道。
    const pipe = windows ? `\\\\.\\pipe\\biny-bridge-test-${randomUUID()}` : undefined;
    this.input = pipe ? new PassThrough() : undefined;
    const server = pipe && createServer((socket) => {
      server.close();
      this.input.pipe(socket);
      socket.on("data", (chunk) => this.receive(chunk)).on("error", () => {});
    }).listen(pipe);
    // 和界面进程一样交出数据密钥：macOS 用只能读一次的管道，Windows 用环境变量。
    const key = !sandbox.key ? {} : windows ? { BINY_KEY: sandbox.key.toString("base64") } : { BINY_KEY_FD: "3" };
    this.child = spawn(node, [entry], { env: { ...sandbox.env, ...env, ...key, ...pipe ? { BINY_BRIDGE_PIPE: pipe } : {} }, cwd: sandbox.root, stdio: ["pipe", "pipe", "pipe", ...key.BINY_KEY_FD ? ["pipe"] : []] });
    this.child.stdio[3]?.on("error", () => {});
    this.child.stdio[3]?.end(sandbox.key);
    this.input ??= this.child.stdin;
    this.pending = new Map();
    this.host = web ? startWebHost(this) : undefined;
    this.events = [];
    this.waiters = new Set();
    this.stderr = "";
    this.buffer = Buffer.alloc(0);
    this.nextId = 1;
    this.rows = new Map();
    this.sessions = new Map();
    this.child.stderr.on("data", (chunk) => { this.stderr += chunk; });
    if (pipe) this.child.stdout.resume();
    else this.child.stdout.on("data", (chunk) => this.receive(chunk));
    this.exited = new Promise((resolve) => this.child.once("exit", (code, signal) => {
      if (server?.listening) server.close();
      this.host?.stdin.end();
      for (const { reject } of this.pending.values()) reject(new Error(`bridge exited: ${this.stderr}`));
      this.pending.clear();
      resolve({ code, signal });
    }));
  }
  receive(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4 && this.buffer.length >= 4 + this.buffer.readUInt32BE(0)) {
      const size = this.buffer.readUInt32BE(0);
      const message = JSON.parse(this.buffer.subarray(4, 4 + size).toString("utf8"));
      this.buffer = this.buffer.subarray(4 + size);
      if (message.type === "response") {
        const request = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) request?.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
        else request?.resolve(message.result);
        continue;
      }
      if (message.type === "window" && message.action === "native") { this.native(message); continue; }
      this.events.push(message);
      if (message.type === "timeline") this.applyTimeline(message);
      if (message.type === "session") this.sessions.set(message.sessionId, message);
      for (const check of this.waiters) check();
    }
  }
  /** 没有网页宿主的测试只需要知道有一块屏幕，其余操作都当作完成。 */
  native({ id, params }) {
    if (this.host) this.host.stdin.write(`${JSON.stringify({ id, params })}\n`);
    else {
      const screen = { x: 0, y: 0, width: 1440, height: 900 };
      const result = params.op === "system.start" ? { displays: [{ id: 1, bounds: screen, workArea: screen, scaleFactor: 2, primary: true }], screenRecording: false, accessibility: false } : null;
      this.call("window.reply", { id, result }).catch(() => {});
    }
  }
  applyTimeline(frame) {
    const state = frame.reset ? { rows: new Map(), order: [], seq: 0, view: frame.view } : this.rows.get(frame.sessionId);
    if (!frame.reset && (state.view !== frame.view || frame.seq !== state.seq + 1)) throw new Error(`seq gap ${state.seq} -> ${frame.seq}`);
    state.seq = frame.seq;
    for (const row of frame.rows ?? []) { if (!state.rows.has(row.key)) state.order.push(row.key); state.rows.set(row.key, row); }
    for (const { key, text } of frame.append ?? []) { const row = state.rows.get(key); state.rows.set(key, { ...row, text: row.text + text }); }
    if (frame.order) { state.order = [...frame.order]; for (const key of [...state.rows.keys()]) if (!frame.order.includes(key)) state.rows.delete(key); }
    this.rows.set(frame.sessionId, state);
  }
  timeline(sessionId) { const state = this.rows.get(sessionId); return state ? state.order.map((key) => state.rows.get(key)) : []; }
  encode(message) { const body = Buffer.from(JSON.stringify(message)); const head = Buffer.alloc(4); head.writeUInt32BE(body.length); return Buffer.concat([head, body]); }
  call(op, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.input.write(this.encode({ id, op, params })); });
  }
  async until(check, label = "condition", timeoutMs = 20_000) {
    const found = check(); if (found) return found;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(run); reject(new Error(`timeout: ${label}\n${this.stderr}`)); }, timeoutMs);
      const run = () => { let value; try { value = check(); } catch { value = undefined; } if (value) { clearTimeout(timer); this.waiters.delete(run); resolve(value); } };
      this.waiters.add(run);
    });
  }
  async desktop(method, ...args) { return (await this.call("desktop", { method, args })).value; }
  /** 走正式的「打开项目」流程，由测试代替系统面板选中文件夹。 */
  async openProject(path) {
    const seen = this.events.length;
    const opened = this.desktop("openProject");
    const request = await this.until(() => this.events.slice(seen).find((event) => event.type === "window" && event.action === "dialog.open"), "打开项目面板");
    await this.call("window.reply", { id: request.id, result: { canceled: false, filePaths: [path] } });
    return await opened;
  }
  async setup(sandbox, modelUrl, apiKey = "test-key-not-real") {
    await this.call("hello", { protocol: 2 });
    await this.call("bootstrap");
    const { project } = await this.openProject(sandbox.project);
    return await this.call("provider.save", { projectId: project.id, provider: { providerType: "openai-compatible", providerAlias: "mock", baseUrl: modelUrl, model: "mock-model", apiKey } });
  }
  /** 子代理默认关闭，走正式的设置保存流程打开。 */
  async enableSubagents(projectId) {
    const { preferenceRevision, configRevision } = await this.desktop("settingsSnapshot", projectId);
    return await this.desktop("saveSettings", projectId, {
      expectedPreferenceRevision: preferenceRevision, expectedConfigRevision: configRevision, subagent: { enabled: true, runtime: "builtin" }
    });
  }
  send(projectId, text, extra = {}) { return this.call("send", { projectId, text, messageId: randomUUID(), ...extra }); }
  async close() { this.input.end(); return await this.exited; }
}
