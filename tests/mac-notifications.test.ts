/** Mac 通知监听：plist 解析、首次不补发、忽略与静音、合并、权限状态，以及送不出去时的重试。 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { DesktopMacNotifications, macInboundMessages } from "../src/desktop/electron/main/DesktopMacNotifications.js";
import { macNotificationStamp, readMacNotifications } from "../src/desktop/electron/main/macNotificationStore.js";
import type { DesktopMacNotificationSettings } from "../src/desktop/protocol.js";
import type { PersonalInboundMessage, PersonalInboundOutcome } from "../src/runtime/personalInbound.js";
import { parseBinaryPlist } from "../src/utils/binaryPlist.js";

/** Python plistlib 生成的二进制 plist，覆盖本机通知用到的各种类型。 */
const sample = Buffer.from("YnBsaXN0MDDWAQIDBAUGBwgJCgscU2FwcFRibG9iVGRhdGVUbG9uZ1NyZXFUd2hlbl8QFWNvbS50ZW5jZW50LnhpbldlQ2hhdEIAASNBnW80VgAAAG8QZF+IlX92hGtjZYdfiJV/doRrY2WHX4iVf3aEa2Nlh1+IlX92hGtjZYdfiJV/doRrY2WHX4iVf3aEa2Nlh1+IlX92hGtjZYdfiJV/doRrY2WHX4iVf3aEa2Nlh1+IlX92hGtjZYdfiJV/doRrY2WHX4iVf3aEa2Nlh1+IlX92hGtjZYdfiJV/doRrY2WHX4iVf3aEa2Nlh1+IlX92hGtjZYdfiJV/doRrY2WHX4iVf3aEa2Nlh1+IlX92hGtjZYdfiJV/doRrY2WH1QwNDg8QERgZGhtUYXR0YVRib2R5VGlkZW5Uc3VidFR0aXRsphITFBUWFxABE//////////+EgABEXATAAABAAAAAAAJCGpUaE6UZlpOCmcJenpUF/8f2D3eAFF4UGJcD3OLM0HIZ7vFgAAAAAgAFQAZAB4AIwAoACwAMQBJAEwAVQEgASsBMAE1AToBPwFEAUsBTQFWAVsBZAFlAWYBewF9AX4BgwAAAAAAAAIBAAAAAAAAAB0AAAAAAAAAAAAAAAAAAAGM", "base64");

test("解析二进制 plist 的各类型，损坏的输入抛错而不越界", () => {
  const value = parseBinaryPlist(sample) as { app: string; date: number; blob: Uint8Array; when: Date; long: string; req: Record<string, unknown> };
  assert.equal(value.app, "com.tencent.xinWeChat");
  assert.equal(value.date, 123456789.5);
  assert.deepEqual([...value.blob], [0, 1]);
  assert.equal(value.when.toISOString(), "2026-12-14T01:02:03.000Z");
  assert.equal(value.long, "很长的正文".repeat(20));
  assert.deepEqual(value.req, { titl: "小王", subt: "", body: "周五晚上有空吗？😀", iden: "x", atta: [1, -2, 70000, 2 ** 40, true, false] });
  assert.throws(() => parseBinaryPlist(new Uint8Array(10)));
  assert.throws(() => parseBinaryPlist(Buffer.from("<?xml version=\"1.0\"?>".padEnd(60))));
  for (let index = 8; index < sample.length; index += 1) {
    const broken = Buffer.from(sample);
    broken[index] = 0xff;
    try { parseBinaryPlist(broken); } catch (error) { assert.ok(error instanceof Error); }
  }
});

/** 最小的二进制 plist 写法：{ req: { titl, subt, body } }，字符串一律 UTF-16。 */
function record(title: string, body: string, subtitle = ""): Uint8Array {
  const string = (text: string): Buffer => {
    const bytes = Buffer.from(text, "utf16le").swap16();
    return Buffer.concat([Buffer.from([0x6f, 0x11, text.length >> 8, text.length & 0xff]), bytes]);
  };
  const objects = [Buffer.from([0xd1, 1, 2]), string("req"), Buffer.from([0xd3, 3, 4, 5, 6, 7, 8]), ...["titl", "subt", "body", title, subtitle, body].map(string)];
  const offsets: number[] = [];
  let position = 8;
  for (const object of objects) { offsets.push(position); position += object.length; }
  const table = Buffer.alloc(offsets.length * 2);
  offsets.forEach((offset, index) => table.writeUInt16BE(offset, index * 2));
  const trailer = Buffer.alloc(32);
  trailer[6] = 2;
  trailer[7] = 1;
  trailer.writeBigUInt64BE(BigInt(objects.length), 8);
  trailer.writeBigUInt64BE(BigInt(position), 24);
  return Buffer.concat([Buffer.from("bplist00"), ...objects, table, trailer]);
}

async function notificationStore(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-mac-store-"));
  const file = path.join(root, "db");
  const database = new DatabaseSync(file);
  database.exec("PRAGMA journal_mode = WAL; CREATE TABLE app (app_id INTEGER PRIMARY KEY, identifier TEXT, badge INTEGER); CREATE TABLE record (rec_id INTEGER PRIMARY KEY AUTOINCREMENT, app_id INTEGER, data BLOB)");
  t.after(async () => { database.close(); await rm(root, { recursive: true, force: true }); });
  const add = (app: string, data: Uint8Array): void => {
    const existing = database.prepare("SELECT app_id FROM app WHERE identifier = ?").get(app)?.app_id as number | undefined;
    const id = existing ?? Number(database.prepare("INSERT INTO app (identifier) VALUES (?)").run(app).lastInsertRowid);
    database.prepare("INSERT INTO record (app_id, data) VALUES (?, ?)").run(id, data);
  };
  return { root, file, add, database };
}

test("首次只记位置不补发，之后从预写日志里读到新通知；看不懂的跳过；临时副本删掉", async t => {
  const store = await notificationStore(t);
  store.add("com.tencent.xinWeChat", record("旧的", "历史"));
  const temporary = async (): Promise<string[]> => (await readdir(os.tmpdir())).filter(name => name.startsWith("biny-notifications-"));
  const before = await temporary();
  const first = await readMacNotifications(store.file, undefined);
  assert.deepEqual(first, { cursor: 1, bundleIds: ["com.tencent.xinwechat"], notifications: [] });
  const stamp = await macNotificationStamp(store.file);
  store.add("com.tencent.xinWeChat", record("小王", "在吗", "群聊"));
  store.add("com.apple.mail", Buffer.from("broken"));
  store.add("com.apple.mail", record("", ""));
  assert.notEqual(await macNotificationStamp(store.file), stamp);
  const second = await readMacNotifications(store.file, first.cursor);
  assert.equal(second.cursor, 4);
  assert.deepEqual(second.notifications, [{ recordId: 2, bundleId: "com.tencent.xinwechat", title: "小王", subtitle: "群聊", body: "在吗" }]);
  store.database.exec("DELETE FROM record");
  assert.deepEqual(await readMacNotifications(store.file, 4), { cursor: 0, bundleIds: [], notifications: [] }, "库重建后从头计数");
  assert.equal(await macNotificationStamp(path.join(store.root, "missing")), undefined);
  assert.deepEqual(await temporary(), before);
});

test("同一应用的几条合成一条；同一个聊天算一个话题", () => {
  const item = (recordId: number, bundleId: string, title: string, body: string) => ({ recordId, bundleId, title, subtitle: "", body });
  const [chat, mail] = macInboundMessages([
    item(1, "com.tencent.xinwechat", "小王", "在吗"), item(2, "com.apple.mail", "账单", "已出账"),
    item(3, "com.tencent.xinwechat", "小王", "周五有空吗"), item(4, "com.apple.mail", "面试", "周三 10 点")
  ], false);
  assert.deepEqual([chat!.app, chat!.subject, chat!.threadKey, chat!.text], ["微信", "小王", "com.tencent.xinwechat:小王", "- 小王: 在吗\n- 小王: 周五有空吗"]);
  assert.deepEqual([mail!.app, mail!.subject, mail!.threadKey], ["邮件", "2 条通知", "com.apple.mail:"]);
  assert.equal(macInboundMessages([item(5, "com.example.todo", "开会", "")], true)[0]!.app, "Todo");
});

async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !check(); attempt += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(check());
}

test("打开后才读；忽略自己、系统提示、静音的应用和验证码；Host 连不上时下次再送", async t => {
  const store = await notificationStore(t);
  const settings: DesktopMacNotificationSettings = { enabled: false, autoStart: false, mutedApps: ["com.apple.mail"] };
  const sent: PersonalInboundMessage[] = [];
  let failures = 1;
  let outcome: PersonalInboundOutcome = "told";
  const watcher = new DesktopMacNotifications({
    settings: async () => settings, supported: true, stores: [path.join(store.root, "missing"), store.file], intervalMs: 60_000,
    send: async (message) => { if (failures-- > 0) throw new Error("offline"); sent.push(message); return outcome; }
  });
  t.after(async () => { watcher.close(); });
  store.add("com.tencent.xinWeChat", record("小王", "关闭期间的"));
  assert.deepEqual(await watcher.check(), { ...settings, state: "off", apps: [] });

  settings.enabled = true;
  const opened = await watcher.check();
  assert.equal(opened.state, "ok");
  assert.deepEqual(opened.apps, [{ bundleId: "com.tencent.xinwechat", name: "微信" }, { bundleId: "com.apple.mail", name: "邮件" }], "静音的应用没有新通知也能取消静音");

  for (const [app, title, body] of [["com.biny.desktop", "Biny", "做完了"], ["com.apple.controlcenter", "屏幕", "共享"], ["com.apple.mail", "账单", "已出账"],
    ["com.apple.MobileSMS", "10690000", "您的验证码是 493022"], ["com.tencent.xinWeChat", "小王", "周五有空吗"]] as const) store.add(app, record(title, body));
  await watcher.check();
  await until(() => failures === 0);
  assert.deepEqual(sent, [], "第一次没送出去");
  await watcher.check();
  await until(() => sent.length > 0);
  assert.deepEqual(sent.map(item => [item.app, item.text, item.autoStart]), [["微信", "周五有空吗", false]]);

  outcome = "no_model";
  store.add("com.tencent.xinWeChat", record("小王", "再问一次"));
  await watcher.check();
  await until(() => sent.length === 2);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await watcher.check()).state, "no_model");
  watcher.close();
  assert.equal((await watcher.check()).state, "unsupported");
});

test("没有读取权限时说明需要授权，授权后恢复", async t => {
  const store = await notificationStore(t);
  const { chmod } = await import("node:fs/promises");
  const watcher = new DesktopMacNotifications({
    settings: async () => ({ enabled: true, autoStart: false, mutedApps: [] }), supported: true, stores: [store.file], send: async () => "ignored"
  });
  t.after(async () => { watcher.close(); });
  await chmod(store.root, 0o000);
  try { assert.equal((await watcher.check()).state, "needs_access"); }
  finally { await chmod(store.root, 0o700); }
  assert.equal((await watcher.check()).state, "ok");
});
