import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultActivitySettings } from "../src/activity/settings.js";
import type { ActivityRuntimeSnapshot } from "../src/activity/types.js";
import type { DesktopActivitySettingsInput } from "../src/desktop/protocol.js";

test("数字与语言输入只在提交时机落盘，逐键编辑不重复重启采集器", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<div id='root'></div>", { url: "https://localhost/", pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    MutationObserver: dom.window.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  dom.window.document.documentElement.dataset.platform = "darwin";
  const runtime = {
    state: "paused", collectorAvailable: true, screenRecordingGranted: false,
    accessibilityGranted: false, fallbackAvailable: false, screenLocked: false,
    sessions: 0, events: 0, fallbackCaptures: 0, storageBytes: 0, recentSessions: [
      { id: "live", startedAt: "2026-12-17T09:00:00Z", snapshotCount: 0, eventCount: 0, applications: ["Xcode"] },
      { id: "ended", startedAt: "2026-12-17T08:00:00Z", endedAt: "2026-12-17T08:10:00Z", snapshotCount: 0, eventCount: 0, applications: ["Safari"], analysisStatus: "failed", analysisError: "余额不足" }
    ],
    analysis: { failed: 1, pending: 0 }
  } as ActivityRuntimeSnapshot;
  const reanalyzed: string[] = [];
  let reanalyzeFails = true;
  const commits: Array<Partial<DesktopActivitySettingsInput>> = [];
  let activity: DesktopActivitySettingsInput = { ...defaultActivitySettings, enabled: true };
  let failCommit = false;
  let commitGate: Promise<void> | undefined;
  Object.defineProperty(dom.window, "biny", { configurable: true, value: {
    activitySettings: async () => ({ activity, configRevision: "0" }),
    updateActivitySettings: async (patch: Partial<DesktopActivitySettingsInput>) => {
      commits.push(patch);
      await commitGate;
      if (failCommit) throw new Error("采集设置保存失败");
      activity = { ...activity, ...patch };
      return { activity, configRevision: String(commits.length) };
    },
    previewAppearance: async () => undefined,
    updateSettingsDraftState: async () => undefined,
    releaseSettingsCredentials: async () => undefined,
    activitySnapshot: async () => runtime,
    reanalyzeActivitySession: async (id: string) => {
      reanalyzed.push(id);
      if (reanalyzeFails) throw new Error("模型没有响应");
      return { ...runtime, analysis: { failed: 0, pending: 0 }, recentSessions: [{ ...runtime.recentSessions[1]!, analysisStatus: "analyzed", analysisTitle: "核对账单" }] };
    },
    activityPermissions: async () => ({ platform: "darwin", screenRecording: "denied", accessibility: false, openSettingsCapable: true }),
    onActivityEvent: () => () => undefined
  } });
  const React = await import("react");
  const { act, createElement } = React;
  const { createRoot } = await import("react-dom/client");
  const { createServer } = await import("vite");
  const vite = await createServer({ configFile: false, server: { middlewareMode: true }, appType: "custom",
    optimizeDeps: { noDiscovery: true, entries: [] } });
  const { ActivityRuntimeProvider } = await vite.ssrLoadModule("/src/desktop/renderer/src/components/settings/ActivityRuntimeContext.tsx") as typeof import("../src/desktop/renderer/src/components/settings/ActivityRuntimeContext.js");
  const { SettingsActivity } = await vite.ssrLoadModule("/src/desktop/renderer/src/components/settings/SettingsActivity.tsx") as typeof import("../src/desktop/renderer/src/components/settings/SettingsActivity.js");
  const { SettingsDraftProvider } = await vite.ssrLoadModule("/src/desktop/renderer/src/components/settings/SettingsDraftProvider.tsx") as typeof import("../src/desktop/renderer/src/components/settings/SettingsDraftProvider.js");
  const root = createRoot(document.getElementById("root")!);
  const render = async (): Promise<void> => {
    await act(async () => {
      root.render(createElement(SettingsDraftProvider, {
        active: true, sessionRunning: false,
        onCommitted: () => undefined, onFontPreview: () => undefined,
        onThemePreview: () => undefined, onNotify: () => undefined,
        children: createElement(ActivityRuntimeProvider, { active: true }, createElement(SettingsActivity))
      }));
    });
  };
  const type = async (selector: string, value: string): Promise<void> => {
    const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
    assert.ok(input, selector);
    await act(async () => {
      Object.getOwnPropertyDescriptor(input.tagName === "TEXTAREA" ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  };
  const blur = async (selector: string): Promise<void> => {
    const input = document.querySelector<HTMLInputElement>(selector);
    assert.ok(input, selector);
    await act(async () => { input.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true })); });
  };
  try {
    await render();
    const capture = document.getElementById("activity-capture");
    assert.ok(capture);
    assert.equal(capture.tagName, "SECTION", "采集参数直接展示，不再提供折叠入口");
    assert.equal(capture.querySelector("summary"), null);

    await type("#activity-debounce", "1");
    await type("#activity-debounce", "12");
    await type("#activity-debounce", "123");
    await type("#activity-debounce", "1234");
    assert.deepEqual(commits, [], "逐键编辑不得提交，否则每敲一位就重启一次采集器");
    await blur("#activity-debounce");
    assert.equal(commits.length, 1, "提交时机落盘一次");
    assert.equal(commits[0]?.captureDebounceMs, 3_000, "低于下限的输入按边界收敛");

    commits.length = 0;
    await type("#activity-debounce", "8000");
    assert.deepEqual(commits, [], "输入过程不提交");
    const input = document.querySelector<HTMLInputElement>("#activity-debounce")!;
    await act(async () => { input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    assert.equal(commits.length, 1, "回车提交一次");
    assert.equal(commits[0]?.captureDebounceMs, 8_000);
    await blur("#activity-debounce");
    assert.equal(commits.length, 1, "回车后失焦不重复提交已保存的值");

    commits.length = 0;
    failCommit = true;
    await type("#activity-debounce", "9000");
    await blur("#activity-debounce");
    assert.equal(commits.length, 1);
    assert.match(document.body.textContent ?? "", /采集设置保存失败/u);
    assert.equal(input.value, "9000", "保存失败保留编辑值");
    failCommit = false;
    await blur("#activity-debounce");
    assert.equal(commits.length, 2, "同一数字保存失败后可重试");
    assert.equal(activity.captureDebounceMs, 9_000);

    commits.length = 0;
    await type("#activity-debounce", "");
    await blur("#activity-debounce");
    assert.equal(input.value, "9000");
    assert.deepEqual(commits, []);

    commits.length = 0;
    await type("#activity-ocr-languages", "en-US, zh");
    await type("#activity-ocr-languages", "en-US, zh-Hans");
    assert.deepEqual(commits, [], "语言输入过程不提交");
    await blur("#activity-ocr-languages");
    assert.equal(commits.length, 1, "语言列表提交一次");
    assert.deepEqual(commits[0]?.ocrLanguages, ["en-US", "zh-Hans"]);
    await blur("#activity-ocr-languages");
    assert.equal(commits.length, 1, "未改变语言列表不重复提交");

    commits.length = 0;
    await type("#activity-redact-rules", " EMP-\\d+ \n\n项目甲");
    assert.deepEqual(commits, [], "脱敏规则输入过程不提交");
    failCommit = true;
    await blur("#activity-redact-rules");
    assert.equal(document.querySelector<HTMLTextAreaElement>("#activity-redact-rules")!.value, " EMP-\\d+ \n\n项目甲", "保存失败保留编辑内容");
    failCommit = false;
    await blur("#activity-redact-rules");
    assert.deepEqual(commits.at(-1), { ocrRedactRules: ["EMP-\\d+", "项目甲"] });
    await blur("#activity-redact-rules");
    assert.equal(commits.length, 2, "未改变规则不重复提交");

    const button = (label: string): HTMLButtonElement | null => document.querySelector(`[aria-label="${label}"]`);
    assert.match(document.body.textContent ?? "", /分析失败：余额不足/u);
    assert.equal(button("重新分析 Xcode"), null, "进行中的会话不能重新分析");
    await act(async () => { button("重新分析 Safari")!.click(); });
    assert.match(document.querySelector("#activity-recent-sessions [role=alert]")?.textContent ?? "", /模型没有响应/u);
    reanalyzeFails = false;
    await act(async () => { button("重新分析 Safari")!.click(); });
    assert.deepEqual(reanalyzed, ["ended", "ended"]);
    assert.match(document.body.textContent ?? "", /核对账单/u);
    assert.equal(document.querySelector("#activity-recent-sessions [role=alert]"), null);

    commits.length = 0;
    let releaseCommit!: () => void;
    commitGate = new Promise<void>((resolve) => { releaseCommit = resolve; });
    await type("#activity-ocr-languages", "en-US, ja-JP");
    const languages = document.querySelector<HTMLInputElement>("#activity-ocr-languages")!;
    try {
      await act(async () => { languages.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
      assert.equal(commits.length, 1, "语言列表支持回车提交");
      await blur("#activity-ocr-languages");
    } finally {
      await act(async () => { releaseCommit(); });
      commitGate = undefined;
    }
    assert.equal(commits.length, 1, "语言提交未返回时失焦不会排队重复保存");
    assert.deepEqual(activity.ocrLanguages, ["en-US", "ja-JP"]);

    for (const [selector, intermediate, latest, savedValue] of [
      ["#activity-debounce", "10000", "11000", () => String(activity.captureDebounceMs)],
      ["#activity-ocr-languages", "en-US, fr-FR", "en-US, de-DE", () => activity.ocrLanguages.join(", ")]
    ] as const) {
      const original = savedValue();
      commits.length = 0;
      let releaseFirst!: () => void;
      commitGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
      try {
        await type(selector, intermediate);
        await blur(selector);
        await type(selector, original);
        await blur(selector);
      } finally {
        await act(async () => { releaseFirst(); });
        commitGate = undefined;
      }
      assert.equal(commits.length, 2, `${selector} 在途时改回旧值仍应保存`);
      assert.equal(savedValue(), original);

      commitGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
      let releaseSecond!: () => void;
      const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
      try {
        await type(selector, intermediate);
        await blur(selector);
        await type(selector, latest);
        await blur(selector);
        commitGate = secondGate;
        await act(async () => { releaseFirst(); });
        failCommit = true;
        await act(async () => { releaseSecond(); });
        assert.equal(document.querySelector<HTMLInputElement>(selector)?.value, latest, "旧成功结果不覆盖后续失败草稿");
      } finally {
        releaseFirst();
        releaseSecond();
        commitGate = undefined;
        failCommit = false;
      }
      await blur(selector);
      assert.equal(savedValue(), latest, "最后一次失败的编辑可直接重试");

      commits.length = 0;
      commitGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
      try {
        await type(selector, intermediate);
        await blur(selector);
        await type(selector, selector === "#activity-debounce" ? "10000.0" : "en-US,  fr-FR");
        await blur(selector);
      } finally {
        await act(async () => { releaseFirst(); });
        commitGate = undefined;
      }
      assert.equal(commits.length, 1, "同一规范值的显式提交合并在途请求");
      activity = { ...activity, captureDebounceMs: 12_000, ocrLanguages: ["en-US", "ko-KR"] };
      await type("#activity-heartbeat", String(activity.heartbeatMs + 1_000));
      await blur("#activity-heartbeat");
      assert.equal(document.querySelector<HTMLInputElement>(selector)?.value, savedValue(), "同值合并保存成功后不残留草稿状态");
    }
  } finally {
    await act(() => root.unmount());
    await vite.close();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
