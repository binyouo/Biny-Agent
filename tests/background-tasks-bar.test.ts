/** 验证输入框下方后台任务状态条与按需详情浮层的展示、轮询、停止和会话隔离逻辑；视觉效果仍由人工验收。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BackgroundProcessSnapshot } from "../src/runtime/agentEvents.js";
import type {
  DesktopBackgroundProcessOutputOptions,
  DesktopBackgroundProcessOutputResult
} from "../src/desktop/protocol.js";
import {
  backgroundTaskSummaryText,
  formatBackgroundProcessDuration,
  sortBackgroundProcesses
} from "../src/desktop/renderer/src/components/composer/backgroundTaskPresentation.js";

function sampleProcess(overrides: Partial<BackgroundProcessSnapshot> = {}): BackgroundProcessSnapshot {
  return {
    processId: "11111111-1111-4111-8111-111111111111",
    command: "pnpm deploy --prod",
    description: "部署生产环境",
    cwd: "/workspace/app",
    state: "running",
    startedAt: "2026-11-28T07:00:00.000Z",
    ...overrides
  };
}

test("纯辅助函数正确排序、计算耗时并生成中文摘要", () => {
  const olderRunning = sampleProcess({ processId: "a", state: "running", startedAt: "2026-11-28T07:00:00.000Z" });
  const newerExited = sampleProcess({ processId: "b", state: "exited", startedAt: "2026-11-28T07:05:00.000Z" });
  const newerRunning = sampleProcess({ processId: "c", state: "starting", startedAt: "2026-11-28T07:03:00.000Z" });
  assert.deepEqual(
    sortBackgroundProcesses([olderRunning, newerExited, newerRunning]).map((item) => item.processId),
    ["c", "a", "b"]
  );

  assert.equal(formatBackgroundProcessDuration("2026-11-28T07:00:00.000Z", undefined, Date.parse("2026-11-28T07:00:42.000Z")), "42s");
  assert.equal(formatBackgroundProcessDuration("2026-11-28T07:00:00.000Z", "2026-11-28T07:02:05.000Z", Date.parse("2026-11-28T07:10:00.000Z")), "2m 5s");
  assert.equal(formatBackgroundProcessDuration("2026-11-28T07:00:00.000Z", "2026-11-28T08:05:00.000Z", Date.parse("2026-11-28T09:00:00.000Z")), "1h 5m");

  assert.equal(backgroundTaskSummaryText([olderRunning, newerExited]).label, "1 个后台任务运行中");
  assert.equal(backgroundTaskSummaryText([sampleProcess({ state: "failed" }), newerExited]).label, "1 个后台任务失败");
  assert.equal(backgroundTaskSummaryText([newerExited]).label, "1 个后台任务已结束");
});

test("BackgroundTasksBar 展开按需读取日志、增量续读、停止任务并在结束后可收起", async (t) => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<div id='root'></div>", { url: "https://localhost/" });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const React = await import("react");
  Object.defineProperty(dom.window, "requestAnimationFrame", {
    configurable: true,
    value: (callback: (time: number) => void): number => {
      queueMicrotask(() => callback(Date.now()));
      return 1;
    }
  });
  Object.defineProperty(dom.window, "cancelAnimationFrame", {
    configurable: true,
    value: (): void => undefined
  });
  class FakeResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  class FakeIntersectionObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    navigator: dom.window.navigator,
    ResizeObserver: FakeResizeObserver,
    IntersectionObserver: FakeIntersectionObserver,
    React,
    IS_REACT_ACT_ENVIRONMENT: true
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const { createRoot } = await import("react-dom/client");
  const { BackgroundTasksBar } = await import("../src/desktop/renderer/src/components/composer/BackgroundTasksBar.js");
  const root = createRoot(document.getElementById("root")!);
  const { act, createElement } = React;

  const readCalls: Array<{ processId: string; options?: DesktopBackgroundProcessOutputOptions }> = [];
  const stopCalls: string[] = [];
  let running = sampleProcess();
  let readTurn = 0;

  const onReadOutput = async (processId: string, options?: DesktopBackgroundProcessOutputOptions): Promise<DesktopBackgroundProcessOutputResult> => {
    readCalls.push({ processId, options });
    readTurn += 1;
    if (readTurn === 1) {
      return {
        process: running,
        output: {
          processId,
          content: "Building bundle...\n",
          startOffset: 0,
          nextOffset: 19,
          totalBytes: 19,
          omittedBefore: false,
          hasMore: false
        }
      };
    }
    return {
      process: running,
      output: {
        processId,
        content: "Uploading artifacts...\n",
        startOffset: 19,
        nextOffset: 42,
        totalBytes: 42,
        omittedBefore: false,
        hasMore: false
      }
    };
  };
  const onStopProcess = async (processId: string): Promise<BackgroundProcessSnapshot> => {
    stopCalls.push(processId);
    running = { ...running, state: "stopped", exitedAt: "2026-11-28T07:01:00.000Z" };
    return running;
  };

  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    // 1. 无后台任务时不渲染任何节点。
    await act(async () => {
      root.render(createElement(BackgroundTasksBar, { sessionId: "s-1", processes: [], onReadOutput, onStopProcess }));
    });
    assert.equal(document.querySelector(".biny-bg-tasks-bar"), null);

    // 2. 运行中显示微光状态条，此时不预读日志。
    await act(async () => {
      root.render(createElement(BackgroundTasksBar, { sessionId: "s-1", processes: [running], onReadOutput, onStopProcess }));
    });
    const trigger = document.querySelector<HTMLButtonElement>(".biny-bg-tasks-trigger");
    assert.ok(trigger);
    assert.match(trigger.textContent ?? "", /1 个后台任务运行中/u);
    assert.ok(document.querySelector(".biny-bg-tasks-shimmer"));
    assert.equal(readCalls.length, 0, "收起态不能轮询日志");

    // 3. 点击展开浮层：单个任务自动展开日志并按 fromEnd 首次读取，1s 后按 nextOffset 增量拉取。
    await act(async () => {
      trigger.click();
    });
    assert.equal(readCalls.length, 1);
    assert.equal(readCalls[0]?.options?.fromEnd, true);
    assert.match(document.querySelector(".biny-bg-task-log-output")?.textContent ?? "", /Building bundle/u);

    await act(async () => {
      t.mock.timers.tick(1_000);
      await Promise.resolve();
    });
    assert.equal(readCalls.length, 2);
    assert.equal(readCalls[1]?.options?.offset, 19);
    const logText = document.querySelector(".biny-bg-task-log-output")?.textContent ?? "";
    assert.match(logText, /Building bundle/u);
    assert.match(logText, /Uploading artifacts/u);

    // 4. 点击停止触发 onStopProcess。
    const stopButton = document.querySelector<HTMLButtonElement>(".biny-bg-task-stop");
    assert.ok(stopButton);
    await act(async () => {
      stopButton.click();
    });
    assert.deepEqual(stopCalls, [running.processId]);

    // 5. 进程已停止且关闭浮层后，展示可收起提示；点击收起后隐藏，直到有新任务再出现。
    await act(async () => {
      root.render(createElement(BackgroundTasksBar, { sessionId: "s-1", processes: [running], onReadOutput, onStopProcess }));
    });
    const closeButton = document.querySelector<HTMLButtonElement>(".biny-bg-tasks-close");
    assert.ok(closeButton);
    await act(async () => {
      closeButton.click();
    });
    await act(async () => {
      t.mock.timers.tick(300);
    });
    const readsAfterClose = readCalls.length;
    await act(async () => {
      t.mock.timers.tick(3_000);
    });
    assert.equal(readCalls.length, readsAfterClose, "关闭浮层后停止日志轮询");

    assert.match(document.querySelector(".biny-bg-tasks-trigger")?.textContent ?? "", /1 个后台任务已结束/u);
    const dismissButton = document.querySelector<HTMLButtonElement>(".biny-bg-tasks-dismiss");
    assert.ok(dismissButton);
    await act(async () => {
      dismissButton.click();
    });
    assert.equal(document.querySelector(".biny-bg-tasks-bar"), null);

    // 6. 新运行任务到来后重新显示，切换会话自动收起浮层。
    const second = sampleProcess({ processId: "22222222-2222-4222-8222-222222222222", description: "第二次部署", state: "running" });
    await act(async () => {
      root.render(createElement(BackgroundTasksBar, { sessionId: "s-1", processes: [running, second], onReadOutput, onStopProcess }));
    });
    assert.match(document.querySelector(".biny-bg-tasks-trigger")?.textContent ?? "", /1 个后台任务运行中/u);
    await act(async () => {
      document.querySelector<HTMLButtonElement>(".biny-bg-tasks-trigger")?.click();
    });
    assert.ok(document.querySelector(".biny-bg-tasks-panel"));
    await act(async () => {
      root.render(createElement(BackgroundTasksBar, { sessionId: "s-2", processes: [second], onReadOutput, onStopProcess }));
    });
    await act(async () => {
      t.mock.timers.tick(300);
    });
    assert.equal(document.querySelector(".biny-bg-tasks-panel"), null, "切换会话后关闭旧浮层");
  } finally {
    await act(async () => { root.unmount(); });
    t.mock.timers.reset();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    dom.window.close();
  }
});

test("Composer 在表单下方按条件渲染后台任务条（编辑态和外部 Agent 隐藏）", async () => {
  const { registerHooks } = await import("node:module");
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ComposerDraftState } = await import("../src/desktop/renderer/src/components/composer/composerDraft.js");
  const imports = registerHooks({
    load(url, context, next) {
      if (/\.(svg|png)$/u.test(url)) return { format: "module", source: 'export default "asset";', shortCircuit: true };
      return url.endsWith(".css") ? { format: "module", source: "export {};", shortCircuit: true } : next(url, context);
    }
  });
  const savedReact = Object.getOwnPropertyDescriptor(globalThis, "React");
  Object.defineProperty(globalThis, "React", { configurable: true, value: React });
  try {
    const { Composer } = await import("../src/desktop/renderer/src/components/Composer.js");
    const noop = async (): Promise<void> => undefined;
    const renderComposer = (overrides: Partial<Parameters<typeof Composer>[0]> = {}): string => renderToStaticMarkup(React.createElement(Composer, {
      project: { id: "p-1", name: "p-1", path: "/tmp/p-1", dirty: false, missing: false, pinned: false, addedAt: "", lastOpenedAt: "" },
      sessionId: "s-1",
      drafts: new Map([["p-1:s-1", new ComposerDraftState()]]),
      draftKey: "p-1:s-1",
      models: [],
      memoryState: "enabled",
      memoryToggleBusy: false,
      memoryToggleDisabled: false,
      running: false,
      runtimeBusy: false,
      queuedMessages: [],
      sessionWriterConflict: false,
      modelSetupRequired: false,
      focusToken: 0,
      capabilityDefaults: { tools: "auto", skills: "auto" },
      skills: [],
      toolCatalog: [],
      onSend: noop,
      onMutateQueuedMessage: noop,
      onResume: noop,
      onSubmitEdit: noop,
      onCancelEdit: () => undefined,
      onSlashCommand: noop,
      onStop: noop,
      onToggleMemory: noop,
      onSwitchModel: noop,
      onSaveAttachment: async () => { throw new Error("unused"); },
      onWarning: () => undefined,
      onSubmitError: () => undefined,
      onChangeFastMode: () => undefined,
      ...overrides
    }));

    const runningHtml = renderComposer({ backgroundProcesses: [sampleProcess()] });
    assert.match(runningHtml, /<\/form><div class="biny-bg-tasks-bar is-running">/u);
    assert.match(runningHtml, /1 个后台任务运行中/u);

    const emptyHtml = renderComposer({ backgroundProcesses: [] });
    assert.doesNotMatch(emptyHtml, /biny-bg-tasks-bar/u);

    const editingHtml = renderComposer({
      backgroundProcesses: [sampleProcess()],
      editingMessage: { nonce: 1, value: "编辑内容" }
    });
    assert.doesNotMatch(editingHtml, /biny-bg-tasks-bar/u);

    const externalHtml = renderComposer({
      backgroundProcesses: [sampleProcess()],
      externalAgent: true
    });
    assert.doesNotMatch(externalHtml, /biny-bg-tasks-bar/u);
  } finally {
    imports.deregister();
    if (savedReact) Object.defineProperty(globalThis, "React", savedReact);
    else delete (globalThis as Record<string, unknown>).React;
  }
});
