import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const hooks = registerHooks({ load(url, context, next) { return /\/electron\/index\.js$/u.test(url) ? { format: "module", shortCircuit: true,
  source: "export const app = {}, BrowserWindow = class {}, session = {};" } : next(url, context); } });
const { findRemotePairingArgument, remoteClientHash, remoteClientRequestAllowed } = await import("../src/desktop/electron/main/remoteClientWindow.js");
hooks.deregister();

const rendererDir = "/Applications/Biny App.app/Contents/Resources/app.asar/out/renderer";

test("remote client window loads only its own renderer files, relay WebSockets and LAN direct links", () => {
  const packaged = { rendererDir };
  for (const [url, allowed] of [
    ["file:///Applications/Biny%20App.app/Contents/Resources/app.asar/out/renderer/remote.html", true],
    ["file:///Applications/Biny%20App.app/Contents/Resources/app.asar/out/renderer/assets/remote-abc.js", true],
    ["file:///Applications/Biny%20App.app/Contents/Resources/app.asar/out/renderer-other/x.js", false],
    ["file:///Applications/Biny%20App.app/Contents/Resources/app.asar/out/renderer/../main/index.js", false],
    ["file:///etc/passwd", false],
    ["wss://relay.example.com/c/token/__biny_e2e__", true],
    ["ws://relay.example.com/c/token/__biny_e2e__", false],
    ["ws://127.0.0.1:8787/c/token/__biny_e2e__", true],
    ["ws://localhost:8787/c/token/__biny_e2e__", true],
    ["ws://192.168.1.20:23019/__biny_e2e__", true],
    ["ws://10.0.0.5:23019/__biny_e2e__", true],
    ["ws://172.16.4.2:23019/__biny_e2e__", true],
    ["ws://100.101.2.3:23019/__biny_e2e__", true],
    ["ws://studio.local:23019/__biny_e2e__", true],
    ["ws://192.168.1.20:23019/other", false],
    ["ws://172.32.0.1:23019/__biny_e2e__", false],
    ["ws://100.128.0.1:23019/__biny_e2e__", false],
    ["ws://8.8.8.8:23019/__biny_e2e__", false],
    ["ws://10.evil.example:23019/__biny_e2e__", false],
    ["ws://192.168.evil.example:23019/__biny_e2e__", false],
    ["ws://studio.local.example.com:23019/__biny_e2e__", false],
    ["http://192.168.1.20:23019/__biny_e2e__", false],
    ["https://relay.example.com/api", false],
    ["http://127.0.0.1:3000/api", false],
    ["data:image/png;base64,AAAA", true],
    ["blob:file:///00000000-0000-0000-0000-000000000000", true],
    ["chrome-extension://abc/script.js", false],
    ["not a url", false]
  ] as const) assert.equal(remoteClientRequestAllowed(url, packaged), allowed, url);
  const development = { rendererDir, developmentUrl: "http://localhost:5173/" };
  assert.equal(remoteClientRequestAllowed("http://localhost:5173/src/remoteClient/main.tsx", development), true);
  assert.equal(remoteClientRequestAllowed("http://localhost:5174/src/remoteClient/main.tsx", development), false);
  assert.equal(remoteClientRequestAllowed("http://localhost:5173/src/remoteClient/main.tsx", packaged), false);
});

test("only biny connect links in launch arguments open the remote client", () => {
  assert.equal(findRemotePairingArgument(["/Applications/Biny.app/Contents/MacOS/Biny", "--flag", "biny://connect?v=1"]), "biny://connect?v=1");
  assert.equal(findRemotePairingArgument(["Biny", "biny://compose?text=hi", "--biny-ref=x"]), undefined);
});

test("the client window hash carries the canonical pairing and this computer's device identity", () => {
  const device = { id: "6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a11", name: "Laptop", app: "Biny Desktop 0.1.3" };
  const code = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const params = new URLSearchParams(remoteClientHash(`biny://connect?k=${code}&u=https%3A%2F%2Frelay.example.com&e2e=1&v=1`, device));
  assert.equal(params.get("link"), `biny://connect?v=1&e2e=1&u=https%3A%2F%2Frelay.example.com&k=${code}`);
  assert.deepEqual([params.get("deviceId"), params.get("deviceName"), params.get("deviceApp")], [device.id, "Laptop", "Biny Desktop 0.1.3"]);
  const invalid = new URLSearchParams(remoteClientHash("biny://connect?v=1&u=http%3A%2F%2Fevil.example&k=x", { id: device.id, name: "Laptop" }));
  assert.equal(invalid.get("link"), null, "invalid deep links open the paste screen instead");
  assert.equal(invalid.get("deviceApp"), null);
});
