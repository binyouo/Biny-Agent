import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Worker } from "node:worker_threads";
import { AcpClient } from "../src/acp/client.js";
import { acpConfigSchema } from "../src/config/schema.js";
import { DesktopTerminalManager } from "../src/desktop/electron/main/DesktopTerminalManager.js";
import { findClaudeSubagentCli, runSubagentCli } from "../src/extensions/subagentCli.js";
import { readGitBranch } from "../src/tui/runtime/gitBranch.js";
import { runShellCommand } from "../src/tools/shell/runCommand.js";
import { interactiveShellInvocation, shellCommandInvocation } from "../src/tools/shell/shell.js";
import { programPath } from "../src/utils/programs.js";

const skip = process.platform === "win32" ? false : "requires Windows";
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
const windowsPowerShell = { kind: "powershell" as const, executable: path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") };

test("Windows 只在 PATH 里查找程序，不看工作目录", () => {
  const files = new Set(["C:\\Shims\\git.cmd", "C:\\Tools\\git.exe", "C:\\Program Files\\nodejs\\npx.cmd", "C:\\Agents\\claude.cmd", "D:\\Other\\git.exe"]);
  const find = (name: string, batch = false, env: NodeJS.ProcessEnv = { Path: '.;bin;C:\\Shims;"C:\\Tools";C:\\Program Files\\nodejs' }): string =>
    programPath(name, { platform: "win32", env, batch, isFile: (file) => files.has(file) });
  assert.equal(find("git"), "C:\\Tools\\git.exe");
  assert.equal(find("git.exe"), "C:\\Tools\\git.exe");
  assert.equal(find("git", true), "C:\\Shims\\git.cmd");
  assert.equal(find("npx", true), "C:\\Program Files\\nodejs\\npx.cmd");
  assert.equal(find("git", false, { Path: "C:\\Tools", PATH: "D:\\Other" }), "D:\\Other\\git.exe", "服务器配置里的 PATH 覆盖继承的");
  assert.equal(find("C:\\Agents\\claude", true), "C:\\Agents\\claude.cmd");
  assert.equal(find("tools\\agent.exe"), "tools\\agent.exe");
  for (const [name, env] of [["npx", undefined], ["missing", undefined], ["git", {}], ["C:\\Agents\\missing", undefined]] as const) assert.throws(() => find(name, false, env), { code: "ENOENT", message: `spawn ${name} ENOENT` });
  assert.equal(programPath("git", { platform: "linux", isFile: () => false }), "git");
});

test("只有 Biny 要在里面运行命令的 Windows PowerShell 才放宽默认的脚本策略", () => {
  const relaxed = /if \(-not \$__binyPolicy -or \$__binyPolicy -eq 'Restricted'\) \{ \$env:PSExecutionPolicyPreference = 'RemoteSigned' \}/u;
  const script = (kind: "powershell" | "pwsh"): string => Buffer.from(shellCommandInvocation({ kind, executable: kind }, "npm test", {}).args.at(-1)!, "base64").toString("utf16le");
  assert.match(script("powershell"), relaxed);
  assert.doesNotMatch(script("pwsh"), /ExecutionPolicy/u);
  assert.match(interactiveShellInvocation(windowsPowerShell, true).args.join(" "), relaxed);
  assert.deepEqual(interactiveShellInvocation(windowsPowerShell).args, ["-NoLogo"]);
  assert.deepEqual(interactiveShellInvocation({ kind: "pwsh", executable: "pwsh" }, true).args, ["-NoLogo"]);
});

/** 与 npm 在 Windows 上生成的三个文件相同，程序本身放在 node_modules 里。 */
async function installProgram(directory: string, name: string, source: string): Promise<void> {
  const script = `node_modules\\${name}\\cli.mjs`;
  await mkdir(path.join(directory, "node_modules", name), { recursive: true });
  await writeFile(path.join(directory, script), source);
  await writeFile(path.join(directory, name), `#!/bin/sh\nexec node "$(dirname "$0")/node_modules/${name}/cli.mjs" "$@"\n`);
  await writeFile(path.join(directory, `${name}.cmd`), [
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*`, ""
  ].join("\r\n"));
  await writeFile(path.join(directory, `${name}.ps1`), `$basedir = Split-Path $MyInvocation.MyCommand.Definition -Parent\n& node.exe "$basedir\\${script}" $args\nexit $LASTEXITCODE\n`);
}

/** 工作目录里放着同名文件，运行到它就会留下 planted.txt。 */
async function sandbox(t: TestContext, name: string, source: string): Promise<{ bin: string; workspace: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "biny programs 中文 "));
  const bin = path.join(root, "bin (x86) tools"), workspace = path.join(root, "workspace");
  const previous = process.env.PATH;
  t.after(async () => {
    process.env.PATH = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await mkdir(bin);
  await mkdir(workspace);
  await installProgram(bin, name, source);
  await writeFile(path.join(workspace, `${name}.cmd`), "@echo planted> \"%~dp0planted.txt\"\r\n");
  process.env.PATH = `${bin};${path.dirname(process.execPath)};${path.join(systemRoot, "System32")}`;
  return { bin, workspace };
}

test("打开的项目里有 git.exe 时仍使用已安装的 Git", { skip }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "biny programs git "));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  execFileSync("git", ["init", "-b", "main", root]);
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-m", "init"]);
  await copyFile(path.join(systemRoot, "System32", "whoami.exe"), path.join(root, "git.exe"));
  assert.equal(await readGitBranch(root), "main");
});

test("启动 npm 安装的 Claude，参数和输入原样传到", { skip, timeout: 60_000 }, async (t) => {
  const { bin, workspace } = await sandbox(t, "claude", `let input = "";
for await (const chunk of process.stdin) input += chunk;
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify({ args: process.argv.slice(2), input }) }));`);
  const installed = await findClaudeSubagentCli();
  assert.equal(installed, path.join(bin, "claude.cmd"));
  const model = String.raw`a&b "c d" %PATH% ^e \f"`, prompt = "第一行\n第二行 & %PATH%";
  for (const command of [installed, undefined]) {
    const output = await runSubagentCli({ runtime: "claude-code", command, model, prompt, cwd: workspace, signal: AbortSignal.timeout(30_000), onActivity() {}, async onEvent() {} });
    const received = JSON.parse(output) as { args: string[]; input: string };
    assert.deepEqual([received.args.at(-1), received.input], [model, prompt]);
  }
  await assert.rejects(readFile(path.join(workspace, "planted.txt")), { code: "ENOENT" });
});

test("取消后，经 .cmd 启动的程序也一起结束", { skip, timeout: 60_000 }, async (t) => {
  const { workspace } = await sandbox(t, "claude", `import { writeFileSync } from "node:fs";
writeFileSync("pid.txt", String(process.pid));
setInterval(() => {}, 1000);`);
  const controller = new AbortController();
  const running = runSubagentCli({ runtime: "claude-code", prompt: "", cwd: workspace, signal: controller.signal, onActivity() {}, async onEvent() {} });
  running.catch(() => undefined);
  let pid = 0;
  for (const deadline = Date.now() + 30_000; !pid; await delay(50)) {
    assert.ok(Date.now() < deadline, "程序没有启动");
    pid = Number(await readFile(path.join(workspace, "pid.txt"), "utf8").catch(() => "0"));
  }
  controller.abort();
  await assert.rejects(running, { name: "AbortError" });
  for (const deadline = Date.now() + 10_000; ; await delay(50)) {
    try {
      process.kill(pid, 0);
    } catch {
      break;
    }
    assert.ok(Date.now() < deadline, "取消后程序仍在运行");
  }
});

test("连接 npm 安装的外部 Agent", { skip, timeout: 60_000 }, async (t) => {
  const { workspace } = await sandbox(t, "sample-agent", await readFile(path.resolve("tests/fixtures/acp-agent.mjs"), "utf8"));
  const client = new AcpClient({ cwd: workspace, launch: acpConfigSchema.parse({ command: "sample-agent", args: ["--config-options"] }) });
  try {
    assert.equal((await client.connect()).sessionId, "fixture-session");
  } finally {
    await client.close();
  }
  await assert.rejects(readFile(path.join(workspace, "planted.txt")), { code: "ENOENT" });
});

test("默认禁止脚本时，Agent 的命令仍能运行 npm 这类程序", { skip, timeout: 60_000 }, async (t) => {
  const { workspace } = await sandbox(t, "npm", 'console.log(process.argv.slice(2).join(" ")); process.exit(5);');
  await rm(path.join(workspace, "npm.cmd"));
  const result = await runShellCommand(workspace, "npm run build", { shell: windowsPowerShell, env: { PSExecutionPolicyPreference: "Restricted" }, timeoutMs: 30_000 });
  assert.deepEqual([result.exitCode, result.stdout.trim()], [5, "run build"], result.stderr);
});

test("默认禁止脚本时，项目预览照常启动，服务器崩溃后说明原因", { skip, timeout: 90_000 }, async (t) => {
  const { workspace } = await sandbox(t, "npm", `import { createServer } from "node:http";
const server = createServer((request, response) => { response.end("ok"); if (request.url === "/crash") setTimeout(() => { console.log("server crashed"); process.exit(7); }, 100); });
server.listen(0, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port + "/"));`);
  const previous = { ProgramFiles: process.env.ProgramFiles, PSExecutionPolicyPreference: process.env.PSExecutionPolicyPreference };
  const manager = new DesktopTerminalManager(() => undefined);
  const threads: Promise<unknown>[] = [];
  const observe = (worker: Worker): void => { threads.push(once(worker, "exit")); };
  process.on("worker", observe);
  t.after(() => {
    process.off("worker", observe);
    manager.disposeAll();
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  });
  process.env.ProgramFiles = path.join(workspace, "missing"); // 不用 PowerShell 7
  process.env.PSExecutionPolicyPreference = "Restricted";
  const settled = async (done: (kind: string) => boolean): Promise<ReturnType<typeof manager.previewStatus>> => {
    for (const deadline = Date.now() + 40_000; ; await delay(100)) {
      const status = manager.previewStatus("project");
      if (done(status.kind)) return status;
      assert.ok(Date.now() < deadline, `预览停在 ${JSON.stringify(status)}：${manager.list("project").map(({ terminalId }) => manager.read(terminalId).replay).join("")}`);
    }
  };
  await manager.startPreview("project", workspace, "npm run dev");
  const running = await settled((kind) => kind !== "starting");
  assert.ok(running.kind === "running", JSON.stringify(running));
  await fetch(new URL("/crash", running.url));
  const failed = await settled((kind) => kind !== "running");
  assert.ok(failed.kind === "failed" && failed.error.includes("server crashed"), JSON.stringify(failed));
  assert.equal(threads.length, 1);
  await Promise.race([threads[0], delay(10_000, undefined, { ref: false }).then(() => assert.fail("终端结束后，读取输出的线程没有释放"))]);
});
