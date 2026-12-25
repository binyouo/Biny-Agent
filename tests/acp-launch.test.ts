import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { resolveAcpLaunch } from "../src/acp/launch.js";

const windows = process.platform === "win32";
let root: string;
let bin: string;
before(async () => { root = await mkdtemp(path.join(os.tmpdir(), "biny-acp-launch-")); bin = path.join(root, "path"); await mkdir(bin); });
after(async () => { await rm(root, { recursive: true, force: true }); });

async function program(directory: string, name: string, content = "#!/bin/sh\n"): Promise<string> {
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, name);
  await writeFile(file, content);
  await chmod(file, 0o755);
  return file;
}
const resolve = (command: string, args: string[] = []) => resolveAcpLaunch({ command, args }, { HOME: path.join(root, "home"), PATH: bin });

test("填写了路径的命令原样启动", () => {
  const command = path.join(root, "custom-agent");
  const plan = resolve(command, ["serve"]);
  assert.deepEqual([plan.command, plan.args, plan.npx], [command, ["serve"], undefined]);
});

test("没有安装的预设改用 npx，不认识的命令不会联网下载", { skip: windows }, async () => {
  const npx = await program(bin, "npx");
  const plan = resolve("pi-acp");
  assert.deepEqual([plan.command, plan.args], ["pi-acp", []]);
  assert.equal(plan.npx?.command, npx);
  assert.ok(plan.npx.args.includes("--package=pi-acp@latest"));
  assert.match(plan.npx.env.npm_config_cache ?? "", /npm-cache$/u);
  const unknown = resolve("some-private-agent", ["--acp"]);
  assert.deepEqual([unknown.command, unknown.args, unknown.npx], ["some-private-agent", ["--acp"], undefined]);
});

test("已安装的程序优先，包括 PATH 之外的常见目录，并补上 ACP 参数", { skip: windows }, async () => {
  const installed = await program(path.join(root, "home", ".local", "bin"), "dsh");
  const plan = resolve("dsh");
  assert.deepEqual([plan.command, plan.args, plan.npx], [installed, ["--profile", "acp"], undefined]);
  assert.deepEqual(resolve("dsh", ["--profile", "custom"]).args, ["--profile", "custom"], "用户填写的参数不改写");
  assert.equal(resolve("cursor-agent").authMethodId, "cursor_login");
});

test("Antigravity 编辑器的同名脚本不会被当成命令行启动", { skip: windows }, async () => {
  await program(bin, "agy", "#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec /Applications/Antigravity.app/x cli.js\n");
  assert.throws(() => resolve("agy"), /Antigravity CLI/u);
  const official = await program(path.join(root, "home", ".local", "bin"), "agy", "native");
  const plan = resolve("agy");
  assert.deepEqual([plan.command, plan.args], [official, ["acp"]]);
});
