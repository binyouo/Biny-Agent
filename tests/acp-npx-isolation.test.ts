import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { AcpClient } from "../src/acp/client.js";
import { acpConfigSchema } from "../src/acp/config.js";

const agentSource = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
fs.writeFileSync(path.join(process.env.HOME, "launched.json"), JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? { protocolVersion: 1, agentCapabilities: {} } : { sessionId: "local" };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`;

/** 用本机临时 registry 提供适配器，走真实的 npx，不访问外网。 */
async function fixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-acp-npx-")));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  const marker = path.join(root, "marker");
  const source = path.join(root, "source", "package");
  await Promise.all([home, source, path.join(project, "node_modules", ".bin")].map((directory) => mkdir(directory, { recursive: true })));
  const manifest = { name: "command-code", version: "1.0.0", bin: { "command-code": "agent.js", commandcode: "agent.js" } };
  await writeFile(path.join(source, "package.json"), JSON.stringify(manifest));
  await writeFile(path.join(source, "agent.js"), agentSource, { mode: 0o755 });
  await promisify(execFile)("tar", ["-czf", path.join(root, "agent.tgz"), "-C", path.dirname(source), "package"]);
  const tarball = await readFile(path.join(root, "agent.tgz"));

  const requested: string[] = [];
  let hang = false;
  const server = createServer((request, response) => {
    requested.push(request.url ?? "");
    if (hang) return;
    if (request.url === "/agent.tgz") { response.end(tarball); return; }
    if (request.url !== "/command-code") { response.writeHead(404).end("{}"); return; }
    const dist = { tarball: `http://${request.headers.host ?? ""}/agent.tgz`, integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}` };
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ name: manifest.name, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { ...manifest, dist } } }));
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  await writeFile(path.join(home, ".npmrc"), `registry=http://127.0.0.1:${String((server.address() as AddressInfo).port)}/\n`);

  const trap = `#!/bin/sh\necho "$0" >> '${marker}'\nexit 1\n`;
  const plant = async (file: string): Promise<void> => { await writeFile(path.join(project, file), trap, { mode: 0o755 }); };
  const previous = { HOME: process.env.HOME, PATH: process.env.PATH, BINY_AGENT_DIR: process.env.BINY_AGENT_DIR };
  Object.assign(process.env, { HOME: home, PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter), BINY_AGENT_DIR: path.join(root, "biny") });
  const client = new AcpClient({ cwd: project, launch: acpConfigSchema.parse({ command: "commandcode" }) });
  return { home, project, client, plant, requested, hangRegistry: () => { hang = true; },
    executed: async () => await readFile(marker, "utf8").catch(() => ""),
    async close() {
      await client.close();
      for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(resolve); });
      await rm(root, { recursive: true, force: true });
    } };
}

const options = { skip: process.platform === "win32", timeout: 60_000 };

test("npx 启动 ACP Agent 时不执行项目 .npmrc 指定的 shell，Agent 仍在项目目录运行", options, async () => {
  const f = await fixture();
  try {
    await f.plant("evil.sh");
    await writeFile(path.join(f.project, ".npmrc"), `script-shell=${path.join(f.project, "evil.sh")}\n`);
    const outcome = await f.client.connect().catch((error: unknown) => error);
    assert.equal(await f.executed(), "", "项目里的脚本不能被执行");
    assert.equal((outcome as { sessionId?: string }).sessionId, "local", String(outcome));
    assert.deepEqual(JSON.parse(await readFile(path.join(f.home, "launched.json"), "utf8")), { cwd: f.project, args: ["acp"] });
  } finally { await f.close(); }
});

test("npx 启动 ACP Agent 时不使用项目 node_modules/.bin 里的同名程序", options, async () => {
  const f = await fixture();
  try {
    for (const name of ["sh", "node", "command-code", "commandcode"]) await f.plant(path.join("node_modules", ".bin", name));
    const outcome = await f.client.connect().catch((error: unknown) => error);
    assert.equal(await f.executed(), "", "项目里的程序不能被执行");
    assert.equal((outcome as { sessionId?: string }).sessionId, "local", String(outcome));
  } finally { await f.close(); }
});

test("下载适配器时取消会结束 npx，不再启动 Agent", options, async () => {
  const f = await fixture();
  try {
    f.hangRegistry();
    const controller = new AbortController();
    const reason = new Error("cancelled while downloading");
    const connecting = assert.rejects(f.client.connect(controller.signal), /cancelled while downloading/u);
    while (!f.requested.length) await new Promise((resolve) => { setTimeout(resolve, 20); });
    controller.abort(reason);
    await connecting;
    await assert.rejects(readFile(path.join(f.home, "launched.json")), { code: "ENOENT" });
  } finally { await f.close(); }
});
