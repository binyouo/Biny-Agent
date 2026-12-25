import assert from "node:assert/strict";
import { access, chmod, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { RemoteDaemon } from "../src/remoteHosts/daemon.js";
import { RemoteHostInUseError, RemoteHostService } from "../src/remoteHosts/service.js";
import { cdScript, explainSshFailure, shellQuote, SshConnectionError, SshExecutor } from "../src/remoteHosts/ssh.js";
import { parseSshTarget, readSshConfigHosts } from "../src/remoteHosts/sshConfig.js";
import { RemoteHostConflictError, RemoteHostStore, type RemoteHostRecord } from "../src/remoteHosts/store.js";
import { createRemoteWorkspaceTools, resolveRemotePath } from "../src/remoteHosts/tools.js";
import { FileChangeUncertainError } from "../src/tools/file/fileChange.js";
import type { Tool } from "../src/tools/types.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { analyzePermissionRequest } from "../src/permission/policy.js";

/**
 * ssh 替身：跳过连接选项，把远端命令交给本机 sh 在隔离的 HOME 下执行；-O check 报告没有共享连接。
 * 记录每次调用的参数，供断言 BatchMode、ControlMaster 等选项。
 */
async function fakeSsh(t: TestContext, behaviour = ""): Promise<{ binary: string; home: string; log: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "biny-fake-ssh-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  await mkdir(home);
  const log = path.join(root, "calls.log");
  const binary = path.join(root, "ssh");
  await writeFile(binary, `#!/bin/sh
printf '%s\\n' "$*" >> ${shellQuote(log)}
${behaviour}
while [ $# -gt 0 ]; do
  case "$1" in
    -o|-p|-i) shift 2 ;;
    -O) [ "$2" = check ] && exit 1; exit 0 ;;
    -T|-tt) shift ;;
    *) break ;;
  esac
done
shift
HOME=${shellQuote(home)} exec sh -c "$1"
`);
  await chmod(binary, 0o755);
  return { binary, home, log };
}

function host(overrides: Partial<RemoteHostRecord> = {}): RemoteHostRecord {
  return { id: "11111111-1111-4111-8111-111111111111", name: "build box", sshTarget: "dev@build", source: "manual", createdAt: "2026-12-05T00:00:00.000Z", ...overrides };
}

test("~/.ssh/config hosts follow ssh's first-value rule, skip wildcard and Match blocks, and follow Include files", async () => {
  const files: Record<string, string> = {
    "/home/u/.ssh/config": [
      "# comment",
      "Host build build-alias",
      "  HostName 10.0.0.5",
      "  User dev",
      "  HostName ignored.example",
      "Host *.internal !secret",
      "  User nobody",
      "Include conf.d/extra ~/other/config missing *.conf",
      "Match host build",
      "  User wrong",
      "Host gpu",
      "  Port=2222",
      "  User = \"ops\""
    ].join("\n"),
    "/home/u/.ssh/conf.d/extra": "Host lab\n  HostName lab.example\n  Include config",
    "/home/u/other/config": "Host build\n  Port 2200\n"
  };
  const read = async (file: string) => { if (!(file in files)) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return files[file]!; };
  assert.deepEqual(await readSshConfigHosts("/home/u", read), [
    { alias: "build", hostname: "10.0.0.5", user: "dev", port: 2200 },
    { alias: "build-alias", hostname: "10.0.0.5", user: "dev" },
    { alias: "gpu", port: 2222, user: "ops" },
    { alias: "lab", hostname: "lab.example" }
  ]);
});

test.describe("hand-entered ssh targets keep the user part and split a valid port", () => {
  for (const [input, expected] of [
    ["ssh://dev@build:2222", { target: "dev@build", port: 2222 }],
    ["dev@[fe80::1]:22", { target: "dev@fe80::1", port: 22 }],
    ["build", { target: "build" }],
    ["build:99999", { target: "build:99999" }]
  ] as const) test(input, () => assert.deepEqual(parseSshTarget(input), expected));
});

test("ssh failures are explained by cause and unknown stderr is passed through", () => {
  assert.match(explainSshFailure("dev@build: Permission denied (publickey)."), /认证失败/u);
  assert.match(explainSshFailure("Host key verification failed."), /主机密钥已变化/u);
  assert.match(explainSshFailure("ssh: Could not resolve hostname build"), /主机名或网络/u);
  assert.match(explainSshFailure("ssh: connect to host build port 22: Connection refused"), /主机不可达/u);
  assert.equal(explainSshFailure("  something else  "), "something else");
});

test("remote paths stay inside the project and shell fragments quote arguments", () => {
  assert.deepEqual(resolveRemotePath("/srv/app", "src/../lib/a.ts"), { absolute: "/srv/app/lib/a.ts", relative: "lib/a.ts" });
  assert.deepEqual(resolveRemotePath("/srv/app", "."), { absolute: "/srv/app", relative: "." });
  assert.throws(() => resolveRemotePath("/srv/app", "../etc/passwd"), /outside the remote workspace/u);
  assert.throws(() => resolveRemotePath("/srv/app", "/etc/passwd"), /outside the remote workspace/u);
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.equal(cdScript("~"), "cd \"$HOME\"");
  assert.equal(cdScript("~/my dir"), "cd \"$HOME\"/'my dir'");
});

test("ssh runs in batch mode with a shared connection, and exit 255 becomes an explained connection error", async t => {
  const fake = await fakeSsh(t, "case \"$*\" in *fail-me*) echo 'ssh: connect to host build port 22: Connection refused' >&2; exit 255;; esac");
  const control = await mkdtemp(path.join(tmpdir(), "biny-cm-"));
  t.after(() => rm(control, { recursive: true, force: true }));
  const ssh = new SshExecutor({ controlDir: control, sshBinary: fake.binary, platform: "linux" });
  const result = await ssh.run(host({ port: 2222 }), "printf '%s' \"$1x\"; exit 3");
  assert.deepEqual({ stdout: result.stdout, exitCode: result.exitCode }, { stdout: "x", exitCode: 3 });
  const calls = (await readFile(fake.log, "utf8")).trim().split("\n");
  const run = calls.find(line => line.includes("sh -c"))!;
  for (const option of ["BatchMode=yes", "StrictHostKeyChecking=accept-new", "ControlMaster=auto", `ControlPath=${control}/%C`, "ControlPersist=600", "-p 2222", "dev@build"]) assert.ok(run.includes(option), option);
  assert.ok(calls.some(line => line.includes("-O check")), "the shared connection is checked before a command");
  const failure = await ssh.run(host(), "fail-me").then(() => undefined, (error: unknown) => error);
  assert.ok(failure instanceof SshConnectionError);
  assert.match(failure.message, /无法通过 SSH 连接 build box：.*主机不可达/u);
});

test("Stop and timeouts end the whole command on the host and leave the shared connection to other sessions", { timeout: 40_000 }, async t => {
  // 共享连接已建立（-O check 成功）：不加登录宽限，超时归为命令本身慢。
  const fake = await fakeSsh(t, "case \"$*\" in *\"-O check\"*) exit 0;; *hang-me*) exec sleep 20;; esac");
  const control = await mkdtemp(path.join(tmpdir(), "biny-cm-"));
  t.after(() => rm(control, { recursive: true, force: true }));
  const ssh = new SshExecutor({ controlDir: control, sshBinary: fake.binary, platform: "linux" });
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const ended = async (output: string): Promise<void> => {
    const pids = output.trim().split(/\s+/u).map(Number);
    assert.ok(pids.length >= 2 && pids.every(pid => pid > 1), output);
    for (const deadline = Date.now() + 6_000; pids.some(alive);) {
      assert.ok(Date.now() < deadline, "the command is still running on the host");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  // 命令带着一个不理会 TERM 的子进程。
  const stubborn = "(trap '' TERM; while :; do sleep 0.1; done) & echo $$ $!; wait";

  const started = Date.now();
  const failure = await ssh.run(host(), stubborn, { timeoutMs: 1_000 }).then(() => undefined, (error: unknown) => error);
  assert.ok(failure instanceof SshConnectionError);
  assert.equal(failure.mark, "SSH command timed out after 1s");
  assert.match(failure.message, /已在 build box 上停止/u);
  assert.ok(Date.now() - started < 5_500, "the sign-in grace is not added once the shared connection is up");
  await ended(failure.output!.stdout);

  const stop = new AbortController();
  let seen = "";
  await assert.rejects(ssh.run(host(), stubborn, { signal: stop.signal, onStdout: chunk => { seen += chunk.toString("utf8"); stop.abort(); } }), { name: "AbortError" });
  await ended(seen);

  // 输出超限时直接断开这条通道，命令同样不能留下。
  const flooded = await ssh.run(host(), "sleep 30 & echo $$ $!; printf '%2000s' ''; wait", { maxOutputBytes: 1_000 });
  assert.equal(flooded.truncated, true);
  await ended(flooded.stdout);

  // 正常结束的命令可以在后台留下进程。
  const left = Number((await ssh.run(host(), "sleep 30 >/dev/null 2>&1 & echo $!")).stdout);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(alive(left), true);
  process.kill(left);
  assert.ok(!(await readFile(fake.log, "utf8")).includes("-O exit"), "a responsive connection is kept");

  const stalled = await ssh.run(host(), "hang-me", { timeoutMs: 300 }).then(() => undefined, (error: unknown) => error);
  assert.ok(stalled instanceof SshConnectionError);
  assert.match(stalled.message, /已重置这条连接/u);
  assert.ok((await readFile(fake.log, "utf8")).includes("-O exit"), "a connection that does not answer is reset");
});

test("the host store refuses duplicate targets and the service refuses to delete a host still used by projects", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "biny-hosts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new RemoteHostStore(path.join(root, "remote-hosts.json"));
  const created = await store.create({ sshTarget: " dev@build ", source: "ssh_config" });
  assert.equal(created.name, "dev@build");
  await assert.rejects(store.create({ sshTarget: "dev@build" }), RemoteHostConflictError);
  await assert.rejects(store.create({ sshTarget: "-oProxyCommand=x" }), /不能以 - 开头/u);
  const reloaded = new RemoteHostStore(path.join(root, "remote-hosts.json"));
  assert.deepEqual((await reloaded.list()).map(item => item.sshTarget), ["dev@build"]);
  let projects = 2;
  const service = new RemoteHostService({ store: reloaded, ssh: new SshExecutor({ controlDir: root, sshBinary: "/nonexistent", platform: "win32" }), projectCount: () => projects });
  await assert.rejects(service.remove(created.id), (error: unknown) => error instanceof RemoteHostInUseError && error.projectCount === 2);
  projects = 0;
  assert.equal(await service.remove(created.id), true);
  assert.deepEqual(await reloaded.list(), []);
  // 桌面端和 CLI 各有一个实例，同时增删也不会丢掉对方的登记。
  const cli = new RemoteHostStore(path.join(root, "remote-hosts.json"));
  const kept = await store.create({ sshTarget: "first" });
  await Promise.all([cli.create({ sshTarget: "from-cli" }), store.create({ sshTarget: "second" })]);
  assert.equal(await cli.remove(kept.id), true);
  assert.deepEqual((await store.list()).map(item => item.sshTarget).sort(), ["from-cli", "second"]);
  await assert.rejects(store.create({ sshTarget: "from-cli" }), RemoteHostConflictError);
});

test("test and browse read the remote home and directory listing", async t => {
  const fake = await fakeSsh(t);
  await mkdir(path.join(fake.home, "proj", "src"), { recursive: true });
  await writeFile(path.join(fake.home, "proj", "README.md"), "hi");
  const root = await mkdtemp(path.join(tmpdir(), "biny-hosts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new RemoteHostStore(path.join(root, "remote-hosts.json"));
  const record = await store.create({ sshTarget: "dev@build" });
  const service = new RemoteHostService({ store, ssh: new SshExecutor({ controlDir: root, sshBinary: fake.binary, platform: "win32" }), projectCount: () => 0 });
  const tested = await service.test(record.id);
  assert.equal(tested.home, fake.home);
  assert.equal(service.status(record.id).state, "connected");
  const listing = await service.browse(record.id, "~/proj");
  assert.equal(listing.path, path.join(fake.home, "proj"));
  assert.deepEqual(listing.entries, [{ name: "README.md", isDirectory: false }, { name: "src", isDirectory: true }]);
  await assert.rejects(service.browse(record.id, "~/missing"), /没有这个目录/u);
});

function tool(tools: Tool[], name: string): Tool {
  return tools.find(item => item.name === name)!;
}

async function call(entry: Tool, args: unknown, signal?: AbortSignal): Promise<any> {
  const parsed = entry.schema ? entry.schema.parse(args) : args;
  const execution = await entry.resolveExecution(parsed as never);
  assert.ok(!("isError" in execution));
  return await execution.execute({ toolCallId: "c1", operationId: "op1", signal });
}

test("remote workspace tools read, write, edit, list, search and run commands inside the remote project", { timeout: 60_000 }, async t => {
  const fake = await fakeSsh(t);
  const project = path.join(fake.home, "app");
  await mkdir(path.join(project, "src"), { recursive: true });
  await writeFile(path.join(project, "src", "main.ts"), "export const answer = 41;\n");
  const local = await mkdtemp(path.join(tmpdir(), "biny-remote-ws-"));
  t.after(() => rm(local, { recursive: true, force: true }));
  const ssh = new SshExecutor({ controlDir: local, sshBinary: fake.binary, platform: "win32" });
  const daemon = new RemoteDaemon(host(), ssh);
  t.after(() => daemon.dispose());
  const tools = createRemoteWorkspaceTools({ workspaceRoot: local, ignore: [] }, { host: host(), root: project }, { ssh, daemon: async () => daemon });

  assert.deepEqual(await call(tool(tools, "Read"), { path: "src/main.ts" }), { path: "src/main.ts", content: "export const answer = 41;", startLine: 1, endLine: 1, hasMore: false, nextStartLine: undefined });
  const edited = await call(tool(tools, "Edit"), { path: "src/main.ts", old_string: "41", new_string: "42" });
  assert.equal(edited.change.operation, "update");
  assert.equal(edited.change.server, "build box");
  assert.equal(await readFile(path.join(project, "src", "main.ts"), "utf8"), "export const answer = 42;\n");
  const written = await call(tool(tools, "Write"), { path: "docs/notes.md", content: "remote note\n" });
  assert.equal(written.change.operation, "create");
  assert.equal(await readFile(path.join(project, "docs", "notes.md"), "utf8"), "remote note\n");
  assert.deepEqual((await call(tool(tools, "Glob"), { pattern: "**/*.md" })).files, ["docs/notes.md"]);
  const found = await call(tool(tools, "Grep"), { query: "answer = 42" });
  assert.deepEqual(found.matches.map((match: { path: string; line: number }) => [match.path, match.line]), [["src/main.ts", 1]]);
  const ran = await call(tool(tools, "Bash"), { command: "pwd; ls src", cwd: "." });
  assert.equal(ran.status, "completed");
  assert.equal(ran.stdout, `${project}\nmain.ts\n`);
  await assert.rejects(call(tool(tools, "Read"), { path: "../secret" }), /outside the remote workspace/u);

  // 读取后文件被别人改过：编辑按读到的快照写入，发现冲突即失败，不覆盖新内容。
  const stale = await tool(tools, "Edit").resolveExecution({ operation: "update", path: "src/main.ts", old_string: "42", new_string: "43", replace_all: false } as never);
  assert.ok(!("isError" in stale));
  const original = daemon.call.bind(daemon);
  daemon.call = (async (method: string, params?: Record<string, unknown>, timeout?: number) => {
    if (method === "writeFile") await writeFile(path.join(project, "src", "main.ts"), "changed elsewhere\n");
    return await original(method, params, timeout);
  }) as typeof daemon.call;
  await assert.rejects(stale.execute({ toolCallId: "c2", operationId: "op2" }), /changed after it was read/u);
  assert.equal(await readFile(path.join(project, "src", "main.ts"), "utf8"), "changed elsewhere\n");
});

test("remote workspace tools refuse symlinks that leave the project and keep cwd out of the shell", { timeout: 60_000 }, async t => {
  const fake = await fakeSsh(t);
  const project = path.join(fake.home, "app");
  const outside = path.join(fake.home, "outside");
  await mkdir(project, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, "secret.txt"), "private\n");
  await symlink(path.join(outside, "secret.txt"), path.join(project, "leak.txt"));
  await symlink(outside, path.join(project, "linked"));
  const local = await mkdtemp(path.join(tmpdir(), "biny-remote-ws-"));
  t.after(() => rm(local, { recursive: true, force: true }));
  const ssh = new SshExecutor({ controlDir: local, sshBinary: fake.binary, platform: "win32" });
  const daemon = new RemoteDaemon(host(), ssh);
  t.after(() => daemon.dispose());
  const tools = createRemoteWorkspaceTools({ workspaceRoot: local, ignore: [] }, { host: host(), root: project }, { ssh, daemon: async () => daemon });

  await assert.rejects(call(tool(tools, "Read"), { path: "leak.txt" }), /outside the workspace/u);
  await assert.rejects(call(tool(tools, "Write"), { path: "linked/planted.txt", content: "x\n" }), /outside the workspace/u);
  await assert.rejects(access(path.join(outside, "planted.txt")));
  await assert.rejects(call(tool(tools, "Grep"), { query: "private", path: "linked" }), /outside the workspace/u);

  const marker = path.join(fake.home, "pwned");
  const ran = await call(tool(tools, "Bash"), { command: "true", cwd: `missing$(touch ${marker})` });
  assert.equal(ran.status, "failed");
  await assert.rejects(access(marker), "the cwd text is never evaluated by the remote shell");
});

test("project deny paths also stop remote writes and moves", () => {
  const permissions = new PermissionManager({ mode: "full-access", denyPaths: [".env"] });
  const request = (fileChange: { operation: "write" | "move"; path: string; destinationPath?: string }) =>
    analyzePermissionRequest({ toolName: "Edit", args: {}, sessionId: "s", projectRoot: "/tmp/project", fileChange: { ...fileChange, server: "build box" } });
  assert.equal(permissions.evaluate(request({ operation: "write", path: ".env" })).decision, "deny");
  assert.equal(permissions.evaluate(request({ operation: "move", path: "notes.md", destinationPath: ".env" })).decision, "deny");
  assert.notEqual(permissions.evaluate(request({ operation: "write", path: "src/main.ts" })).decision, "deny");
});

async function remoteFiles(t: TestContext, behaviour = "") {
  const fake = await fakeSsh(t, behaviour);
  const project = path.join(fake.home, "app");
  await mkdir(project);
  const ssh = new SshExecutor({ controlDir: fake.home, sshBinary: fake.binary, platform: "win32" });
  const daemon = new RemoteDaemon(host(), ssh);
  t.after(() => daemon.dispose());
  const tools = createRemoteWorkspaceTools({ workspaceRoot: fake.home, ignore: [] }, { host: host(), root: project }, { ssh, daemon: async () => daemon });
  return { project, ssh, daemon, run: (name: string, args: unknown, signal?: AbortSignal) => call(tool(tools, name), args, signal) };
}

test("远端 Read 的 CRLF 分页和本地一致，局部编辑保留 UTF-8 BOM", async t => {
  const { project, run } = await remoteFiles(t);
  const file = path.join(project, "note");
  await writeFile(file, "\uFEFFfirst\r\nsecond\r\nthird\r");
  const result = await run("Read", { path: "note", lineCount: 2 });
  assert.equal(result.content, "\uFEFFfirst\nsecond");
  assert.equal((await run("Read", { path: "note", startLine: result.nextStartLine })).content, "third\r");
  await run("Edit", { path: "note", old_string: "second", new_string: "next" });
  assert.equal(await readFile(file, "utf8"), "\uFEFFfirst\r\nnext\r\nthird\r");
});

test("远端 Read 按输出页检查字节数，短页不受后续长行影响", async t => {
  const { project, run } = await remoteFiles(t);
  await writeFile(path.join(project, "large"), "short\n" + "中".repeat(350_000));
  assert.equal((await run("Read", { path: "large", lineCount: 1 })).content, "short");
  await assert.rejects(run("Read", { path: "large" }), /output limit/u);
});

test("远端文件名可以以两个点开头，父目录仍然越界", () => {
  assert.deepEqual(resolveRemotePath("/app", "..notes"), { absolute: "/app/..notes", relative: "..notes" });
  assert.throws(() => resolveRemotePath("/app", "../notes"), /outside/u);
  assert.throws(() => resolveRemotePath("/app", ".."), /outside/u);
});

test("远端移动只接受普通文件，不会把整个目录改名", async t => {
  const { project, run } = await remoteFiles(t);
  await mkdir(path.join(project, "dir"));
  await writeFile(path.join(project, "dir/keep"), "keep");
  await assert.rejects(run("Edit", { operation: "move", path: "dir", to: "moved" }), /regular file/u);
  assert.equal(await readFile(path.join(project, "dir/keep"), "utf8"), "keep");
});

test("远端移动不覆盖检查后出现的文件或断开的符号链接", async t => {
  const { project, daemon, run } = await remoteFiles(t);
  const source = path.join(project, "source");
  const dest = path.join(project, "dest");
  await writeFile(source, "keep");
  const move = () => run("Edit", { operation: "move", path: "source", to: "dest" });
  const original = daemon.call.bind(daemon);
  daemon.call = (async (method: string, params?: Record<string, unknown>) => {
    if (method === "rename") await writeFile(dest, "other");
    return await original(method, params);
  }) as typeof daemon.call;
  await assert.rejects(move(), /exists/u);
  assert.equal(await readFile(dest, "utf8"), "other");
  daemon.call = original;
  await rm(dest);
  await symlink("missing", dest);
  await assert.rejects(move(), /exists/u);
  assert.equal(await readlink(dest), "missing");
  await rm(dest);
  assert.equal((await move()).change.operation, "move");
  assert.equal(await readFile(dest, "utf8"), "keep");
  assert.deepEqual(await readdir(project), ["dest"]);
});

for (const method of ["rm", "writeFile", "rename"]) {
  test("远端 " + method + " 拒绝操作同大小、同修改时间的替换文件", async t => {
    const { project, daemon, run } = await remoteFiles(t);
    const source = path.join(project, "source");
    const other = path.join(project, "other");
    const date = new Date("2026-01-01T00:00:00Z");
    await writeFile(source, "old");
    await writeFile(other, "new");
    await utimes(source, date, date);
    await utimes(other, date, date);
    const original = daemon.call.bind(daemon);
    daemon.call = (async (name: string, params?: Record<string, unknown>) => {
      if (name === method) await rename(other, source);
      return await original(name, params);
    }) as typeof daemon.call;
    const args = method === "rm" ? { operation: "delete" } : method === "rename" ? { operation: "move", to: "dest" } : { old_string: "old", new_string: "overwritten" };
    await assert.rejects(run("Edit", { path: "source", ...args }), /changed after it was read/u);
    assert.equal(await readFile(source, "utf8"), "new");
    assert.deepEqual(await readdir(project), ["source"]);
  });
}

test("远端写入拒绝替换符号链接，保留链接和目标", async t => {
  const { project, run } = await remoteFiles(t);
  const link = path.join(project, "link");
  await symlink("target", link);
  await assert.rejects(run("Write", { path: "link", content: "new" }), /exists|created/u);
  await writeFile(path.join(project, "target"), "old");
  await assert.rejects(run("Write", { path: "link", content: "new" }), /regular file/u);
  assert.equal(await readlink(link), "target");
  assert.equal(await readFile(path.join(project, "target"), "utf8"), "old");
});

test("远端临时文件支持长文件名，覆盖后保留原文件的普通权限位", async t => {
  const { project, run } = await remoteFiles(t);
  const name = "a".repeat(250);
  const file = path.join(project, name);
  await run("Write", { path: name, content: "old" });
  await chmod(file, 0o776);
  await run("Write", { path: name, content: "new" });
  assert.equal((await stat(file)).mode & 0o777, 0o776);
  assert.deepEqual(await readdir(project), [name]);
});

test("远端覆盖超限文件时说明大小限制，保留原文件", async t => {
  const { project, run } = await remoteFiles(t);
  const file = path.join(project, "large");
  const size = 8 * 1024 * 1024 + 1;
  await writeFile(file, Buffer.alloc(size));
  await assert.rejects(run("Write", { path: "large", content: "" }), /larger than/u);
  assert.equal((await stat(file)).size, size);
});

test("远端助手收到写入请求后断联，工具返回结果未知", async t => {
  const { run } = await remoteFiles(t, `
case "$*" in
  *--stdio*)
    echo '{"event":"ready"}'
    read -r hello && echo '{"id":1,"result":{"home":"/","platform":"linux"}}'
    read -r lookup && echo '{"id":2,"error":{"code":"ENOENT"}}'
    read -r write
    exit 1 ;;
esac`);
  await assert.rejects(run("Write", { path: "file", content: "new" }), FileChangeUncertainError);
});

test("移除主机后，不继续向它上传或启动文件助手", async t => {
  const { daemon, ssh } = await remoteFiles(t);
  const original = ssh.run.bind(ssh);
  const calls = t.mock.method(ssh, "run", async (...args: Parameters<typeof original>) => {
    daemon.dispose();
    return await original(...args);
  });
  await assert.rejects(daemon.call("hello"), /已移除/u);
  assert.equal(calls.mock.callCount(), 1);
});

test("在读取快照时取消远端删除或移动，文件保持原位", async t => {
  const { project, daemon, run } = await remoteFiles(t);
  const file = path.join(project, "source");
  await writeFile(file, "keep");
  const original = daemon.call.bind(daemon);
  for (const args of [{ operation: "delete" }, { operation: "move", to: "dest" }]) {
    const controller = new AbortController();
    daemon.call = (async (method: string, params?: Record<string, unknown>) => {
      const result = await original(method, params);
      if (method === "readFile" || method === "lstat") controller.abort();
      return result;
    }) as typeof daemon.call;
    await assert.rejects(run("Edit", { path: "source", ...args }, controller.signal), { name: "AbortError" });
    assert.equal(await readFile(file, "utf8"), "keep");
  }
});

test("远端并发创建和同快照覆盖只能有一次成功，不遗留临时文件", async t => {
  const { project, daemon } = await remoteFiles(t);
  const file = path.join(project, "file");
  for (const create of [true, false]) {
    const expected = create ? null : (await daemon.call<{ version: string }>("readFile", { path: file })).version;
    const contents = ["a", "b"].map(value => value.repeat(create ? 1 : 2));
    const results = await Promise.allSettled(contents.map(content => daemon.call("writeFile", {
      path: file, b64: Buffer.from(content).toString("base64"), expected
    })));
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(await readFile(file, "utf8"), contents[results.findIndex(result => result.status === "fulfilled")]);
    assert.deepEqual(await readdir(project), ["file"]);
  }
});

test("远端 Glob 在子目录中仍按项目相对路径过滤，按完整路径翻页", async t => {
  const { project, run } = await remoteFiles(t);
  await mkdir(path.join(project, "src/a"), { recursive: true });
  for (const name of ["a/x.ts", "a.ts", "b.ts", "z.md"]) await writeFile(path.join(project, "src", name), "");
  const args = { path: "src", pattern: "src/**/*.ts", limit: 2 };
  const page = await run("Glob", args);
  assert.deepEqual(page.files, ["src/a.ts", "src/a/x.ts"]);
  assert.equal(page.hasMore, true);
  const last = await run("Glob", { ...args, cursor: page.nextCursor });
  assert.deepEqual(last.files, ["src/b.ts"]);
  assert.equal(last.hasMore, false);
});

test("远端 Glob 在文件助手内应用游标和文件数量限制，目录不占名额", async t => {
  const { project, daemon } = await remoteFiles(t);
  await mkdir(path.join(project, "a"));
  for (const name of ["a/z", "a.txt", "b", "c"]) await writeFile(path.join(project, name), "");
  const result = await daemon.call<{ items: Array<{ path: string }> }>("glob", { cwd: project, cursor: "a.txt", limit: 2 });
  assert.deepEqual(result.items.map(item => item.path), ["a/z", "b"]);
});

test("远端 Grep 不把截断和异常退出伪装成可以继续翻页的结果", async t => {
  const { run, ssh, daemon, project } = await remoteFiles(t);
  await daemon.call("lstat", { path: project });
  t.mock.method(ssh, "run", async () => ({ exitCode: -1, stdout: "a:1:partial", stderr: "", truncated: true }));
  await assert.rejects(run("Grep", { query: "partial", offset: 1 }), /narrow/u);
});

test("远端 Grep 能处理含冒号的路径、中文列号和长行", async t => {
  const { project, run } = await remoteFiles(t);
  const line = "🙂中文" + "a".repeat(501) + " needle";
  await writeFile(path.join(project, "a:2:b"), line + "\r\n");
  const { matches } = await run("Grep", { query: "needle" });
  assert.deepEqual(matches.map(({ path, line, column, text }: { path: string; line: number; column: number; text: string }) =>
    [path, line, column, text]), [["a:2:b", 1, line.indexOf("needle") + 1, line]]);
});

test("远端 Grep 不将异常结束当成空结果", async t => {
  const { run, ssh, daemon, project } = await remoteFiles(t);
  await daemon.call("lstat", { path: project });
  t.mock.method(ssh, "run", async () => ({ exitCode: -1, stdout: "", stderr: "" }));
  await assert.rejects(run("Grep", { query: "text" }), /Search failed/u);
});

test("远端命令输出按 UTF-8 字节保留尾部，跨块字符不损坏", async t => {
  const { project, ssh } = await remoteFiles(t);
  const stdout = "中".repeat(25_000) + "🙂";
  t.mock.method(ssh, "run", async (_host: unknown, _script: string, options: import("../src/remoteHosts/ssh.js").SshRunOptions) => {
    const bytes = Buffer.from(stdout);
    options.onStdout?.(bytes.subarray(0, 2));
    options.onStdout?.(bytes.subarray(2));
    return { stdout, stderr: "", exitCode: 0 };
  });
  const tools = createRemoteWorkspaceTools({ workspaceRoot: project, ignore: [] }, { host: host(), root: project }, { ssh, daemon: async () => assert.fail() });
  const execution = await tool(tools, "Bash").resolveExecution({ command: "echo" } as never);
  assert.ok(!("isError" in execution));
  const chunks: string[] = [];
  const result = await execution.execute({ toolCallId: "c", operationId: "op",
    onUpdate: update => { if (update.kind === "stdout" && update.text) chunks.push(update.text); }
  }) as import("../src/tools/shell/runCommand.js").RunCommandResult;
  assert.equal(chunks.join("") === stdout, true);
  assert.equal(result.stdoutTruncated, true);
  assert.equal(result.stdoutRetainedBytes, 65536);
  assert.equal(result.stdout === "中".repeat(21844) + "🙂", true);
});

test("远端工作目录不存在时，诊断中的目录名保持原文", async t => {
  const { run } = await remoteFiles(t);
  const failed = await run("Bash", { command: "pwd", cwd: 'folder "$HOME"' });
  assert.equal(failed.exitCode, 96);
  assert.ok(failed.stderr.includes('Directory not found: folder "$HOME"'));
});

test("远端 Grep 使用 grep 时不把文本开头的数字解析成列号", async t => {
  const { run, ssh, daemon, project } = await remoteFiles(t);
  await daemon.call("lstat", { path: project });
  t.mock.method(ssh, "run", async () => ({ exitCode: 0, stdout: "grep\n./dir:a\u00002:22:中文needle\n", stderr: "" }));
  const { matches } = await run("Grep", { query: "needle" });
  assert.equal(matches[0]?.path, "dir:a");
  assert.equal(matches[0]?.text, "22:中文needle");
  assert.equal(matches[0]?.column, 6);
});

test("远端 Grep 保留文件名内的换行", async t => {
  const { project, run } = await remoteFiles(t);
  const file = "line\nbreak.txt";
  await writeFile(path.join(project, file), "needle\n");
  const result = await run("Grep", { query: "needle" });
  assert.equal(result.matches[0]?.path, file);
});

test("远端 Glob 保留可读文件并报告无法进入的子目录", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async t => {
  const { project, run } = await remoteFiles(t);
  const blocked = path.join(project, "src/blocked");
  await mkdir(blocked, { recursive: true });
  await writeFile(path.join(project, "src/readable.txt"), "ok");
  await chmod(blocked, 0o000);
  try {
    const listed = await run("Glob", { path: "src" });
    assert.deepEqual(listed.files, ["src/readable.txt"]);
    assert.deepEqual(listed.unreadableDirectories, ["src/blocked"]);
  } finally { await chmod(blocked, 0o700); }
});

test("远端 Write 拒绝不完整的 Unicode，允许完整的补充平面字符", async t => {
  const { project, run } = await remoteFiles(t);
  await run("Write", { path: "note", content: "🌱" });
  await assert.rejects(run("Write", { path: "note", content: "\uDC00" }), /valid Unicode/u);
  assert.equal(await readFile(path.join(project, "note"), "utf8"), "🌱");
});
