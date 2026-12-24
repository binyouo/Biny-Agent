import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { defaultActivitySettings, activitySettingsSchema } from "../src/activity/settings.js";
import { ActivityStore } from "../src/activity/store.js";
import { defaultConfig } from "../src/config/schema.js";
import type { AgentConfigStore } from "../src/config/store.js";
import { getBrowserAppleScript } from "../src/activity/alma/browserAppleScript.js";
import { ActivityRecorderService } from "../src/desktop/electron/main/ActivityRecorderService.js";

const chrome = "com.google.Chrome";

async function until(predicate: () => boolean, label: string): Promise<void> {
  for (const deadline = Date.now() + 5_000; !predicate();) {
    if (Date.now() > deadline) assert.fail(label);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

/** 输入监听只报告一次前台应用；画面、浏览器和计时都由测试控制。 */
async function recorder(run: (context: {
  heartbeat(): Promise<void>; idle(): void; show(picture: number): void; browser(read: () => Promise<string>): void;
  count(sql: string): number; scripts: string[];
}) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-boundaries-"));
  const inputMonitorPath = path.join(root, "activity-input-monitor");
  await writeFile(inputMonitorPath, `#!${process.execPath}
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const command = JSON.parse(line);
  if (command.type === "stop") process.exit(0);
  if (command.type !== "start") return;
  console.log(JSON.stringify({ type: "status", status: "running", screenRecordingGranted: true, accessibilityGranted: true }));
  console.log(JSON.stringify({ type: "event", eventType: "app_focus", occurredAt: new Date().toISOString(), application: "Google Chrome", bundleId: "${chrome}" }));
});
`, { mode: 0o700 });
  const settings = { ...defaultActivitySettings, enabled: true, ocrEnabled: false, captureDebounceMs: 0, outputDirectory: path.join(root, "records") };
  const intervals = new Map<number, () => void>();
  const scripts: string[] = [];
  let idle: (() => void) | undefined;
  let picture = 0;
  let captures = 0;
  // 切到前台应用会立即截图。先停住，等测试摆好画面和浏览器内容，第一次心跳等到的就是它。
  let focused = false;
  let arranged!: () => void;
  const scene = new Promise<void>((resolve) => { arranged = resolve; });
  let read = async (): Promise<string> => "https://example.test/\tTitle";
  const service = new ActivityRecorderService({
    agentDir: root, inputMonitorPath, configStore: { load: async () => ({ ...defaultConfig, activity: settings }) } as AgentConfigStore,
    captureDesktopScreen: async () => { focused = true; await scene; captures++; return Buffer.from("jpeg"); },
    encodeFrame: async (jpeg) => ({ jpeg, width: 1, height: 1, pixels: Buffer.from([picture, picture, picture, 255]) }),
    readBrowser: async (script) => { scripts.push(script); return await read(); },
    captureTimers: { setInterval: ((callback: () => void, ms: number) => { intervals.set(ms, callback); return { unref() {} }; }) as unknown as typeof setInterval, clearInterval: () => undefined },
    sessionIdleTimers: { setTimeout: ((callback: () => void) => { idle = callback; return 1; }) as unknown as typeof setTimeout, clearTimeout: () => { idle = undefined; } }
  });
  let database: DatabaseSync | undefined;
  try {
    await service.initialize();
    const db = database = new DatabaseSync(path.join(root, "agent.sqlite"));
    const count = (sql: string): number => Number(db.prepare(sql).get()!.n);
    await until(() => focused && count("SELECT COUNT(*) AS n FROM activity_events WHERE kind = 'app_focus'") === 1, "前台应用没有写入或截图");
    await run({
      // 上一张截图还没收尾时心跳会被忽略，重试到真正截图，再留出写入的时间。
      heartbeat: async () => {
        const before = captures;
        arranged();
        await until(() => { if (captures === before) intervals.get(settings.heartbeatMs)!(); return captures > before; }, "心跳没有截图");
        await new Promise<void>((resolve) => setTimeout(resolve, 30));
      },
      idle: () => idle!(), show: (next) => { picture = next; }, browser: (next) => { read = next; }, count, scripts
    });
  } finally {
    await service.stop();
    database?.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("nobody at the screen and an unchanged picture is not activity", async () => {
  await recorder(async ({ heartbeat, idle, show, count }) => {
    const sessions = (): number => count("SELECT COUNT(*) AS n FROM activity_sessions");
    const snapshots = (): number => count("SELECT COUNT(*) AS n FROM activity_snapshots");
    show(10);
    await heartbeat();
    await until(() => snapshots() === 1, "活动期间的心跳截图应当保留");
    await heartbeat();
    await until(() => snapshots() === 2, "活动期间画面没变也保留心跳截图");
    idle();
    await until(() => count("SELECT COUNT(*) AS n FROM activity_sessions WHERE ended_at IS NULL") === 0, "空闲后没有结束会话");

    await heartbeat();
    assert.deepEqual([sessions(), snapshots()], [1, 2]);

    // 画面自己变了可能是在看视频或开会，仍然记录。
    show(200);
    await heartbeat();
    await until(() => snapshots() === 3, "画面变化应当记录");
    assert.equal(sessions(), 2);
  });
});

test("a private browser window is treated like an excluded app", async () => {
  await recorder(async ({ heartbeat, show, browser, count, scripts }) => {
    const snapshots = (): number => count("SELECT COUNT(*) AS n FROM activity_snapshots");
    browser(async () => "private window\n");
    show(10);
    await heartbeat();
    assert.deepEqual([scripts.length, snapshots()], [1, 0]);

    // 回到普通窗口后恢复；读不到窗口类型时无从判断，按普通窗口记录。
    browser(async () => "https://example.test/\tTitle");
    await heartbeat();
    await until(() => snapshots() === 1, "普通窗口应当记录");
    browser(async () => { throw new Error("Not authorized to send Apple events (-1743)"); });
    show(200);
    await heartbeat();
    await until(() => snapshots() === 2, "没有授权时仍然记录截图");
    const asked = scripts.length;
    await heartbeat();
    await until(() => snapshots() === 3, "后续截图");
    assert.equal(scripts.length, asked, "被拒绝后不再反复询问");
  });
  assert.match(getBrowserAppleScript(chrome)!, /mode of front window is "incognito"/u);
  assert.doesNotMatch(getBrowserAppleScript("com.apple.Safari")!, /incognito/u);
});

test("a session left open by a crash ends at its last record", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-crash-"));
  const store = new ActivityStore();
  try {
    await store.open(path.join(root, "records"), root);
    const active = store.startSession("2026-12-20T01:00:00.000Z");
    store.recordEvent({ sessionId: active, occurredAt: "2026-12-20T01:00:20.000Z", eventType: "click", application: "Editor" });
    await store.recordFallbackCapture({ sessionId: active, occurredAt: "2026-12-20T01:01:00.000Z", eventType: "heartbeat", jpeg: Buffer.from("jpeg") });
    const empty = store.startSession("2026-12-20T01:05:00.000Z");
    store.closeOpenSessions();
    assert.equal(store.getSessionRecord(active)?.endedAt, "2026-12-20T01:01:00.000Z");
    assert.equal(store.getSessionRecord(empty)?.endedAt, "2026-12-20T01:05:00.000Z");
    assert.equal(store.listSessionsPendingAnalysis().find((session) => session.id === active)?.durationMs, 60_000);
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("the saved exclusion list gets the right password managers once", () => {
  const read = (sensitiveApplications: string[]): string[] => activitySettingsSchema.parse({ sensitiveApplications }).sensitiveApplications;
  const corrected = read(["com.1password.1password", "org.bitwarden.desktop", "test.mine"]);
  assert.deepEqual(corrected, ["com.1password.1password", "com.bitwarden.desktop", "test.mine", "com.apple.Passwords"]);
  assert.deepEqual(read(corrected.filter((id) => id !== "com.apple.Passwords")), ["com.1password.1password", "com.bitwarden.desktop", "test.mine"], "用户移除的不再加回");
  assert.deepEqual(read([]), []);
  assert.ok(["com.bitwarden.desktop", "com.apple.Passwords"].every((id) => activitySettingsSchema.parse({}).sensitiveApplications.includes(id)));
});
