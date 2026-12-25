import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { test } from "node:test";

type Details = { requestingUrl?: string; mediaTypes?: string[]; externalURL?: string; mediaType?: string };
type RequestHandler = (contents: unknown, permission: string, callback: (granted: boolean) => void, details: Details) => void;
type CheckHandler = (contents: unknown, permission: string, origin: string, details: Details) => boolean;

class Session {
  request!: RequestHandler;
  check!: CheckHandler;
  setPermissionRequestHandler(handler: RequestHandler): void { this.request = handler; }
  setPermissionCheckHandler(handler: CheckHandler): void { this.check = handler; }
}
class Contents extends EventEmitter { isDestroyed(): boolean { return false; } }

const app = new EventEmitter();
const defaultSession = new Session();
const boxes: Array<{ window: unknown; message: string }> = [];
let response = 0;
Object.assign(globalThis, { __webPermissionElectron: {
  app, session: { defaultSession },
  dialog: { showMessageBox: async (window: unknown, { message }: { message: string }) => { boxes.push({ window, message }); return { response }; } }
} });
const hooks = registerHooks({ load(url, context, next) {
  return /\/electron\/index\.js$/u.test(url)
    ? { format: "module", shortCircuit: true, source: "export const { app, dialog, session } = globalThis.__webPermissionElectron;" }
    : next(url, context);
} });
const { guardWebPermissions } = await import("../src/desktop/electron/main/webPermissions.js");
hooks.deregister();

let viewer: ((message: string) => Promise<boolean>) | object | undefined;
guardWebPermissions(() => viewer as never);
function open(): { page: Contents; ask(permission: string, details?: Details): Promise<boolean>; check: CheckHandler } {
  const browsing = new Session();
  app.emit("session-created", browsing);
  const page = new Contents();
  return {
    page, check: browsing.check,
    ask: (permission, details) => new Promise((resolve) => { browsing.request(page, permission, resolve, { requestingUrl: "https://meet.example/room", ...details }); })
  };
}

test("the application's own pages keep their default permissions", () => {
  app.emit("session-created", defaultSession);
  assert.equal(defaultSession.request, undefined);
});

test("pages nobody is looking at are refused without asking, harmless abilities stay available", async () => {
  viewer = undefined;
  const { ask, check } = open();
  assert.equal(await ask("geolocation"), false);
  assert.equal(await ask("media", { mediaTypes: ["video"] }), false);
  assert.equal(await ask("fullscreen"), true);
  assert.equal(check(null, "clipboard-sanitized-write", "https://meet.example/", {}), true);
  assert.equal(check(null, "geolocation", "https://meet.example/", {}), false);
  // 用户随后打开这个页面，网页再次申请时照常询问。
  viewer = async () => true;
  assert.equal(await ask("geolocation"), true);
});

test("the viewer decides once per origin and permission", async () => {
  const asked: string[] = [];
  let agree = true;
  viewer = async (message: string) => { asked.push(message); return agree; };
  const { ask, check, page } = open();
  assert.equal(await ask("media", { mediaTypes: ["video", "audio"] }), true);
  assert.equal(await ask("media", { mediaTypes: ["audio"] }), true);
  assert.deepEqual(asked, ["meet.example 想使用摄像头、使用麦克风，要允许吗？"]);
  assert.equal(check(null, "media", "https://meet.example/", { mediaType: "video" }), true);
  assert.equal(check(null, "media", "https://other.example/", { mediaType: "video" }), false);

  agree = false;
  assert.equal(await ask("notifications"), false);
  assert.equal(await ask("notifications"), false);
  assert.equal(asked.length, 2, "拒绝后网页反复申请不再打扰用户");
  page.emit("did-navigate");
  agree = true;
  assert.equal(await ask("notifications"), true, "重新加载后可以重新选择");
  assert.equal(open().check(null, "notifications", "https://meet.example/", {}), false, "不同浏览器环境分别同意");
});

test("opening another application is asked per scheme, unknown requests are refused", async () => {
  const asked: string[] = [];
  viewer = async (message: string) => { asked.push(message); return true; };
  const { ask } = open();
  assert.equal(await ask("openExternal", { externalURL: "zoommtg://join?id=1" }), true);
  assert.equal(await ask("openExternal", { externalURL: "zoommtg://join?id=2" }), true);
  assert.equal(await ask("openExternal", { externalURL: "ssh://host" }), true);
  assert.deepEqual(asked, ["meet.example 想打开其他应用（zoommtg:），要允许吗？", "meet.example 想打开其他应用（ssh:），要允许吗？"]);
  assert.equal(await ask("openExternal", {}), false);
  assert.equal(await ask("unknown"), false);
  assert.equal(await ask("geolocation", { requestingUrl: "file:///tmp/page.html" }), false);
  assert.equal(asked.length, 2);
});

test("a page in its own window is asked about there", async () => {
  const window = {};
  viewer = window;
  const { ask } = open();
  response = 1;
  assert.equal(await ask("clipboard-read"), true);
  response = 0;
  assert.equal(await ask("geolocation"), false);
  assert.deepEqual(boxes, [
    { window, message: "meet.example 想读取剪贴板，要允许吗？" }, { window, message: "meet.example 想获取你的位置，要允许吗？" }
  ]);
});
