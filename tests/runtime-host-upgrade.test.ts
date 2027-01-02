import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { connectOrSpawnRuntimeHost, connectRuntimeHost } from "../src/runtime/host/connection.js";
import { RuntimeHostClient } from "../src/runtime/host/client.js";
import { isProcessAlive, runtimeHostPaths } from "../src/runtime/host/lifecycle.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { installedVersion, isOlderVersion } from "../src/utils/installation.js";

test("versions written before they were recorded count as older", () => {
  assert.equal(isOlderVersion(undefined, "0.1.3"), true);
  assert.equal(isOlderVersion("0.1.3", "0.1.3"), false);
  assert.equal(isOlderVersion("0.1.9", "0.1.10"), true);
  assert.equal(isOlderVersion("0.2.0", "0.1.10"), false);
  assert.equal(isOlderVersion("0.2.0-beta.2", "0.2.0-beta.10"), true);
  assert.equal(isOlderVersion("0.2.0-beta.2", "0.2.0"), true);
  assert.equal(isOlderVersion("0.2.0", "0.2.0-beta.2"), false);
  assert.equal(isOlderVersion("0.1.0", "unknown"), false);
  assert.equal(isOlderVersion("unknown", "0.1.3"), false);
});

test("a window replaces an idle Runtime Host left over from an older version, the command line and a busy one do not", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-host-upgrade-"));
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "agent");
  const previousKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-only";
  const workspace = path.join(root, "workspace");
  const clients: RuntimeHostClient[] = [];
  const { registrationPath } = runtimeHostPaths(workspace);
  const registration = async () => JSON.parse(await readFile(registrationPath, "utf8")) as { pid: number; appVersion?: string };
  const connect = async (surface: "cli" | "desktop") => {
    const client = await connectOrSpawnRuntimeHost(workspace, { workspaceRoot: workspace, surface, clientId: `upgrade-${String(clients.length)}`, resumeInterrupted: false });
    assert.ok(client);
    clients.push(client);
    await client.waitForReady();
    return client;
  };
  try {
    await mkdir(workspace, { recursive: true });
    await connect("cli");
    const first = await registration();
    assert.equal(first.appVersion, installedVersion());

    // 当前版本的 Host 不动。
    await connect("desktop");
    assert.equal((await registration()).pid, first.pid);

    // 去掉版本号，就和旧版本留下的登记一样。
    await writeFile(registrationPath, JSON.stringify({ ...first, appVersion: undefined }), { mode: 0o600 });
    await connect("cli");
    assert.equal((await registration()).pid, first.pid, "the command line leaves it alone");

    const desktop = await connect("desktop");
    const second = await registration();
    assert.notEqual(second.pid, first.pid);
    assert.equal(second.appVersion, installedVersion());
    assert.equal(isProcessAlive(first.pid), false);

    // 有活在跑就先连着用。
    await writeFile(registrationPath, JSON.stringify({ ...second, appVersion: "0.0.1" }), { mode: 0o600 });
    const ownerRequest = RuntimeHostClient.prototype as unknown as { ownerHasWork(): Promise<boolean> };
    const { ownerHasWork } = ownerRequest;
    ownerRequest.ownerHasWork = async () => true;
    let waiting: RuntimeHostClient;
    try { waiting = await connect("desktop"); }
    finally { ownerRequest.ownerHasWork = ownerHasWork; }
    assert.equal((await registration()).pid, second.pid, "work in progress is not interrupted");

    // 正在看的不是默认会话时，换了 Host 仍停在原来的会话上。
    const recorder = new SessionRecorder(workspace, "focused-history");
    recorder.record({ type: "user_message", content: "历史问题" });
    await recorder.close();
    await waiting.focusSession(recorder.sessionId);

    // 空下来就换，已经连着的窗口跟到新的 Host 上。
    await waiting.keepOwnerCurrent();
    const third = await registration();
    assert.notEqual(third.pid, second.pid);
    for (let wait = 0; desktop.hostInfo?.hostEpoch !== waiting.hostInfo?.hostEpoch && wait < 100; wait += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(desktop.hostInfo?.hostEpoch, waiting.hostInfo?.hostEpoch);
    assert.equal(waiting.getSnapshot().info.sessionId, recorder.sessionId, "the next message stays in the same conversation");

    // 桌面端预热时只连接；真正要用时带上启动参数再换。
    await writeFile(registrationPath, JSON.stringify({ ...third, appVersion: undefined }), { mode: 0o600 });
    const prewarmed = await connectRuntimeHost(workspace, { surface: "desktop", clientId: "upgrade-prewarmed" });
    assert.ok(prewarmed);
    clients.push(prewarmed);
    await prewarmed.waitForReady();
    await prewarmed.keepOwnerCurrent();
    assert.equal((await registration()).pid, third.pid);
    await prewarmed.keepOwnerCurrent({ workspaceRoot: workspace, resumeInterrupted: false });
    assert.notEqual((await registration()).pid, third.pid);
  } finally {
    const last = await registration().catch(() => undefined);
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    if (last) { try { process.kill(last.pid, "SIGTERM"); } catch {} }
    for (let wait = 0; last && isProcessAlive(last.pid) && wait < 100; wait += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    if (previous === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previous;
    if (previousKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previousKey;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
