import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { keychainService } from "../src/config/credentials.js";
import { BridgeFrameDecoder, BridgeFrameError, bridgeMaxFrameBytes, encodeBridgeFrame } from "../src/desktop/bridge/framing.js";
import { extractProjectModels } from "../src/desktop/bridge/BridgeService.js";
import { requireIsolatedEnvironment } from "../src/desktop/bridge/isolation.js";
import { BridgeOutbox } from "../src/desktop/bridge/outbox.js";
import { runtimeHostMaxFrameBytes } from "../src/runtime/host/protocol.js";

test("分帧：任意位置拆包、多帧合包与超过 64 KiB 的中文结果都能还原", () => {
  const messages = [{ id: 1, text: "你好🙂\n换行" }, { id: 2, text: "工具结果".repeat(30_000) }, { id: 3 }];
  const bytes = Buffer.concat(messages.map(encodeBridgeFrame));
  assert.ok(bytes.byteLength > 64 * 1024);
  for (const size of [1, 3, 7, 65_537, bytes.byteLength]) {
    if (size < 7 && bytes.byteLength / size > 400_000) continue;
    const decoder = new BridgeFrameDecoder();
    const received: unknown[] = [];
    for (let offset = 0; offset < bytes.byteLength; offset += size) received.push(...decoder.push(bytes.subarray(offset, offset + size)));
    assert.deepEqual(received, messages, `每次 ${String(size)} 字节`);
  }
});

test("分帧：超限、空帧与坏 JSON 立即报错，上限高于 Host 单帧", () => {
  assert.ok(bridgeMaxFrameBytes > runtimeHostMaxFrameBytes);
  const oversized = Buffer.alloc(4);
  oversized.writeUInt32BE(bridgeMaxFrameBytes + 1);
  assert.throws(() => new BridgeFrameDecoder().push(oversized), BridgeFrameError);
  assert.throws(() => new BridgeFrameDecoder().push(Buffer.alloc(4)), BridgeFrameError);
  assert.throws(() => new BridgeFrameDecoder().push(Buffer.from([0, 0, 0, 2, 0x7b, 0x7b])), BridgeFrameError);
  assert.throws(() => encodeBridgeFrame({ text: "x".repeat(bridgeMaxFrameBytes) }), BridgeFrameError);
});

test("界面没读完时，能停下来的来源等它读完再继续，关闭时也不会一直等", async () => {
  let accept = true;
  let drain = (): void => {};
  const outbox = new BridgeOutbox({ write: () => accept, onDrain: (listener) => { drain = listener; } });
  outbox.send({ id: 1 });
  assert.equal(outbox.drained(), undefined);
  accept = false;
  outbox.send({ id: 2 });
  let resumed = 0;
  const waiting = outbox.drained();
  assert.ok(waiting);
  void waiting.then(() => { resumed += 1; });
  await Promise.resolve();
  assert.equal(resumed, 0);
  accept = true;
  drain();
  await waiting;
  assert.equal(resumed, 1);
  assert.equal(outbox.drained(), undefined);
  accept = false;
  outbox.send({ id: 3 });
  const closing = outbox.drained();
  outbox.close();
  await closing;
  assert.equal(outbox.drained(), undefined);
});

test("慢消费者只收到合并后的最新状态，回执不排在状态后面", () => {
  const written: unknown[] = [];
  let accept = true;
  let drain = (): void => {};
  let flush: (() => void) | undefined;
  const outbox = new BridgeOutbox({
    write: (frame) => { written.push(...new BridgeFrameDecoder().push(frame)); return accept; },
    onDrain: (listener) => { drain = listener; }
  }, { schedule: (run) => { flush = run; return () => { flush = undefined; }; } });
  let text = "";
  const stream = (): void => { text += "字"; outbox.publish("timeline", () => ({ text })); };
  accept = false;
  stream();
  flush!();
  for (let index = 0; index < 10_000; index += 1) stream();
  assert.equal(outbox.pendingStates, 1);
  outbox.send({ type: "response", id: 9 });
  accept = true;
  drain();
  flush!();
  assert.deepEqual(written, [{ text: "字" }, { type: "response", id: 9 }, { text: "字".repeat(10_001) }]);
  outbox.close();
  stream();
  outbox.send({ late: true });
  assert.equal(written.length, 3);
  assert.equal(outbox.pendingStates, 0);
});

test("缺少隔离条件或混入正式版文件时拒绝启动", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "biny-mygo-isolation-"));
  try {
    const agentDir = path.join(root, "agent");
    mkdirSync(agentDir);
    const env = { BINY_AGENT_DIR: agentDir, BINY_KEYCHAIN_SERVICE: "com.biny.mygo-beta.test" };
    assert.deepEqual(requireIsolatedEnvironment(env, root), { agentDir, desktopRoot: path.join(root, "desktop"), keychainService: "com.biny.mygo-beta.test" });
    assert.throws(() => requireIsolatedEnvironment({ ...env, BINY_AGENT_DIR: undefined }, root), /BINY_AGENT_DIR/u);
    assert.throws(() => requireIsolatedEnvironment({ ...env, BINY_AGENT_DIR: "relative/agent" }, root), /绝对路径/u);
    for (const formal of [[".biny", "agent"], [".config", "biny"], ["Library", "Application Support", "Biny", "agent"]]) {
      assert.throws(() => requireIsolatedEnvironment({ ...env, BINY_AGENT_DIR: path.join(root, ...formal) }, root), /正式版/u);
    }
    mkdirSync(path.join(root, ".biny"));
    symlinkSync(path.join(root, ".biny"), path.join(root, "link"));
    assert.throws(() => requireIsolatedEnvironment({ ...env, BINY_AGENT_DIR: path.join(root, "link", "agent") }, root), /正式版/u);
    assert.doesNotThrow(() => requireIsolatedEnvironment({ ...env, BINY_AGENT_DIR: path.join(root, "Library", "Application Support", "Biny MyGo Beta", "agent") }, root));
    assert.throws(() => requireIsolatedEnvironment({ ...env, BINY_KEYCHAIN_SERVICE: undefined }, root), /BINY_KEYCHAIN_SERVICE/u);
    assert.throws(() => keychainService({ BINY_KEYCHAIN_SERVICE: "evil; rm -rf" }));
    assert.equal(keychainService({}), "com.biny.agent");
    for (const name of ["credentials.enc", "desktop-host.json"]) {
      writeFileSync(path.join(agentDir, name), "{}");
      assert.throws(() => requireIsolatedEnvironment(env, root), new RegExp(name.replace(".", "\\."), "u"));
      rmSync(path.join(agentDir, name));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("extractProjectModels 从工作区快照、包装结果与设置保存回执提取项目模型目录", () => {
  const models = [{ alias: "openai/gpt-5", contextWindow: 200_000, contextWindowIsFallback: false }];
  assert.deepEqual(extractProjectModels({ project: { id: "p1" }, models }), { projectId: "p1", models });
  assert.deepEqual(extractProjectModels({ workspace: { project: { id: "p2" }, models } }), { projectId: "p2", models });
  assert.deepEqual(extractProjectModels({ status: "committed", snapshot: { projectId: "p3", models: { configured: models } } }), { projectId: "p3", models });
  assert.equal(extractProjectModels(null), undefined);
  assert.equal(extractProjectModels({ project: { id: "p4" } }), undefined);
});
