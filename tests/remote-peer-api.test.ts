import assert from "node:assert/strict";
import { test } from "node:test";
import { createRemotePeerApi, type RemoteHostProvider } from "../src/remote/api.js";

function provider(calls: string[], hooks: Pick<RemoteHostProvider, "pinSession" | "deleteSession">): RemoteHostProvider {
  return {
    list: async () => [{ id: "known", name: "known", path: "/tmp/known", workspaceRoot: "/tmp/known" }],
    attach: async () => { throw new Error("not attached in this test"); },
    ...hooks
  };
}

test("pin and delete only reach the host for projects the phone can see", async () => {
  const calls: string[] = [];
  const peer = createRemotePeerApi(provider(calls, {
    // 和 CLI 的实现一样忽略 projectId：只有接口层的项目校验能挡住越界请求。
    pinSession: async (_projectId, sessionId, pinned) => { calls.push(`pin:${sessionId}:${String(pinned)}`); },
    deleteSession: async (_projectId, sessionId) => { calls.push(`delete:${sessionId}`); }
  }), () => undefined);
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "pin", projectId: "other", sessionId: "s1", pinned: true }), /Unknown project/u);
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "delete", projectId: "other", sessionId: "s1" }), /Unknown project/u);
  assert.deepEqual(calls, []);
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "pin", projectId: "known", sessionId: "s1", pinned: true }), { pinned: true });
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "delete", projectId: "known", sessionId: "s1" }), { deleted: true });
  assert.deepEqual(calls, ["pin:s1:true", "delete:s1"]);
  await peer.close();
});

test("hosts without session management reject pin and delete instead of pretending", async () => {
  const peer = createRemotePeerApi(provider([], {}), () => undefined);
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "pin", projectId: "known", sessionId: "s1", pinned: true }), /does not support pinning/u);
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "delete", projectId: "known", sessionId: "s1" }), /does not support deleting/u);
  await peer.close();
});

test("screen requests need a host that supports them and an identified phone", async () => {
  const pushed: unknown[] = [];
  const unsupported = createRemotePeerApi(provider([], {}), () => undefined);
  await assert.rejects(unsupported.handle({ id: crypto.randomUUID(), method: "screen.start", target: "desktop" }), /does not support viewing its screen/u);
  await unsupported.close();

  const screen: RemoteHostProvider["screen"] = {
    agentWindow: () => ({ label: "Safari" }),
    capture: async () => ({ image: { mimeType: "image/jpeg", dataBase64: "AAAA" }, width: 10, height: 10, label: "Safari" }),
    requestControl: async () => ({ allowed: false, always: false }),
    indicator: async () => ({ stopEpoch: 0 }),
    status: async () => ({ stopEpoch: 0, localActive: false }),
    input: async () => undefined
  };
  const peer = createRemotePeerApi({ ...provider([], {}), screen }, value => { pushed.push(value); }, {
    identify: () => ({ hostName: "Mac" }),
    screenDevice: device => ({ name: device.name, controlAlwaysAllowed: () => false, rememberControl: () => undefined })
  });
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "screen.start", target: "agent" }), /Update the Biny app/u);
  await peer.handle({ id: crypto.randomUUID(), method: "identify", device: { id: crypto.randomUUID(), name: "think 的 iPhone" } });
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "screen.start", target: "agent" }), { target: "agent", label: "Safari" });
  const deadline = Date.now() + 2000;
  while (!pushed.some(value => (value as { t?: string }).t === "screen")) {
    assert.ok(Date.now() < deadline, "the first frame was not pushed");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "screen.start", target: "desktop" }), /拒绝了这次远程控制/u);
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "screen.input", event: { kind: "click", x: 0.5, y: 0.5 } }), /只有在远程控制整台电脑时/u);
  await peer.close();
});

test("the personal assistant is only offered by hosts that provide one", async () => {
  const unsupported = createRemotePeerApi(provider([], {}), () => undefined);
  await assert.rejects(unsupported.handle({ id: crypto.randomUUID(), method: "personal" }), /does not provide a personal assistant/u);
  await unsupported.close();
  const main = { projectId: "personal", sessionId: "main-session", title: "个人助手" };
  const peer = createRemotePeerApi({ ...provider([], {}), personal: async () => main }, () => undefined);
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "personal" }), main);
  await peer.close();
});
