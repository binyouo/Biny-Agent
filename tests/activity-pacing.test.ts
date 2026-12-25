import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AppleScriptHelper, AppleScriptTimeoutError, parseFrontWindowTitle } from "../src/activity/alma/browserAppleScript.js";
import { capturePace, DEEP_IDLE_MS, NO_POWER_LIMITS, parsePmset, type PowerState } from "../src/activity/alma/recorderPolicy.js";
import { defaultActivitySettings } from "../src/activity/settings.js";
import { defaultConfig } from "../src/config/schema.js";
import type { AgentConfigStore } from "../src/config/store.js";
import { ActivityRecorderService } from "../src/desktop/electron/main/ActivityRecorderService.js";

async function until(predicate: () => boolean, label: string): Promise<void> {
  for (const deadline = Date.now() + 5_000; !predicate();) {
    if (Date.now() > deadline) assert.fail(label);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

const wait = async (): Promise<void> => await new Promise<void>((resolve) => setTimeout(resolve, 80));

interface Recorder {
  timer(ms: number): void; advance(ms: number): void; show(picture: number): void; front(title: string | undefined): void;
  captures(): number; error(): string | undefined; rows(sql: string): Array<Record<string, unknown>>;
}

async function recorder(options: { power?: PowerState; idleMs?: number; thermalThrottled?: boolean; bundleId?: string; settings?: object; ocrText?: string; readBrowser?: () => Promise<string> }, run: (context: Recorder) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-pacing-"));
  const inputMonitorPath = path.join(root, "activity-input-monitor");
  await writeFile(inputMonitorPath, `#!${process.execPath}
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const command = JSON.parse(line);
  if (command.type === "stop") process.exit(0);
  if (command.type !== "start") return;
  console.log(JSON.stringify({ type: "status", status: "running", screenRecordingGranted: true, accessibilityGranted: true, systemIdleMs: ${options.idleMs ?? 0}, thermalThrottled: ${options.thermalThrottled ?? false} }));
  console.log(JSON.stringify({ type: "event", eventType: "app_focus", occurredAt: new Date().toISOString(), application: "Test App", bundleId: "${options.bundleId ?? "com.example.editor"}" }));
});
`, { mode: 0o700 });
  await writeFile(path.join(root, "activity-ocr"), `#!${process.execPath}\nconsole.log(${JSON.stringify(options.ocrText ?? "screen text")});\n`, { mode: 0o700 });
  const settings = { ...defaultActivitySettings, enabled: true, captureDebounceMs: 0, ocrEveryNFrames: 1, outputDirectory: path.join(root, "records"), ...options.settings };
  const intervals = new Map<number, () => void>();
  let picture = 0;
  let captures = 0;
  let clock = Date.now();
  let front: string | undefined;
  const service = new ActivityRecorderService({
    agentDir: root, inputMonitorPath, configStore: { load: async () => ({ ...defaultConfig, activity: settings }) } as AgentConfigStore,
    now: () => clock,
    captureDesktopScreen: async () => { captures++; return Buffer.from("jpeg"); },
    encodeFrame: async (jpeg) => ({ jpeg, width: 1, height: 1, pixels: Buffer.from([picture, picture, picture, 255]) }),
    readBrowser: options.readBrowser ?? (async () => ""), readFrontWindowTitle: async () => front, readPower: async () => options.power ?? NO_POWER_LIMITS,
    captureTimers: { setInterval: ((callback: () => void, ms: number) => { intervals.set(ms, callback); return { unref() {} }; }) as unknown as typeof setInterval, clearInterval: () => undefined }
  });
  let database: DatabaseSync | undefined;
  try {
    await service.initialize();
    const db = database = new DatabaseSync(path.join(root, "agent.sqlite"));
    const rows = (sql: string): Array<Record<string, unknown>> => db.prepare(sql).all();
    await until(() => captures >= 1 && rows("SELECT id FROM activity_events WHERE kind = 'app_focus'").length === 1, "切换应用后应当截图");
    await wait();
    await run({ timer: (ms) => intervals.get(ms)!(), advance: (ms) => { clock += ms; }, show: (next) => { picture = next; }, front: (next) => { front = next; }, captures: () => captures, error: () => service.snapshot().error, rows });
  } finally {
    await service.stop();
    database?.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("pmset output maps to capture pacing", () => {
  assert.deepEqual(parsePmset("Now drawing from 'Battery Power'", " lowpowermode 1", "CPU_Speed_Limit = 60"), { onBattery: true, lowPower: true, hot: true });
  assert.deepEqual(parsePmset("Now drawing from 'AC Power'", " lowpowermode 0", "CPU_Speed_Limit = 100"), NO_POWER_LIMITS);
  assert.deepEqual(parsePmset("", "", ""), NO_POWER_LIMITS, "读不到电源信息时按正常节奏记录");
  assert.equal(capturePace({ ...NO_POWER_LIMITS, onBattery: true }, false).visualStride, 3);
});

for (const [label, options, timed] of [
  ["normal power", {}, true],
  ["low power mode", { power: { ...NO_POWER_LIMITS, lowPower: true } }, false],
  ["overheating reported by the native monitor", { thermalThrottled: true }, false],
  ["five minutes without input", { idleMs: DEEP_IDLE_MS }, false]
] as const) test(`${label} ${timed ? "keeps" : "stops"} timed captures`, async () => {
  // 每种情况开头都由切换应用触发了一次截图，不受降频影响。
  await recorder(options, async ({ timer, advance, show, captures }) => {
    const before = captures();
    // 输入时间取自真实时钟，晚于测试时钟的起点，多走一段。
    advance(2 * DEEP_IDLE_MS);
    show(200);
    // 上一张截图还没收尾时心跳会被忽略，所以多试几次。
    const heartbeat = (): boolean => { timer(defaultActivitySettings.heartbeatMs); return captures() > before; };
    if (timed) return await until(heartbeat, "正常供电时心跳应当截图");
    for (let index = 0; index < 5; index++) {
      heartbeat();
      await wait();
    }
    assert.equal(captures(), before);
  });
});

test("an unchanged picture is recognized once and every sampled-out picture eventually", async () => {
  await recorder({ settings: { ocrEveryNFrames: 2 } }, async ({ timer, show, rows }) => {
    const snapshots = (): number => rows("SELECT id FROM activity_snapshots").length;
    const texts = (): number => rows("SELECT id FROM activity_ocr_frames").length;
    const heartbeat = async (): Promise<void> => {
      const before = snapshots();
      await until(() => { if (snapshots() > before) return true; timer(defaultActivitySettings.heartbeatMs); return false; }, "心跳应当截图");
      await wait();
    };
    await until(() => snapshots() === 1, "第一张截图");
    assert.equal(texts(), 0, "每两张识别一次，第一张先跳过");
    await heartbeat();
    await until(() => texts() === 1, "画面没变，但还没识别过，应当补上");
    const count = texts();
    await heartbeat();
    await heartbeat();
    await heartbeat();
    assert.equal(texts(), count, "识别过的画面不重复识别");
    show(200);
    await heartbeat();
    await until(() => texts() === count + 1, "画面变了要重新识别");
  });
});

test("titles of other apps come from the front window", async () => {
  await recorder({}, async ({ timer, front, rows }) => {
    const poll = async (next: string | undefined): Promise<void> => { front(next); timer(defaultActivitySettings.browserPollIntervalMs); await wait(); };
    const titles = (): Array<Record<string, unknown>> => rows("SELECT data FROM activity_events WHERE kind = 'window_title' ORDER BY rowid").map((row) => JSON.parse(String(row.data)) as Record<string, unknown>);
    await poll("plan.md");
    await poll("plan.md");
    await until(() => titles().length === 1, "窗口标题应当记录一次");
    assert.deepEqual([titles()[0]!.title, titles()[0]!.source], ["plan.md", "window"]);
    await poll(undefined);
    assert.equal(titles().length, 1);
    assert.equal(rows("SELECT id FROM activity_events WHERE kind = 'browser_visit'").length, 0);
  });
});

test("a browser that cannot be asked about private mode is not read another way", async () => {
  await recorder({ bundleId: "com.google.Chrome", readBrowser: async () => { throw new Error("Not authorized to send Apple events (-1743)"); } }, async ({ timer, front, rows }) => {
    for (const title of ["Bank (Inkognito)", "Bank — Private"]) {
      front(title);
      timer(defaultActivitySettings.browserPollIntervalMs);
      await wait();
    }
    assert.equal(rows("SELECT id FROM activity_events WHERE kind IN ('window_title', 'browser_visit')").length, 0);
    assert.equal(rows("SELECT id FROM activity_snapshots").length, 0);
  });
});

test("front window titles are used only for apps known not to be browsers", () => {
  const parse = (reply: object): string | undefined => parseFrontWindowTitle(JSON.stringify(reply), "a");
  assert.equal(parse({ bundleId: "a", browser: false, windowTitle: " 关于无痕模式的  笔记 " }), "关于无痕模式的 笔记");
  assert.equal(parse({ bundleId: "a", windowTitle: "Bank — Private Browsing" }), undefined, "还不知道是不是浏览器");
  assert.equal(parse({ bundleId: "a", browser: true, windowTitle: "Bank" }), undefined);
  assert.equal(parse({ bundleId: "b", browser: false, windowTitle: "x" }), undefined, "前台应用已经换了");
  assert.equal(parseFrontWindowTitle("not json", "a"), undefined);
});

test("custom and built-in redaction run before text is stored", async () => {
  await recorder({ ocrText: "员工 EMP-20391 联系 card 4111 1111 1111 1111", settings: { ocrRedactRules: ["EMP-\\d+"] } }, async ({ rows }) => {
    await until(() => rows("SELECT id FROM activity_ocr_frames").length === 1, "应当写入识别文字");
    const text = String(rows("SELECT text FROM activity_ocr_frames")[0]!.text);
    assert.match(text, /员工 \[REDACTED:CUSTOM\]/u);
    assert.doesNotMatch(text, /20391|4111/u);
  });
  await recorder({ ocrText: "abcdefghijklmnopqrstuvwxyzabcdefghij", settings: { ocrRedactRules: ["a(b", "(\\w+\\s?)+:"] } }, async ({ rows, error }) => {
    assert.match(error() ?? "", /第 1 条不是有效的正则/u, "写错的规则应当报告");
    await until(() => rows("SELECT id FROM activity_ocr_frames").length === 1, "应当写入占位文字");
    assert.equal(rows("SELECT text FROM activity_ocr_frames")[0]!.text, "[REDACTED:CUSTOM]", "规则超时时不保存原文");
    assert.match(error() ?? "", /执行超时/u);
  });
});

test("helper requests queue, time out and stop together", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-helper-"));
  const binary = path.join(root, "helper");
  await writeFile(binary, `#!${process.execPath}
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const script = Buffer.from(line, "base64").toString();
  if (script !== "hang") console.log(JSON.stringify({ ok: true, out: script.toUpperCase() }));
});
`, { mode: 0o700 });
  const helper = new AppleScriptHelper(binary);
  try {
    assert.deepEqual(await Promise.all([helper.run("one", 5_000), helper.run("two", 5_000)]), ["ONE", "TWO"]);
    await assert.rejects(helper.run("hang", 100), AppleScriptTimeoutError);
    assert.equal(await helper.run("again", 5_000), "AGAIN", "超时后重新启动");
    const running = helper.run("hang", 5_000);
    const waiting = helper.run("later", 5_000);
    const settled = Promise.allSettled([running, waiting]);
    await wait();
    helper.stop();
    assert.deepEqual((await settled).map(({ status }) => status), ["rejected", "rejected"]);
  } finally {
    helper.stop();
    await rm(root, { recursive: true, force: true });
  }
});
