import assert from "node:assert/strict";
import { access, chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { RemoteDaemon } from "../src/remoteHosts/daemon.js";
import { RemoteHostInUseError, RemoteHostService } from "../src/remoteHosts/service.js";
import { cdScript, explainSshFailure, shellQuote, SshConnectionError, SshExecutor } from "../src/remoteHosts/ssh.js";
import { parseSshTarget, readSshConfigHosts } from "../src/remoteHosts/sshConfig.js";
import { RemoteHostConflictError, RemoteHostStore, type RemoteHostRecord } from "../src/remoteHosts/store.js";
import { createRemoteWorkspaceTools, resolveRemotePath } from "../src/remoteHosts/tools.js";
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

test("a command that outlives its timeout on a live shared connection is killed and the connection is reset", async t => {
  // 共享连接已建立（-O check 成功）：不加登录宽限，超时归为命令本身慢。
  const fake = await fakeSsh(t, "case \"$*\" in *\"-O check\"*) exit 0;; esac");
  const control = await mkdtemp(path.join(tmpdir(), "biny-cm-"));
  t.after(() => rm(control, { recursive: true, force: true }));
  const ssh = new SshExecutor({ controlDir: control, sshBinary: fake.binary, platform: "linux" });
  const started = Date.now();
  const failure = await ssh.run(host(), "sleep 5", { timeoutMs: 300 }).then(() => undefined, (error: unknown) => error);
  assert.ok(failure instanceof SshConnectionError);
  assert.equal(failure.mark, "SSH command timed out after 0s");
  assert.match(failure.message, /已连接 build box，但命令/u);
  assert.ok(Date.now() - started < 4_000, "the sign-in grace is not added once the shared connection is up");
  assert.ok((await readFile(fake.log, "utf8")).includes("-O exit"), "the shared connection is reset after a timeout");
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

async function call(entry: Tool, args: unknown): Promise<any> {
  const parsed = entry.schema ? entry.schema.parse(args) : args;
  const execution = await entry.resolveExecution(parsed as never);
  assert.ok(!("isError" in execution));
  return await execution.execute({ toolCallId: "c1", operationId: "op1" });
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
