import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { RemoteAccess } from "../src/remote/access.js";
import type { DesktopApi } from "../src/desktop/protocol.js";

test("native pairing IPC and preload reject untrusted frames and validate scope before starting access", async () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const host = { webContents: { mainFrame: {} } };
  let sender = { sender: host.webContents, senderFrame: host.webContents.mainFrame };
  let api: DesktopApi;
  let attachments = 0;
  const clientCalls: unknown[] = [];
  const clientStatus = { hosts: [], openOnLaunch: "none", persistent: true };
  const remoteClient = {
    status: () => clientStatus,
    open: async (input: unknown) => { clientCalls.push(["open", input]); return clientStatus; },
    forget: async (id: unknown) => { clientCalls.push(["forget", id]); return clientStatus; },
    setOpenOnLaunch: async (mode: unknown) => { clientCalls.push(["openOnLaunch", mode]); return clientStatus; }
  };
  const access = new RemoteAccess({ list: async () => [], attach: async () => { attachments++; throw new Error("No test Host"); } }, () => undefined);
  Object.assign(globalThis, { __remoteIpcElectron: {
    ipcMain: { on() {}, removeHandler(channel: string) { handlers.delete(channel); }, handle(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) { handlers.set(channel, handler); } },
    ipcRenderer: { on() {}, removeListener() {}, invoke: async (channel: string, ...args: unknown[]) => { const handler = handlers.get(channel); assert.ok(handler, channel); return await handler(sender, ...args); } },
    contextBridge: { exposeInMainWorld(key: string, value: DesktopApi) { if (key === "biny") api = value; } }
  } });
  const hooks = registerHooks({ load(url, context, next) { return /\/electron\/index\.js$/u.test(url) ? { format: "module", shortCircuit: true,
    source: "export const {app,BrowserWindow,WebContentsView,clipboard,session,dialog,ipcMain,nativeTheme,shell,systemPreferences,desktopCapturer,screen,nativeImage,Menu,contextBridge,ipcRenderer,webUtils}=globalThis.__remoteIpcElectron;"
  } : next(url, context); } });
  try {
    const { registerDesktopIpc } = await import("../src/desktop/electron/main/ipc.js");
    const { ipcMain: ipc, dialog, shell, nativeTheme, systemPreferences } = await import("electron");
    registerDesktopIpc({ host: { ipc, dialog, shell, nativeTheme, systemPreferences }, remoteAccess: access, remoteClient, getWindow: () => host, settings: { assertRuntimeReady: async () => undefined }, applicationImports: { withRuntimeAdmission: async (work: () => Promise<unknown>) => await work() } } as unknown as Parameters<typeof registerDesktopIpc>[0]);
    await import("../src/desktop/electron/preload/index.js");
    assert.equal((await api!.remoteAccessStatus()).state, "disabled");
    sender = { sender: host.webContents, senderFrame: {} };
    for (const operation of [() => api!.remoteAccessStatus(), () => api!.remoteAccessStart(), () => api!.remoteAccessSetRelay("https://relay.test"), () => api!.remoteAccessSetToken("secret"), () => api!.remoteAccessStop(), () => api!.remoteAccessRegenerate(),
      () => api!.remoteAccessSetHostName("Desk"), () => api!.remoteAccessRemoveDevice("device"), () => api!.remoteClientStatus(),
      () => api!.remoteClientOpen({ link: "biny://connect", remember: false }), () => api!.remoteClientForget("8a0f3c55-27f7-4a6b-9b4b-3f6f1d2b9c10"),
      () => api!.remoteClientSetOpenOnLaunch("last")]) await assert.rejects(operation(), /只接受主窗口/u);
    assert.deepEqual(clientCalls, []);
    assert.equal(access.status().customHostName, undefined);
    assert.equal(attachments, 0);
    sender = { sender: host.webContents, senderFrame: host.webContents.mainFrame };
    assert.equal(access.status().hasToken, false, "untrusted frames cannot store a token");
    await assert.rejects(api!.remoteAccessSetRelay("http://relay.test"), /HTTPS/u);
    await assert.rejects(api!.remoteAccessSetRelay(42 as never));
    await assert.rejects(api!.remoteAccessSetToken("" as never));
    assert.equal((await api!.remoteAccessSetRelay("https://relay.test")).relay, "https://relay.test");
    const withToken = await api!.remoteAccessSetToken("relay-secret");
    assert.equal(withToken.hasToken, true);
    assert.ok(!JSON.stringify(withToken).includes("relay-secret"), "the token is never sent back to the renderer");
    assert.equal(attachments, 0);
    const started = await api!.remoteAccessStart();
    assert.equal(started.state, "connecting");
    assert.equal(attachments, 0, "pairing no longer eagerly attaches a project Host");
    await api!.remoteAccessStop();
    assert.equal((await api!.remoteAccessStatus()).pairingUrl, undefined);
    assert.equal((await api!.remoteAccessSetRelay(null)).officialRelay, true);
    assert.equal((await api!.remoteAccessSetToken(null)).hasToken, false);
    assert.equal((await api!.remoteAccessSetHostName("Desk")).hostName, "Desk");
    await assert.rejects(api!.remoteAccessSetHostName(42 as never));
    await assert.rejects(api!.remoteClientOpen({ link: "biny://connect", remember: true, extra: 1 } as never));
    await assert.rejects(api!.remoteClientOpen({ hostId: "not-a-uuid" }));
    await assert.rejects(api!.remoteClientForget("not-a-uuid"));
    await assert.rejects(api!.remoteClientSetOpenOnLaunch("always" as never));
    assert.deepEqual(clientCalls, [], "invalid input never reaches the client service");
    await api!.remoteClientOpen({ link: "biny://connect?v=1", remember: true });
    await api!.remoteClientSetOpenOnLaunch("last");
    assert.deepEqual(clientCalls, [["open", { link: "biny://connect?v=1", remember: true }], ["openOnLaunch", "last"]]);
  } finally { await access.stop(); hooks.deregister(); Reflect.deleteProperty(globalThis, "__remoteIpcElectron"); }
});
