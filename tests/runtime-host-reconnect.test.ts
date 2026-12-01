import { createHostTestStores } from "./helpers/hostStores.js";
import { removeTestRoot as rm } from "./helpers/memoryOwnerCleanup.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { mkdtemp, } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  authenticateRuntimeHostHello,
  issueRuntimeHostAccessCredential
} from "../src/runtime/host/credentials.js";
import {
  acquireHostLock,
  ensureRuntimeHostDirectory,
  isProcessAlive,
  waitForHostRegistration
} from "../src/runtime/host/lifecycle.js";
import {
  encodeHostFrame,
  negotiateRuntimeHostCapabilities,
  runtimeHostCapabilities,
  runtimeHostProtocolVersion as protocolVersion,
  type HostHelloFrame,
  type HostResponseFrame
} from "../src/runtime/host/protocol.js";
import {
  createRuntimeHostSpawnCircuit,
  RuntimeHostSpawnCircuitOpenError,
  runtimeHostReconnectDelayMs,
  runtimeHostReconnectMaxMs,
  runtimeHostReconnectMinMs,
  runtimeHostReconnectStableMs,
  runtimeHostSpawnCircuitFor,
  runtimeHostSpawnCircuitThreshold
} from "../src/runtime/host/reconnect.js";
import { RuntimeHostServer } from "../src/runtime/host/server.js";
import type { CommandRuntime } from "../src/runtime/CommandRuntime.js";
import type { InteractiveRuntimeHandle } from "../src/runtime/InteractiveAgentRuntime.js";
import type { InteractiveRuntimeSnapshot } from "../src/runtime/agentEvents.js";
import type { HostRegistration } from "../src/runtime/host/types.js";

const backoff = { minMs: runtimeHostReconnectMinMs, maxMs: runtimeHostReconnectMaxMs, stableConnectionMs: runtimeHostReconnectStableMs };

{
  const fixed = { ...backoff, random: () => 0.5 };
  assert.equal(runtimeHostReconnectDelayMs(1, fixed), 250, "第 1 次重连落在基准 250ms");
  assert.equal(runtimeHostReconnectDelayMs(2, fixed), 500, "×2 → 500ms");
  assert.equal(runtimeHostReconnectDelayMs(3, fixed), 1000, "×2 → 1000ms");
  assert.equal(runtimeHostReconnectDelayMs(4, fixed), 2000, "×2 → 2000ms");
  assert.equal(runtimeHostReconnectDelayMs(30, fixed), runtimeHostReconnectMaxMs, "退避被封顶在 30s");
  assert.equal(runtimeHostReconnectDelayMs(31, fixed), runtimeHostReconnectMaxMs, "封顶后保持 30s，不再翻倍");
}

{
  const low = runtimeHostReconnectDelayMs(3, { ...backoff, random: () => 0 });
  const high = runtimeHostReconnectDelayMs(3, { ...backoff, random: () => 0.999 });
  assert.equal(low, 800, "抖动下界 = base * 0.8");
  assert.equal(high, 1200, "抖动上界 = base * 1.2");
  for (let attempt = 1; attempt <= 40; attempt += 1) {
    const delay = runtimeHostReconnectDelayMs(attempt, backoff);
    assert.ok(delay >= 1 && delay <= runtimeHostReconnectMaxMs, `第 ${String(attempt)} 次延迟 ${String(delay)} 必须落在 [1, 30000]`);
  }
}

{
  const circuit = createRuntimeHostSpawnCircuit("/tmp/biny-test.sock");
  assert.equal(circuit.consecutiveFailures, 0);
  assert.equal(circuit.failureError(), undefined, "未达阈值不熔断");
  assert.equal(circuit.recordFailure(), 1);
  assert.equal(circuit.recordFailure(), 2);
  assert.equal(circuit.failureError(), undefined, "2 次仍未达阈值");
  assert.equal(circuit.recordFailure(), 3);
  const error = circuit.failureError();
  assert.ok(error instanceof RuntimeHostSpawnCircuitOpenError, "连续 3 次即死触发熔断");
  assert.match(error.message, /3 times in a row/u);
  assert.match(error.message, /Inspect the startup details/u, "熔断错误必须给 actionable 指引");
  circuit.recordSuccess();
  assert.equal(circuit.consecutiveFailures, 0);
  assert.equal(circuit.failureError(), undefined, "成功握手后熔断复位");
}

{
  const a1 = runtimeHostSpawnCircuitFor("/tmp/biny-shared-a.sock");
  const a2 = runtimeHostSpawnCircuitFor("/tmp/biny-shared-a.sock");
  const b = runtimeHostSpawnCircuitFor("/tmp/biny-shared-b.sock");
  assert.equal(a1, a2, "同一 endpoint 必须共享同一熔断实例");
  a1.recordFailure();
  a1.recordFailure();
  assert.equal(a2.consecutiveFailures, 2, "另一条调用通路可见同一计数");
  assert.equal(b.consecutiveFailures, 0, "不同 workspace 互不影响");
}

{
  const persistenceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-spawn-circuit-test-"));
  const previousAgentDir = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(persistenceRoot, "agent");
  try {
    let lastError: unknown;
    for (let attempt = 0; attempt < runtimeHostSpawnCircuitThreshold; attempt += 1) {
      const child = spawn(process.execPath, ["-e", "process.exit(1)"], { stdio: "ignore" });
      try {
        await waitForHostRegistration(persistenceRoot, child);
      } catch (error) {
        lastError = error;
      }
    }
    assert.ok(lastError instanceof RuntimeHostSpawnCircuitOpenError, "第 3 次即死必须抛出熔断终结错误而非普通 attach 错误");
    assert.match((lastError as Error).message, /3 times in a row/u);
  } finally {
    if (previousAgentDir === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previousAgentDir;
    await rm(persistenceRoot, { recursive: true, force: true });
  }
}

{
  const persistenceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-spawn-timeout-test-"));
  const previousAgentDir = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(persistenceRoot, "agent");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    await assert.rejects(
      waitForHostRegistration(persistenceRoot, child, 40),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /did not become ready within 40ms/u);
        assert.equal("code" in error ? error.code : undefined, "runtime_host_startup_timeout");
        return true;
      }
    );
    assert.equal(isProcessAlive(child.pid ?? 0), false, "启动超时后候选进程必须被终止");
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    if (previousAgentDir === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previousAgentDir;
    await rm(persistenceRoot, { recursive: true, force: true });
  }
}

assert.equal(protocolVersion, 17, "连接保活操作要求支持当前协议，不能对旧 owner 发送未知操作");

{
  assert.deepEqual(
    negotiateRuntimeHostCapabilities(["runtime.authority", "memory", "runtime.future-op"], runtimeHostCapabilities),
    ["runtime.authority", "memory"],
    "生效集 = client 声明 ∩ host 支持；未知 capability 被丢弃而非报错"
  );
  assert.deepEqual(negotiateRuntimeHostCapabilities([], runtimeHostCapabilities), [], "空声明 → 空生效集");
  assert.deepEqual(
    negotiateRuntimeHostCapabilities(["memory", "memory", "runtime.authority"], runtimeHostCapabilities),
    ["memory", "runtime.authority"],
    "重复声明被去重"
  );
}

function helloFor(version: number): HostHelloFrame {
  return {
    kind: "hello",
    requestId: "hello-1",
    protocolVersion: version,
    rootHash: "root-hash",
    token: "host-token",
    configRoot: "/config",
    agentRoot: "/agent",
    clientId: "client-1",
    surface: "cli",
    capabilities: ["runtime.authority"]
  };
}

function registrationFor(version: number): HostRegistration {
  return {
    protocolVersion: version,
    endpoint: "/tmp/biny-matrix.sock",
    registrationPath: "/tmp/biny-matrix.sock.json",
    lockPath: "/tmp/biny-matrix.sock.lock",
    rootHash: "root-hash",
    persistenceRoot: "/tmp",
    configRoot: "/config",
    agentRoot: "/agent",
    hostEpoch: "epoch-1",
    token: "host-token",
    pid: process.pid,
    createdAt: new Date().toISOString()
  };
}

assert.equal(authenticateRuntimeHostHello(helloFor(5), registrationFor(5), 5), true, "v5↔v5 必须握手成功");
assert.equal(authenticateRuntimeHostHello(helloFor(3), registrationFor(5), 5), false, "版本不匹配必须被拒绝");
assert.equal(authenticateRuntimeHostHello(helloFor(3), registrationFor(3), 3), true, "v3↔v3 必须握手成功");
assert.equal(authenticateRuntimeHostHello(helloFor(5), registrationFor(3), 3), false, "v5 client 连 v3 host 必须被拒绝");

{
  const persistenceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-handshake-reject-test-"));
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-handshake-reject-ws-"));
  const previousAgentDir = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(persistenceRoot, "agent");
  const token = issueRuntimeHostAccessCredential().secret;
  const { runtimeHostPaths } = await import("../src/runtime/host/lifecycle.js");
  const paths = runtimeHostPaths(persistenceRoot);
  const registration: HostRegistration = {
    protocolVersion,
    endpoint: paths.endpoint,
    registrationPath: paths.registrationPath,
    lockPath: paths.lockPath,
    rootHash: paths.rootHash,
    persistenceRoot,
    configRoot: "/config",
    agentRoot: "/agent",
    hostEpoch: "epoch-handshake",
    token,
    pid: process.pid,
    createdAt: new Date().toISOString()
  };
  const stubSnapshot = {
    revision: 0,
    info: { sessionId: "s", sessionFile: "/tmp/s.jsonl", workspaceRoot, provider: "t", modelAlias: "m", modelLabel: "M", reasoningLabel: "Off", thinking: "off", skills: [] },
    permissionMode: "ask",
    state: { kind: "idle" }
  } as unknown as InteractiveRuntimeSnapshot;
  const stubRuntime = {
    getSnapshot: () => stubSnapshot,
    subscribe: () => () => undefined,
    releaseSessionClaim: async () => undefined,
    close: async () => undefined
  } as unknown as InteractiveRuntimeHandle;
  await ensureRuntimeHostDirectory(path.dirname(paths.endpoint));
  const lock = await acquireHostLock(paths, persistenceRoot);
  const server = new RuntimeHostServer(stubRuntime, await createHostTestStores() as unknown as CommandRuntime, registration, lock, async () => { throw new Error("Unexpected session runtime creation in this fixture."); });
  let rejection: { error?: string; errorCode?: string } | undefined;
  try {
    await server.listen();
    const hello: HostHelloFrame = {
      kind: "hello",
      requestId: "hello-reject",
      protocolVersion: 3,
      rootHash: paths.rootHash,
      token,
      configRoot: "/config",
      agentRoot: "/agent",
      clientId: "old-client",
      surface: "cli",
      capabilities: ["runtime.authority"]
    };
    rejection = await new Promise((resolve, rejectPromise) => {
      const socket = net.createConnection(paths.endpoint);
      socket.setEncoding("utf8");
      let buffer = "";
      socket.on("connect", () => socket.write(encodeHostFrame(hello)));
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const frame = JSON.parse(buffer.slice(0, newline)) as HostResponseFrame;
        socket.destroy();
        resolve({ error: frame.error, errorCode: frame.errorCode });
      });
      socket.once("error", rejectPromise);
      setTimeout(() => rejectPromise(new Error("host did not answer the rejected hello in time")), 5_000);
    });
  } finally {
    await server.close().catch(() => undefined);
    if (previousAgentDir === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previousAgentDir;
    await rm(persistenceRoot, { recursive: true, force: true });
    await rm(workspaceRoot, { recursive: true, force: true });
  }
  assert.equal(rejection?.errorCode, "protocol_version_mismatch", "拒绝帧必须带 protocol_version_mismatch 错误码");
  assert.match(rejection?.error ?? "", /protocol 17 is incompatible with 3/u, "拒绝消息先报告 Host 版本，再报告客户端版本");
  assert.match(rejection?.error ?? "", /PID \d+/u, "拒绝消息必须指出实际 owner，不建议不存在的 daemon 命令");
}

console.log("runtime-host-reconnect tests passed");
