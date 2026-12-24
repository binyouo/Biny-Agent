import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { takeBridgeChannel } from "../src/desktop/bridge/channel.js";
import { formalDesktopRoot, requireIsolatedEnvironment } from "../src/desktop/bridge/isolation.js";
import { localIpcEndpoint } from "../src/utils/localIpc.js";

test("命名管道同时收发，变量读取后不再传给子进程", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "biny-ch-"));
  const endpoint = localIpcEndpoint(path.join(root, "b.sock"));
  const server = createServer().listen(endpoint);
  await once(server, "listening");
  const env: NodeJS.ProcessEnv = { BINY_BRIDGE_PIPE: endpoint, BINY_BRIDGE_FD: "3", KEEP: "1" };
  try {
    const open = takeBridgeChannel(env);
    assert.deepEqual(env, { KEEP: "1" });
    const accepted = once(server, "connection");
    const { input, output } = await open();
    const [peer] = await accepted as [Socket];
    output.write("去");
    assert.equal(String((await once(peer, "data"))[0]), "去");
    peer.write("回");
    assert.equal(String((await once(input, "data"))[0]), "回");
    // 界面进程退出时管道关闭，适配器据此收尾。
    const ended = once(input, "end");
    peer.end();
    input.resume();
    await ended;
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("管道连不上时报错，无效的描述符直接拒绝", async () => {
  await assert.rejects(takeBridgeChannel({ BINY_BRIDGE_PIPE: localIpcEndpoint(path.join(os.tmpdir(), "biny-missing.sock")) })());
  for (const value of ["0", "-1", "x"]) assert.throws(() => takeBridgeChannel({ BINY_BRIDGE_FD: value }), /BINY_BRIDGE_FD/u);
});

test("正式版数据目录按平台查找，隔离模式拒绝写进去", () => {
  const home = path.join(os.tmpdir(), "someone");
  assert.equal(formalDesktopRoot(home, "darwin", {}), path.join(home, "Library", "Application Support", "Biny"));
  assert.equal(formalDesktopRoot(home, "win32", {}), path.join(home, "AppData", "Roaming", "Biny"));
  assert.equal(formalDesktopRoot(home, "win32", { APPDATA: path.join(home, "漫游") }), path.join(home, "漫游", "Biny"));
  const formal = formalDesktopRoot(home, process.platform, {});
  const start = (directory: string) => requireIsolatedEnvironment({ BINY_AGENT_DIR: directory, BINY_KEYCHAIN_SERVICE: "com.biny.mygo-beta.test" }, home);
  assert.throws(() => start(path.join(formal, "agent")), /正式版数据目录/u);
  assert.equal(start(path.join(path.dirname(formal), "Biny MyGo Beta", "agent")).agentDir, path.join(path.dirname(formal), "Biny MyGo Beta", "agent"));
  assert.equal(start(`${formal}..agent`).agentDir, `${formal}..agent`);
});
