import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Writable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultConfig } from "../src/config/schema.js";
import { waitForHostRegistration } from "../src/runtime/host/lifecycle.js";
import { requestBrowser } from "../src/tools/browser.js";
import { startMockModel } from "./fixtures/mygo-mock-model.mjs";
import { BridgeClient, packagedNode } from "./fixtures/mygo-bridge-client.mjs";

// 使用随包的 Node 和临时 HOME，只在显式指定已打包的运行时时执行。
const runtime = process.env.BINY_MYGO_TEST_RUNTIME;
test("共享模式互斥、浏览器环境持久化和 MCP 服务管理", {
  skip: process.platform !== "darwin" || !runtime, timeout: 120_000
}, async () => {
  // macOS 上 Unix socket 的路径有长度限制。
  const root = mkdtempSync("/tmp/biny-shared-");
  mkdirSync(path.join(root, "Library/Application Support/Biny"), { recursive: true });
  const env = { HOME: root, PATH: process.env.PATH, LANG: "zh_CN.UTF-8", BINY_MYGO_SHARED: "1" };
  const node = packagedNode(runtime!);
  const key = randomBytes(32);
  const launch = (extra = {}) => new BridgeClient(path.join(runtime!, "shared"), { root, env, key }, { node, env: extra });
  const model = await startMockModel();
  const config = path.join(root, ".config/biny/config.json");
  const registration = path.join(root, ".config/biny/desktop-host.json");
  mkdirSync(path.dirname(config), { recursive: true });
  const obsolete = JSON.stringify({ executable: "/removed/Electron", appPath: "/removed/Biny" });
  writeFileSync(registration, obsolete);
  writeFileSync(config, JSON.stringify(defaultConfig, null, 2), { mode: 0o600 });
  const workers = () => execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8" })
    .split("\n").filter(line => line.includes(root + "/") && line.includes(node) && /--biny-(runtime-host|memory-owner)/u.test(line));
  const stopWorkers = async () => {
    for (const line of workers()) {
      try { process.kill(Number.parseInt(line, 10), "SIGTERM"); } catch { /* 已退出 */ }
    }
    const deadline = Date.now() + 15_000;
    while (workers().length) {
      assert.ok(Date.now() < deadline, "临时档案的后台服务未退出");
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  };
  const agentDir = process.env.BINY_AGENT_DIR;
  let active = launch();
  try {
    const hello = await active.call("hello", { protocol: 2 });
    assert.equal(hello.agentDir, path.join(root, ".biny/agent"));
    const other = launch();
    try {
      await assert.rejects(other.call("hello", { protocol: 2 }), /正在使用原有数据/u);
      assert.equal((await other.exited).code, 73);
    } finally { await other.close(); }
    assert.equal((await active.desktop("remoteAccessStatus")).state, "disabled");
    assert.deepEqual((await active.desktop("remoteClientStatus")).hosts, []);
    await assert.rejects(active.desktop("remoteClientOpen", { link: "not-a-pairing-link", remember: false }));
    await assert.rejects(active.desktop("remotePairingQRCode", "not-a-pairing-link"));
    const { document } = await active.call("remote.page", {});
    assert.match(document, /<video[^>]*><\/video>/u);
    assert.match(document, /RemoteScreen\.Post/u, "画面区脚本随应用打包");
    assert.doesNotMatch(document, /https?:\/\/|<script src/u, "画面区不引用外部资源");
    await assert.rejects(active.call("remote.request", { window: "w1", input: { method: "projects" } }), /已断开/u);
    const history = await active.desktop("activitySnapshot");
    assert.equal(history.state, "paused");
    assert.equal(history.collectorAvailable, true);
    const permissions = await active.desktop("activityPermissions");
    assert.ok(["granted", "denied"].includes(permissions.screenRecording));
    assert.equal(typeof permissions.accessibility, "boolean");
    assert.equal((await active.desktop("activitySnapshot")).state, "paused");
    assert.equal((await active.desktop("computerStatus")).preview, defaultConfig.computer.previewEnabled);
    assert.deepEqual((await active.desktop("appshotsState")).settings, defaultConfig.appshots);
    await assert.rejects(active.desktop("computerControl", "invalid"));
    await assert.rejects(active.desktop("appshotsSettings", { target: "invalid" }));
    assert.equal((await active.desktop("appshotsSettings", { target: "new" })).settings.target, "new");
    assert.equal(workers().length, 0);
    const directory = path.join(root, "project");
    mkdirSync(directory);
    const { project } = await active.openProject(directory);
    // 命令行和 Agent 用同一条本地通道操作桌面应用，截图交给原生窗口完成。
    const desktop = JSON.parse(readFileSync(path.join(root, ".config/biny/computer-desktop.json"), "utf8"));
    const listed = await requestBrowser(desktop, "desktop_command", { action: "project.list" }) as { projects: Array<{ id: string }> };
    assert.deepEqual(listed.projects.map(({ id }) => id), [project.id]);
    const outputPath = path.join(root, "shot.png");
    const shot = requestBrowser(desktop, "desktop_command", { action: "capture", outputPath, options: { scope: "content" } });
    const asked = await active.until(() => active.events.find((event: { action?: string }) => event.action === "window.capture"), "截图请求");
    assert.deepEqual(asked.params, { scope: "content", privacy: true, outputPath });
    await active.call("window.reply", { id: asked.id, result: { path: outputPath, width: 10, height: 5 } });
    assert.deepEqual(await shot, { path: outputPath, width: 10, height: 5 });
    await assert.rejects(requestBrowser(desktop, "desktop_command", { action: "capture", outputPath, options: { scope: "screen" } }));
    const trial = await active.call("privacy.preview", { text: "联系 dev@acme-corp.test" });
    assert.ok(trial.samples.length > 0);
    assert.deepEqual(trial.tokens.map(({ type }: { type: string }) => type), ["text", "masked"]);
    const profile = await active.desktop("browserEnvironmentCreate", { name: "fixture", proxy: { mode: "direct" } });
    await active.desktop("browserEnvironmentUpdate", profile.id, { name: "updated", proxy: { mode: "system" } });
    const before = readFileSync(config);
    await active.close();
    assert.equal(existsSync(path.join(root, ".config/biny/computer-desktop.json")), false, "退出后不留下失效的入口");
    active = launch();
    await active.call("hello", { protocol: 2 });
    const restored = await active.call("bootstrap");
    assert.equal(restored.activeProjectId, project.id);
    assert.equal((await active.desktop("appshotsState")).settings.target, "new");
    const skills = await active.desktop("skillCatalog", project.id);
    const skill = skills.skills.find((entry: { name: string }) => entry.name === "browser");
    assert.ok(skill);
    assert.ok((await active.desktop("skillFileRead", skill.id, "SKILL.md", project.id)).content.length > 0);
    assert.deepEqual((await active.desktop("pluginCatalog", project.id)).plugins, []);
    const processes = execFileSync("/bin/ps", ["-axww", "-o", "command="], { encoding: "utf8" }).split("\n");
    assert.equal(processes.some(line => line.includes(root) && line.includes("--biny-runtime-host")), false);
    assert.deepEqual(readFileSync(config), before);
    assert.equal(model.requests.length, 0);
    // 模拟异常退出，不能依靠正常关闭流程释放档案锁。
    active.child.kill("SIGKILL");
    assert.equal((await active.exited).signal, "SIGKILL");
    active = launch();
    await active.call("hello", { protocol: 2 });
    assert.equal((await active.call("bootstrap")).activeProjectId, project.id);
    assert.deepEqual(readFileSync(config), before);
    assert.equal(model.requests.length, 0);
    const environments = await active.desktop("browserEnvironments");
    assert.equal(environments.find((item: { id: string }) => item.id === profile.id)?.name, "updated");
    await active.desktop("browserEnvironmentDelete", profile.id);
    assert.equal((await active.desktop("browserEnvironments")).length, 1);

    const draft = {
      name: "mygo-test", transport: "stdio", command: process.execPath, env: [], headers: [],
      args: [fileURLToPath(new URL("./fixtures/file-change-mcp.mjs", import.meta.url))]
    };
    const initial = await active.desktop("mcpSnapshot");
    const result = await active.desktop("mcpTestServer", null, draft);
    assert.ok(result.success, result.error);
    assert.equal(result.toolNames.length, 1);
    const added = await active.desktop("mcpUpsertServer", null, null, draft, initial.configRevision);
    const disabled = await active.desktop("mcpSetEnabled", null, draft.name, false, added.configRevision);
    assert.equal(disabled.servers.find((server: { name: string }) => server.name === draft.name)?.enabled, false);
    const removed = await active.desktop("mcpDeleteServer", null, draft.name, disabled.configRevision);
    assert.equal(removed.servers.length, initial.servers.length);
    await active.call("provider.save", { projectId: project.id, provider: {
      providerType: "openai-compatible", providerAlias: "localtest", baseUrl: model.url, model: "mock-model"
    } });
    await active.desktop("memorySleepStatus", project.id);
    const { sessionId } = await active.send(project.id, "共享模式测试");
    await active.call("session.open", { projectId: project.id, sessionId });
    await active.until(() => active.timeline(sessionId).some((row: { kind: string }) => row.kind === "actions"), "共享模式回复");
    assert.ok(model.requests.length > 0);
    assert.ok(workers().some(line => line.includes("--biny-runtime-host")));
    await active.close();
    await stopWorkers();
    const settled = readFileSync(config);
    const requests = model.requests.length;
    active = launch();
    await active.call("hello", { protocol: 2 });
    await active.call("bootstrap");
    await active.call("session.open", { projectId: project.id, sessionId, paged: true });
    await active.call("composer.catalog", { projectId: project.id });
    await active.until(() => active.timeline(sessionId).some((row: { kind: string }) => row.kind === "actions"), "恢复已保存的回复");
    assert.equal(workers().some(line => line.includes("--biny-runtime-host")), false);
    assert.equal(model.requests.length, requests);
    assert.deepEqual(readFileSync(config), settled);
    assert.equal(readFileSync(registration, "utf8"), obsolete);

    // 使用临时档案打开个人助手和分页历史，汇总只读，不发送提示词。
    const main = await active.desktop("personalMain");
    assert.ok(main.projectId && main.sessionId);
    assert.deepEqual((await active.call("bootstrap")).personalMain, main);
    const opened = await active.call("session.open", { ...main, paged: true });
    assert.equal(opened.title, "Biny");
    assert.deepEqual(active.timeline(main.sessionId), []);
    const overview = await active.desktop("personalOverview");
    for (const key of ["approvals", "runs", "routines", "results", "sessions"]) {
      assert.ok(Array.isArray(overview[key]), key);
    }
    assert.equal(model.requests.length, requests);

    // 安装好的应用启动后登记自己，命令行版据此唤起后台服务，不带共享标记也能启动。
    await active.close();
    await stopWorkers();
    const window = path.join(root, "Biny.app/Contents/MacOS/Biny");
    active = launch({ BINY_MYGO_APP: window });
    await active.call("hello", { protocol: 2 });
    const registered = JSON.parse(readFileSync(registration, "utf8"));
    assert.deepEqual(registered, { executable: node, appPath: path.resolve(runtime!, "shared"), window });
    await active.close();
    const workspace = path.join(root, "cli-project");
    mkdirSync(workspace);
    const { BINY_MYGO_SHARED: _shared, ...plain } = env;
    const host = spawn(registered.executable, [registered.appPath, "--biny-runtime-host", "--workspace-root", workspace, "--persistence-root", workspace, "--lifecycle-mode", "service"], { env: { ...plain, TMPDIR: os.tmpdir(), BINY_KEY_FD: "3" }, stdio: ["ignore", "ignore", "pipe", "pipe"] });
    (host.stdio[3] as Writable).end(key);
    host.stderr.resume();
    // 等待登记时也会读取数据目录的位置，测试进程要指向临时档案。
    process.env.BINY_AGENT_DIR = path.join(root, ".biny/agent");
    assert.equal((await waitForHostRegistration(workspace, host)).pid, host.pid, "没有共享标记时后台服务也应启动");
  } finally {
    if (agentDir === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = agentDir;
    await active.close();
    await model.close();
    // 只清理临时档案派生出的后台服务，避免它们稍后重新创建测试目录。
    await stopWorkers();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
