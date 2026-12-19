import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { buildToolOptimizationOverview } from "../src/session/toolOptimizationOverview.js";
import type { DesktopSessionSummary, DesktopToolOptimizationStats } from "../src/desktop/protocol.js";

async function harness() {
  const imports = registerHooks({ load(url, context, next) {
    if (/\.(svg|png)$/u.test(url)) return { format: "module", source: 'export default "asset";', shortCircuit: true };
    return url.endsWith(".css") ? { format: "module", source: "export {};", shortCircuit: true } : next(url, context);
  } });
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "https://desktop.local", pretendToBeVisual: true });
  const React = await import("react");
  Object.assign(dom.window, { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    biny: { updateSettingsDraftState: async () => {}, personalSettings: async () => ({ checkIn: false, reportResults: true, permissions: { web: "allow", browser: "allow", files: "allow", send: "ask", spend: "ask" } }), previewAppearance: async () => {}, activitySettings: async () => { throw new Error("offline"); },
      personalMacNotifications: async () => ({ enabled: false, autoStart: false, mutedApps: [], state: "off", apps: [] }),
      personalPresence: async () => ({ vital: "awake", act: "idle", mood: "calm" }), onPersonalPresence: () => () => {},
      personalPastMains: async () => [], personalPreferences: async () => [],
      quickChatSettings: async () => ({ autoHideOnBlur: true, injectScreenContext: false, clickThrough: false }),
      applicationImports: async () => ({ sources: [], history: [], sync: { enabled: false, hasSelection: false } }),
      toolOptimizationStats: async (): Promise<DesktopToolOptimizationStats> => ({
        ...buildToolOptimizationOverview([], new Date("2026-01-01T00:00:00.000Z")), incompleteSessions: 0
      }),
      bootstrap: async () => ({ projects: [], sidebarSessions: [] }), onApplicationImportsChanged: () => () => {},
      remoteAccessStatus: async () => ({ state: "disabled" as const, connections: 0 }),
      remoteAccessStart: async () => ({ state: "disabled" as const, connections: 0 }),
      remoteAccessStop: async () => ({ state: "disabled" as const, connections: 0 }),
      remoteAccessRegenerate: async () => ({ state: "disabled" as const, connections: 0 }),
      onRemoteAccessChanged: () => () => {},
      onActivityEvent: () => () => {}, activitySnapshot: async () => { throw new Error("offline"); }, activityPermissions: async () => { throw new Error("offline"); } } });
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  Object.defineProperty(dom.window.document, "fonts", { value: { addEventListener() {}, removeEventListener() {} } });
  dom.window.scrollTo = () => {};
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, React,
    HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, HTMLTextAreaElement: dom.window.HTMLTextAreaElement, Element: dom.window.Element,
    Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, navigator: dom.window.navigator, getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    CSS: { escape: (value: string) => value }, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("root")!);
  const render = async (node: React.ReactNode) => { await React.act(async () => root.render(node)); };
  const click = async (selector: string) => {
    const button = document.querySelector<HTMLButtonElement>(selector);
    assert.ok(button, selector);
    await React.act(async () => button.click());
  };
  const input = async (selector: string, value: string) => {
    const element = document.querySelector<HTMLTextAreaElement>(selector)!;
    assert.ok(element, selector);
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  };
  return { React, dom, render, click, input, async close() {
    await React.act(() => root.unmount()); dom.window.close(); imports.deregister();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  } };
}

test("运行中可直接插话，队列中断操作明确说明会停止当前任务", async () => {
  const h = await harness();
  try {
    const { SendOrStopButton } = await import("../src/desktop/renderer/src/components/composer/SendOrStopButton.js");
    await h.render(h.React.createElement(SendOrStopButton, { running: true, hasDraft: true, disabled: false,
      stopPending: false, onSend() {}, onStop() {} }));
    assert.equal(document.querySelector('[aria-label="立即插话"]'), null);
    const { QueuedMessages } = await import("../src/desktop/renderer/src/components/composer/QueuedMessages.js");
    await h.render(h.React.createElement(QueuedMessages, { messages: [{ messageId: "m", content: "补充", attachmentCount: 0, createdAt: "2026-09-30" }],
      running: true, onRemove: async () => {}, onMove: async () => {}, onSteer: async () => {}, onSendNow: async () => {}, onUpdate: async () => {}, onError() {} }));
    assert.match(document.querySelector('[aria-label="停止当前任务并发送队列"]')?.textContent ?? "", /停止并发送/u);
  } finally { await h.close(); }
});

test("队列编辑确认中文候选词不提交，普通 Enter 提交且失败保留编辑文本", async () => {
  const h = await harness();
  try {
    const { QueuedMessages } = await import("../src/desktop/renderer/src/components/composer/QueuedMessages.js");
    const updates: string[] = [];
    await h.render(h.React.createElement(QueuedMessages, { messages: [{ messageId: "m", content: "原文", attachmentCount: 0, createdAt: "2026-09-30" }],
      running: true, onRemove: async () => {}, onMove: async () => {}, onSteer: async () => {}, onSendNow: async () => {},
      onUpdate: async (_id, input) => { updates.push(input); throw new Error("offline"); }, onError() {} }));
    await h.click('.biny-queued-message-content');
    await h.input('textarea', "中文补充");
    await h.React.act(async () => document.querySelector('textarea')!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true })));
    assert.deepEqual(updates, []);
    await h.React.act(async () => document.querySelector('textarea')!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    assert.deepEqual(updates, ["中文补充"]);
    assert.equal(document.querySelector('textarea')?.value, "中文补充");
  } finally { await h.close(); }
});

test("队列编辑 Esc 回到输入框，不因失焦保存；离队时保留未发文字", async () => {
  const h = await harness();
  try {
    const { QueuedMessages } = await import("../src/desktop/renderer/src/components/composer/QueuedMessages.js");
    const updates: string[] = [];
    const show = (present: boolean) => h.render(h.React.createElement("div", {}, h.React.createElement("textarea", { id: "draft" }), h.React.createElement(QueuedMessages, {
      messages: present ? [{ messageId: "m", content: "原消息", attachmentCount: 0 }] : [], running: true,
      onRemove: async () => {}, onMove: async () => {}, onSteer: async () => {}, onSendNow: async () => {}, onError() {},
      onUpdate: async (_id, content) => { updates.push(content); }, onReturnToDraft: () => document.querySelector<HTMLElement>("#draft")!.focus()
    })));
    const selector = 'textarea[aria-label="编辑待发送消息"]';
    await show(true); await h.click(".biny-queued-message-content"); await h.input(selector, "取消的修改");
    await h.React.act(() => { document.querySelector(selector)!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    assert.deepEqual(updates, []);
    assert.equal(document.activeElement?.id, "draft");
    await h.click(".biny-queued-message-content"); await h.input(selector, "保留我的改动"); await show(false);
    assert.equal(document.querySelector<HTMLTextAreaElement>('[aria-label="未发送的修改"]')?.value, "保留我的改动");
    assert.deepEqual(updates, []);
  } finally { await h.close(); }
});

test("聊天草稿在切项目、切会话和取消历史编辑后保留，默认能力更新不清空输入", async () => {
  const h = await harness();
  try {
    const { Composer } = await import("../src/desktop/renderer/src/components/Composer.js");
    const drafts = new Map();
    const reference = h.React.createRef<import("../src/desktop/renderer/src/components/Composer.js").ComposerHandle>();
    const noop = async () => {};
    const props = { ref: reference, models: [], memoryState: "enabled" as const, memoryToggleBusy: false, memoryToggleDisabled: false,
      running: false, runtimeBusy: false, queuedMessages: [], sessionWriterConflict: false, modelSetupRequired: false,
      focusToken: 0, capabilityDefaults: { tools: "auto" as const, skills: "auto" as const }, skills: [], toolCatalog: [],
      onSend: noop, onMutateQueuedMessage: noop, onResume: noop, onSubmitEdit: noop, onCancelEdit() {}, onSlashCommand: noop,
      onStop: noop, onToggleMemory: noop, onSwitchModel: noop, onSaveAttachment: async () => { throw new Error("unused"); }, onWarning() {}, onSubmitError() {}, drafts };
    const render = async (scope: string, editingMessage?: { nonce: number; value: string }, tools: "auto" | "all" = "auto", extra: Partial<React.ComponentProps<typeof Composer>> = {}) => {
      const projectId = scope.split(":")[0]!;
      await h.render(h.React.createElement(Composer, { ...props, ...extra, key: scope, draftKey: scope, editingMessage,
        capabilityDefaults: { tools, skills: "auto" }, project: { id: projectId, name: projectId, path: `/tmp/${projectId}`, dirty: false, missing: false, pinned: false, addedAt: "", lastOpenedAt: "" } }));
    };
    await render("p:a");
    await h.React.act(() => reference.current!.appendText("尚未发送"));
    await render("q:b");
    assert.equal(document.querySelector('textarea')?.value, "");
    await render("p:a");
    assert.equal(document.querySelector('textarea')?.value, "尚未发送 ");
    await render("p:a", undefined, "all");
    assert.equal(document.querySelector('textarea')?.value, "尚未发送 ");
    await render("p:a", { nonce: 1, value: "历史消息" }, "all");
    assert.equal(document.querySelector('textarea')?.value, "历史消息");
    await h.click('[aria-label="取消编辑"]');
    await render("p:a", undefined, "all");
    assert.equal(document.querySelector('textarea')?.value, "尚未发送 ");
    await render("p:b");
    assert.equal(document.querySelector('textarea')?.value, "", "同项目不同会话不能串草稿");
    await render("p:a");
    assert.equal(document.querySelector('textarea')?.value, "尚未发送 ");

    let rejectSend!: (error: Error) => void;
    const send = new Promise<void>((_resolve, reject) => { rejectSend = reject; });
    let delivery: string | undefined;
    let errors = 0;
    await render("p:a", undefined, "auto", { running: true, onSend: async (_text, _files, mode) => { delivery = mode; await send; }, onSubmitError() { errors++; } });
    const editor = document.querySelector('textarea')!;
    const press = (init: KeyboardEventInit) => h.React.act(async () => { editor.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ctrlKey: true, ...init })); });
    await press({ isComposing: true });
    assert.equal(delivery, undefined);
    await press({});
    assert.equal(delivery, "steer", "插话直接提交 steering，不经过队列编辑");
    await render("q:b");
    await h.React.act(() => reference.current!.appendText("另一个项目"));
    await h.React.act(async () => rejectSend(new Error("offline")));
    assert.equal(document.querySelector('textarea')?.value, "另一个项目 ");
    assert.equal(errors, 0, "旧会话失败不能污染当前会话的错误提示");
    await render("p:a");
    assert.equal(document.querySelector('textarea')?.value, "尚未发送 ", "发送失败回填所属草稿");

    let finishUpload!: (file: { name: string; path: string; mimeType: string; size: number }) => void;
    const upload = new Promise<{ name: string; path: string; mimeType: string; size: number }>(resolve => { finishUpload = resolve; });
    await render("p:a", undefined, "auto", { onSaveAttachment: async () => await upload });
    await h.React.act(async () => {
      const fileInput = document.querySelector('input[type="file"]')!;
      Object.defineProperty(fileInput, "files", { configurable: true, value: [new h.dom.window.File(["file"], "notes.txt", { type: "text/plain" })] });
      fileInput.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    });
    assert.ok(document.querySelector('[aria-label="正在添加"]'));
    await render("q:b");
    await render("p:a");
    assert.ok(document.querySelector('[aria-label="正在添加"]'), "上传中切回保留等待状态");
    await h.React.act(async () => finishUpload({ name: "notes.txt", path: "/tmp/p/notes.txt", mimeType: "text/plain", size: 4 }));
    assert.ok(document.querySelector('[aria-label="移除 notes.txt"]'));
    await render("q:b");
    assert.equal(document.querySelector('[aria-label="待发送附件"]'), null);
    await render("p:a");
    assert.ok(document.querySelector('[aria-label="移除 notes.txt"]'));
    await render("p:a", { nonce: 2, value: "历史" });
    assert.equal(document.querySelector('[aria-label="待发送附件"]'), null, "编辑历史不混入原草稿附件");
    await h.click('[aria-label="取消编辑"]');
    await render("p:a");
    assert.ok(document.querySelector('[aria-label="移除 notes.txt"]'));
  } finally { await h.close(); }
});

test("设置页面直接导航，通用保留外观和字体并移除配色管理", async () => {
  const h = await harness();
  try {
    const { SettingsOverlay } = await import("../src/desktop/renderer/src/components/settings/SettingsOverlay.js");
    const props = { open: true, version: "test", projects: [], themePreference: "system", fontPreference: { family: "system", size: 14 }, sessionRunning: false,
      onNotify() {}, onThemePreference() {}, onFontPreference() {}, onSettingsCommitted() {}, onClose() {} };
    await h.render(h.React.createElement(SettingsOverlay, props as unknown as React.ComponentProps<typeof SettingsOverlay>));
    assert.ok(document.querySelector('#appearance-theme'), '通用页可直接修改明暗主题');
    assert.ok(document.querySelector('#appearance-font-family'), '通用页可直接修改字体');
    assert.ok(document.querySelector('#appearance-font-size'), '通用页可直接修改字号');
    assert.equal(document.querySelector('[data-settings-tab="用户界面"]'), null, '合并后不再提供独立的用户界面入口');
    const pages = [["通用", "通用"], ["模型", "模型供应商"], ["聊天", "聊天偏好"], ["Token 节省", "Token 节省"], ["记忆", "记忆"], ["个人助手", "个人助手"], ["定时任务", "定时任务"], ["技能", "技能"], ["MCP 服务器", "MCP 服务器"], ["插件", "插件"], ["网络搜索", "网络搜索"], ["浏览器", "浏览器"], ["远程访问", "远程访问"], ["Appshots", "Appshots"], ["Computer Use", "Computer Use"], ["隐私脱敏", "隐私脱敏"], ["Computer History", "Computer History"], ["导入", "导入"], ["关于", "关于"]];
    assert.deepEqual([...document.querySelectorAll('.settings-nav-list button')].map(node => node.textContent), pages.map(page => page[1]));
    assert.equal(document.querySelectorAll('.settings-nav-group').length, 0);
    assert.equal(document.querySelectorAll('.settings-titlebar p, .settings-save-hint').length, 0);
    assert.equal(document.querySelector('.settings-footer-actions button')?.textContent, "关闭");
    assert.equal(document.querySelector('.settings-save-button')?.textContent, "保存");
    assert.equal(document.querySelector<HTMLButtonElement>('.settings-save-button')?.disabled, true);
    for (const [route, label] of pages) {
      await h.render(h.React.createElement(SettingsOverlay, { ...props, targetTab: route } as unknown as React.ComponentProps<typeof SettingsOverlay>));
      assert.equal(document.querySelector('.settings-nav-list [aria-current="page"]')?.textContent, label, route);
      assert.equal(document.querySelector('.settings-titlebar h2')?.textContent, label, route);
      assert.equal(document.querySelector('.settings-subnav'), null, route);
      if (route === "Token 节省") assert.ok(document.querySelector('.tool-optimization-page'), "统计页面应正常加载");
      if (route === "个人助手") assert.match(document.querySelector("#personal-assistant")?.textContent ?? "", /主动问候/u, "个人助手页提供主动问候开关");
    }
    await h.render(h.React.createElement(SettingsOverlay, { ...props, targetTab: "配色" } as unknown as React.ComponentProps<typeof SettingsOverlay>));
    assert.equal(document.querySelector('.settings-titlebar h2')?.textContent, "通用");
    const search = document.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')!;
    await h.React.act(async () => {
      Object.getOwnPropertyDescriptor(h.dom.window.HTMLInputElement.prototype, "value")!.set!.call(search, "Longhorn");
      search.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
    });
    assert.equal(document.querySelector('[aria-label="设置搜索结果"] button'), null);
    assert.equal(document.querySelector('[data-settings-tab="配色"]'), null);
  } finally { await h.close(); }
});

test("移除无实际删除能力的入口和重复文件入口", async () => {
  const { readFile } = await import("node:fs/promises");
  const workspace = await readFile(new URL("../src/desktop/renderer/src/components/Workspace.tsx", import.meta.url), "utf8");
  const messages = await readFile(new URL("../src/desktop/renderer/src/components/MessageTimeline.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(workspace, /WorkspaceFilesButton/u);
  assert.doesNotMatch(messages, /删除消息|onDeleteUserMessage/u);
});

test("侧栏设置只请求打开，不把鼠标事件作为目标分页", async () => {
  const h = await harness();
  try {
    const { Sidebar } = await import("../src/desktop/renderer/src/components/Sidebar.js");
    let opened = 0;
    let target: unknown = "not-opened";
    await h.render(h.React.createElement(Sidebar, { projects: [], sessions: [], layout: { mode: "expanded", contentWidth: 260 },
      peekDrawerHandlers: {}, peekTriggerHandlers: {}, resizeHandlers: {},
      onSettings: (tab?: import("../src/desktop/renderer/src/components/settings/SettingsOverlay.js").SettingsTab) => { opened++; target = tab; }
    } as unknown as React.ComponentProps<typeof Sidebar>));
    await h.click('[aria-label="设置"]');
    assert.equal(opened, 1);
    assert.equal(typeof target, "undefined", "侧栏设置入口不能把 DOM 事件存入目标分页状态");
  } finally { await h.close(); }
});

test("项目排序只提供有区别的手动排序与最近打开", async () => {
  const h = await harness();
  try {
    const { Sidebar } = await import("../src/desktop/renderer/src/components/Sidebar.js");
    await h.render(h.React.createElement(Sidebar, { projects: [], sessions: [], layout: { mode: "expanded", contentWidth: 260 },
      peekDrawerHandlers: {}, peekTriggerHandlers: {}, resizeHandlers: {},
    } as unknown as React.ComponentProps<typeof Sidebar>));
    await h.click('[aria-label="项目排序"]');
    assert.deepEqual([...document.querySelectorAll('[aria-label="项目排序菜单"] [role="menuitemradio"]')].map(node => node.textContent), ["最近打开", "手动排序"]);
  } finally { await h.close(); }
});

test("项目行显示根会话数，有未加载分页时带 +", async () => {
  const h = await harness();
  try {
    const { Sidebar } = await import("../src/desktop/renderer/src/components/Sidebar.js");
    const project = { id: "p", path: "/synthetic/p", name: "biny", dirty: false, missing: false, pinned: false, addedAt: "2026-10-01T00:00:00Z", lastOpenedAt: "2026-10-01T00:00:00Z" };
    const row = (id: string, parentSessionId?: string): DesktopSessionSummary => ({ id, projectId: "p", fileName: `${id}.jsonl`, title: id,
      firstUserMessage: "", lastAssistantMessage: "", eventCount: 1, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z",
      pinned: false, status: "completed", parentSessionId, hasChildren: id === "r0" });
    // 6 个根会话 + 1 个已加载的子会话：子会话不计入数量，也不占折叠名额。
    const sessions = [row("r0"), row("child", "r0"), row("r1"), row("r2"), row("r3"), row("r4"), row("r5")];
    const props = { projects: [project], sessions, activeProjectId: "p", layout: { mode: "expanded", contentWidth: 260 },
      peekDrawerHandlers: {}, peekTriggerHandlers: {}, resizeHandlers: {} } as unknown as React.ComponentProps<typeof Sidebar>;
    await h.render(h.React.createElement(Sidebar, props));
    assert.equal(document.querySelector(".biny-project-row-count")?.textContent, "6");
    assert.equal(document.querySelector(".biny-project-group .biny-sidebar-session-expand")?.textContent, "显示全部 · 还有 1 条");
    await h.render(h.React.createElement(Sidebar, { ...props, onLoadProjectSessions: async () => undefined,
      sessionRootPages: new Map([["p", { initialized: true, nextCursor: "next", loading: false }]]) }));
    assert.equal(document.querySelector(".biny-project-row-count")?.textContent, "6+");
  } finally { await h.close(); }
});

test("侧栏跨行悬停复用会话内容，选择、更新、展开与删除仍响应", async () => {
  const h = await harness();
  const originalFrame = h.dom.window.requestAnimationFrame.bind(h.dom.window);
  const originalCancelFrame = h.dom.window.cancelAnimationFrame.bind(h.dom.window);
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  let frameTime = 0;
  h.dom.window.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  h.dom.window.cancelAnimationFrame = id => { frames.delete(id); };
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: h.dom.window.requestAnimationFrame });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: h.dom.window.cancelAnimationFrame });
  const frame = async () => { await h.React.act(async () => {
    const pending = [...frames.values()]; frames.clear();
    pending.forEach(callback => callback(frameTime += 16));
  }); };
  Object.defineProperties(h.dom.window.HTMLElement.prototype, {
    offsetWidth: { configurable: true, get() { return 260; } },
    offsetHeight: { configurable: true, get() { return this.classList.contains("biny-sidebar-session-list") ? this.querySelectorAll(".biny-sidebar-session-tree-row").length * 30 : 30; } },
    offsetTop: { configurable: true, get() {
      const rows = this.closest(".biny-sidebar-session-list")?.querySelectorAll(".biny-sidebar-session-tree-row");
      return rows ? [...rows].indexOf(this) * 30 : 0;
    } }
  });
  h.dom.window.HTMLElement.prototype.getBoundingClientRect = function () { return new h.dom.window.DOMRect(0, 0, 260, this.offsetHeight); };
  let timestampReads = 0;
  const sessions: DesktopSessionSummary[] = Array.from({ length: 80 }, (_, index) => ({
    id: `session-${index}`, projectId: "project", fileName: `session-${index}.jsonl`, title: `会话 ${index}`,
    firstUserMessage: "", lastAssistantMessage: "", eventCount: 2, createdAt: "2026-10-01T00:00:00Z",
    get updatedAt() { timestampReads++; return "2026-11-01T00:00:00Z"; }, pinned: false, status: "completed"
  }));
  const selected: string[] = [];
  const deleted: string[] = [];
  const loaded: string[] = [];
  try {
    const { Sidebar } = await import("../src/desktop/renderer/src/components/Sidebar.js");
    const props = { projects: [], sessions, layout: { mode: "expanded", contentWidth: 260 },
      peekDrawerHandlers: {}, peekTriggerHandlers: {}, resizeHandlers: {},
      onSelectSession: (_projectId: string, sessionId: string) => { selected.push(sessionId); },
      onLoadSessionChildren: async (_projectId: string, sessionId: string) => {
        loaded.push(sessionId); return { projectId: "project", parentSessionId: sessionId, revision: "1", sessions: [] };
      },
      onDeleteSessions: async (rows: DesktopSessionSummary[], _confirm: boolean, onStarted: () => void) => {
        deleted.push(...rows.map(row => row.id)); onStarted();
        return { cancelled: false, deleted: rows.map(row => ({ projectId: row.projectId, sessionId: row.id })), failures: [] };
      }
    } as unknown as React.ComponentProps<typeof Sidebar>;
    await h.render(h.React.createElement(Sidebar, props));
    await h.click(".biny-sidebar-session-expand");
    await frame();
    await frame();
    assert.equal(document.querySelectorAll(".biny-sidebar-session-tree-row").length, 80);
    const list = document.querySelector<HTMLElement>(".biny-sidebar-session-list")!;
    timestampReads = 0;
    for (const index of [0, 10, 20, 30, 40, 50, 60, 70]) {
      await h.React.act(async () => list.dispatchEvent(new h.dom.window.MouseEvent("mousemove", { bubbles: true, clientX: 40, clientY: index * 30 + 15 })));
      await frame();
    }
    // 侧栏悬停只由 CSS 提亮文字，不渲染跟随指针的背景块。
    assert.equal(list.querySelector(".biny-fluid-hover-highlight"), null);
    assert.equal(list.hasAttribute("data-fluid-hover-active-index"), false);
    assert.equal(timestampReads, 0, "指针移动不应重新读取或格式化 80 行会话时间");
    await h.React.act(async () => document.querySelectorAll<HTMLButtonElement>(".biny-sidebar-session-item")[10]!.click());
    assert.deepEqual(selected, ["session-10"]);
    const updatedSessions = sessions.map((session, index) => index === 0 ? { ...session, title: "更新后的会话", hasChildren: true } : session);
    updatedSessions.push({ ...sessions[1]!, id: "child", title: "子会话", parentSessionId: "session-0" });
    await h.render(h.React.createElement(Sidebar, { ...props, sessions: updatedSessions, selectedSessionId: "session-10" }));
    assert.equal(document.querySelector('[aria-current="page"]')?.textContent?.includes("会话 10"), true);
    assert.equal(document.querySelectorAll(".biny-sidebar-session-title")[0]?.textContent, "更新后的会话");
    await h.click('[aria-label="展开子会话"]');
    assert.deepEqual(loaded, ["session-0"]);
    assert.equal(document.querySelector(".biny-sidebar-session-children")?.getAttribute("aria-hidden"), "false");
    await h.click('[aria-label="收起子会话"]');
    assert.equal(document.querySelector(".biny-sidebar-session-children")?.getAttribute("aria-hidden"), "true");
    await h.click('[aria-label="删除 更新后的会话"]');
    await h.click('[aria-label="确认删除 更新后的会话"]');
    assert.deepEqual(deleted, ["session-0"]);
    await h.render(h.React.createElement(Sidebar, { ...props, sessions: updatedSessions.filter(session => !deleted.includes(session.id)), selectedSessionId: "session-10" }));
    assert.equal(Boolean(document.querySelector('[aria-label="删除 更新后的会话"]')), false);
  } finally {
    await h.React.act(async () => document.querySelector(".biny-sidebar-session-list")?.dispatchEvent(new h.dom.window.MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })));
    frames.clear();
    h.dom.window.requestAnimationFrame = originalFrame;
    h.dom.window.cancelAnimationFrame = originalCancelFrame;
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: originalFrame });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: originalCancelFrame });
    await h.close();
  }
});

test("侧栏菜单支持方向键和首尾导航，Escape 还原触发按钮；原排序用例只覆盖鼠标选择", async () => {
  const h = await harness();
  try {
    const { Sidebar } = await import("../src/desktop/renderer/src/components/Sidebar.js");
    await h.render(h.React.createElement(Sidebar, { projects: [], sessions: [], layout: { mode: "expanded", contentWidth: 260 },
      peekDrawerHandlers: {}, peekTriggerHandlers: {}, resizeHandlers: {},
    } as unknown as React.ComponentProps<typeof Sidebar>));
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="项目排序"]')!;
    trigger.focus();
    await h.click('[aria-label="项目排序"]');
    await h.React.act(async () => await new Promise<void>(resolve => h.dom.window.requestAnimationFrame(() => resolve())));
    const items = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="项目排序菜单"] [role="menuitemradio"]')];
    assert.ok(document.activeElement === items[0], "打开菜单应将焦点交给首个操作");
    const press = async (key: string, isComposing = false): Promise<void> => {
      await h.React.act(() => document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true })));
    };
    await press("ArrowDown");
    assert.ok(document.activeElement === items[1]);
    await press("ArrowDown");
    assert.ok(document.activeElement === items[0]);
    await press("End");
    assert.ok(document.activeElement === items[1]);
    await press("Home");
    assert.ok(document.activeElement === items[0]);
    await press("Escape", true);
    assert.ok(document.activeElement === items[0], "中文输入法取消候选不能关闭菜单");
    await press("Escape");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.ok(document.activeElement === trigger, `关闭后焦点应返回项目排序，当前为 ${document.activeElement?.outerHTML.slice(0, 160)}`);
  } finally { await h.close(); }
});

test("模型面板打开即聚焦搜索，方向键在搜索与模型间移动，Escape 关闭后恢复焦点", async () => {
  const h = await harness();
  const anchor = document.createElement("button");
  anchor.textContent = "选择模型";
  document.body.append(anchor);
  Object.defineProperty(h.dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 340 });
  anchor.focus();
  try {
    const { ModelPickerMenu } = await import("../src/desktop/renderer/src/components/composer/ModelPickerMenu.js");
    function PickerExample(): React.ReactNode {
      const [open, setOpen] = h.React.useState(true);
      return h.React.createElement(ModelPickerMenu, { anchorRef: { current: anchor }, currentAlias: "first", open,
        onClose: () => setOpen(false), onSelectModel() {},
        models: [{ alias: "first", displayName: "快速模型", model: "first-model" }, { alias: "second", displayName: "备用模型", model: "second-model" }]
          .map(model => ({ ...model, provider: "local", providerType: "openai-compatible", available: true, efforts: [], thinkingLevelMap: {}, defaultThinking: "off" })) } as unknown as Parameters<typeof ModelPickerMenu>[0]);
    }
    await h.render(h.React.createElement(PickerExample));
    const search = document.querySelector<HTMLInputElement>('[aria-label="搜索模型"]')!;
    assert.ok(document.activeElement === search, "打开面板直接聚焦搜索框，不再经过一级入口");
    const panel = document.querySelector<HTMLElement>(".model-picker-panel")!;
    assert.deepEqual([panel.style.position, panel.style.bottom, panel.style.right], ["fixed", "auto", "auto"]);
    const press = async (key: string): Promise<void> => { await h.React.act(() => document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))); };
    const options = [...document.querySelectorAll<HTMLElement>('[aria-label="选择模型"] [role="menuitemradio"]')];
    assert.equal(options.length, 2);
    await press("ArrowDown");
    assert.ok(document.activeElement === options[0]);
    await press("ArrowDown");
    assert.ok(document.activeElement === options[1]);
    await press("ArrowUp");
    await press("ArrowUp");
    assert.ok(document.activeElement === search, "从第一项向上回到搜索框");
    assert.equal(document.querySelector('[aria-label="选择推理强度"]'), null, "推理强度不在模型面板内");
    await press("Escape");
    assert.ok(document.activeElement === anchor, "关闭后焦点回到触发器");
  } finally { anchor.remove(); await h.close(); }
});

test("聊天模型面板分两层显示名称、能力与模型 ID，保留显示名搜索，面板退场期间不可操作且快速重开可继续选择", async context => {
  const h = await harness();
  const anchor = document.createElement("button");
  document.body.append(anchor);
  Object.defineProperty(h.dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 340 });
  h.dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  document.documentElement.style.setProperty("--dropdown-close-dur", "180ms");
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  h.dom.window.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  h.dom.window.cancelAnimationFrame = id => { frames.delete(id); };
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: h.dom.window.requestAnimationFrame });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: h.dom.window.cancelAnimationFrame });
  const frame = async () => { await h.React.act(async () => {
    const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(0));
  }); };
  const chosen: string[] = [];
  const search = async (value: string) => { await h.React.act(async () => {
    const input = document.querySelector<HTMLInputElement>('[aria-label="搜索模型"]')!;
    Object.getOwnPropertyDescriptor(h.dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
  }); };
  try {
    const { ModelPickerMenu } = await import("../src/desktop/renderer/src/components/composer/ModelPickerMenu.js");
    let reopen = (): void => {};
    function Example(): React.ReactNode {
      const [open, setOpen] = h.React.useState(true);
      reopen = () => setOpen(true);
      return h.React.createElement(ModelPickerMenu, { anchorRef: { current: anchor }, open, currentAlias: "first",
        onClose: () => setOpen(false),
        onSelectModel: alias => { chosen.push(alias); setOpen(false); },
        models: [{ alias: "first", displayName: "快速模型", model: "first-model", contextWindow: 1_000_000, capabilities: { vision: true } },
          { alias: "second", displayName: "备用模型", model: "second-model", supportsTools: false }].map(model => ({ ...model,
          provider: "local", providerType: "openai-compatible", available: true, efforts: [], thinkingLevelMap: {}, defaultThinking: "off" }))
      } as unknown as Parameters<typeof ModelPickerMenu>[0]);
    }
    await h.render(h.React.createElement(Example));
    await frame();
    assert.deepEqual([...document.querySelectorAll('.model-picker-option-name strong')].map(node => node.textContent), ["快速模型", "备用模型"]);
    // 行首是选中勾；上层显示名，下层左侧能力徽标（固定顺序、只列具备的能力）、右侧模型 ID。
    const [firstRow, secondRow] = [...document.querySelectorAll<HTMLElement>('.model-picker-option')];
    assert.deepEqual([...firstRow!.children].map(node => node.className), ["model-picker-option-check", "model-picker-option-body"]);
    assert.ok(firstRow!.querySelector(".model-picker-option-check svg"), "当前模型在行首打勾");
    assert.equal(secondRow!.querySelector(".model-picker-option-check svg"), null);
    const firstMeta = firstRow!.querySelector(".model-picker-option-meta")!;
    assert.deepEqual([...firstMeta.children].map(node => node.className), ["model-capability-badges", "model-picker-option-id"]);
    assert.deepEqual([...firstMeta.querySelectorAll(".model-capability-badge")].map(node => [node.getAttribute("data-capability"), node.getAttribute("aria-label")]),
      [["vision", "图片输入"], ["tools", "工具调用"]]);
    assert.equal(firstMeta.querySelector(".model-capability-context")?.textContent, "1M");
    assert.equal(firstMeta.querySelector(".model-picker-option-id")?.textContent, "first-model");
    assert.deepEqual([...secondRow!.querySelector(".model-picker-option-meta")!.children].map(node => node.className), ["model-picker-option-id"],
      "不支持工具且无已知窗口时不占徽标位");
    assert.match(firstRow!.querySelector<HTMLElement>(".model-picker-option-name")!.title, / · first-model · 快速模型$/u);
    assert.equal(firstRow!.title, "", "行本身不挂原生提示，避免和徽标说明叠在一起");
    await search("备用");
    assert.equal(document.querySelectorAll('.model-picker-option').length, 1);
    await h.React.act(async () => document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    const panel = document.querySelector('[aria-label="选择模型"]');
    assert.ok(panel, "面板保留节点完成退场");
    assert.ok(panel.hasAttribute("inert"));
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="搜索模型"]')?.value, "备用", "退场期间保留当前搜索结果");
    await h.React.act(async () => context.mock.timers.tick(90));
    await h.React.act(async () => reopen());
    await frame();
    await h.React.act(async () => context.mock.timers.tick(180));
    assert.equal(document.querySelector('[aria-label="选择模型"]'), panel, "快速重开取消旧退场，复用同一面板");
    assert.equal(panel.hasAttribute("inert"), false);
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="搜索模型"]')?.value, "");
    await search("备用");
    await h.React.act(async () => document.querySelector('[aria-label="搜索模型"]')!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    assert.deepEqual(chosen, ["second"]);
    assert.ok(panel.hasAttribute("inert"));
    await h.click('.model-picker-option');
    assert.deepEqual(chosen, ["second"], "退场中的面板不响应点击");
    await h.React.act(async () => context.mock.timers.tick(180));
    assert.equal(document.querySelector('[aria-label="选择模型"]'), null);
  } finally { anchor.remove(); await h.close(); context.mock.timers.reset(); }
});

test("模型面板只在组头标品牌：混合分组保留服务商标识且模型行不标品牌，单一家族的自定义连接用家族图标作组头；组头可折叠，搜索时忽略折叠", async () => {
  const h = await harness();
  const anchor = document.createElement("button");
  document.body.append(anchor);
  Object.defineProperty(h.dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 320 });
  try {
    const { ModelPickerMenu } = await import("../src/desktop/renderer/src/components/composer/ModelPickerMenu.js");
    const { loadProviderIconData } = await import("../src/desktop/renderer/src/components/ProviderIconData.js");
    const { PROVIDER_ICON_DATA } = await import("../src/desktop/renderer/src/assets/provider-icon-data.js");
    const connection = (provider: string, baseUrl: string, model: string) => ({ alias: `${provider}-${model}`, displayName: model, model, provider, baseUrl,
      providerType: "openai-compatible", available: true, efforts: [], thinkingLevelMap: {}, defaultThinking: "off" });
    const models = [
      connection("relay", "https://relay.example/v1", "deepseek-v4.1-flash"),
      connection("relay", "https://relay.example/v1", "claude-sonnet-4-5"),
      connection("relay", "https://relay.example/v1", "my-local-model"),
      connection("gateway", "https://gateway.example/v1", "deepseek-chat"),
      connection("gateway", "https://gateway.example/v1", "deepseek-reasoner")
    ];
    await h.render(h.React.createElement(ModelPickerMenu, { anchorRef: { current: anchor }, open: true, currentAlias: "relay-deepseek-v4.1-flash", models,
      onClose() {}, onSelectModel() {} } as unknown as Parameters<typeof ModelPickerMenu>[0]));
    await h.React.act(async () => { await loadProviderIconData(); });
    const groups = [...document.querySelectorAll<HTMLElement>(".model-picker-group")];
    assert.equal(groups.length, 2);
    // 中转站混有 DeepSeek、Claude 和认不出的模型：模型行不标品牌，两层文字紧跟选中勾。
    const relayRows = [...groups[0]!.querySelectorAll<HTMLElement>(".model-picker-option")];
    assert.deepEqual(relayRows.map(row => [...row.children].map(node => node.className)),
      Array(3).fill(["model-picker-option-check", "model-picker-option-body"]));
    assert.equal(document.querySelectorAll(".model-picker-option .provider-logo").length, 0);
    const relayHeadingMark = groups[0]!.querySelector(".model-picker-group-brand svg");
    assert.ok(relayHeadingMark);
    assert.notEqual(relayHeadingMark.innerHTML, PROVIDER_ICON_DATA.DeepSeek!.body, "混合分组的组头保留服务商标识");
    // 只有 DeepSeek 的自定义网关：组头换成 DeepSeek 标识。
    assert.equal(groups[1]!.querySelector(".model-picker-group-brand svg")?.innerHTML, PROVIDER_ICON_DATA.DeepSeek!.body);
    // 显示名与模型 ID 相同时不重复显示 ID。
    assert.equal(document.querySelector(".model-picker-option-id"), null);

    const optionNames = () => [...document.querySelectorAll(".model-picker-option-name strong")].map(node => node.textContent);
    const gatewayHeading = groups[1]!.querySelector<HTMLButtonElement>(".model-picker-group-heading")!;
    assert.equal(gatewayHeading.getAttribute("aria-expanded"), "true");
    await h.React.act(async () => gatewayHeading.click());
    assert.equal(gatewayHeading.getAttribute("aria-expanded"), "false");
    assert.deepEqual(optionNames(), ["deepseek-v4.1-flash", "claude-sonnet-4-5", "my-local-model"], "折叠的组只留组头");
    await h.React.act(async () => {
      const input = document.querySelector<HTMLInputElement>('[aria-label="搜索模型"]')!;
      Object.getOwnPropertyDescriptor(h.dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "reasoner");
      input.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
    });
    assert.deepEqual(optionNames(), ["deepseek-reasoner"], "搜索结果不受折叠影响");
  } finally { anchor.remove(); await h.close(); }
});

test("推理强度单独成列：悬停触发器展开且不抢输入焦点，离开后收起；点击打开时焦点落在当前档位，Escape 关闭后回到触发器", async context => {
  const h = await harness();
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const input = document.createElement("textarea");
  document.body.append(input);
  input.focus();
  Object.defineProperty(h.dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 168 });
  try {
    const { ThinkingPickerMenu } = await import("../src/desktop/renderer/src/components/composer/ThinkingPickerMenu.js");
    const { useHoverMenu } = await import("../src/desktop/renderer/src/components/composer/useHoverMenu.js");
    const selected: string[] = [];
    function Example(): React.ReactNode {
      const anchorRef = h.React.useRef<HTMLDivElement>(null);
      const [state, setState] = h.React.useState({ open: false, focus: false });
      const hover = useHoverMenu(open => setState(current => ({ open, focus: open && current.focus })), true);
      return h.React.createElement("div", { className: "thinking-anchor", onPointerEnter: hover.onPointerEnter, onPointerLeave: hover.onPointerLeave, ref: anchorRef },
        h.React.createElement("button", { "aria-expanded": state.open, className: "thinking-trigger", onClick: () => setState({ open: true, focus: true }), type: "button" }, "High"),
        h.React.createElement(ThinkingPickerMenu, { anchorRef, current: "high", focusOnOpen: state.focus, hover, levels: ["off", "low", "high"],
          onClose: () => setState({ open: false, focus: false }), onSelect: level => { selected.push(level); setState({ open: false, focus: false }); }, open: state.open }));
    }
    await h.render(h.React.createElement(Example));
    const anchor = document.querySelector<HTMLElement>(".thinking-anchor")!;
    const trigger = document.querySelector<HTMLButtonElement>(".thinking-trigger")!;
    const pointer = async (target: Element, type: "pointerover" | "pointerout", pointerType = "mouse") => {
      await h.React.act(async () => target.dispatchEvent(new h.dom.window.PointerEvent(type, { bubbles: true, pointerType })));
    };
    const menu = () => document.querySelector('[aria-label="选择推理强度"]');

    await pointer(trigger, "pointerover", "touch");
    await h.React.act(async () => context.mock.timers.tick(500));
    assert.equal(menu(), null, "触控不会悬停展开");

    await pointer(trigger, "pointerover");
    assert.equal(menu(), null, "短暂掠过不展开");
    await h.React.act(async () => context.mock.timers.tick(100));
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    const levels = [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    assert.deepEqual(levels.map(node => node.textContent), ["Off", "Low", "High"]);
    assert.deepEqual(levels.map(node => node.getAttribute("aria-checked")), ["false", "false", "true"]);
    assert.ok(document.activeElement === input, "悬停展开不抢输入框焦点");

    // 指针从触发器移进面板：先离开再进入，面板保持打开。
    const panel = menu()!.parentElement!;
    await pointer(anchor, "pointerout");
    await pointer(panel, "pointerover");
    await h.React.act(async () => context.mock.timers.tick(500));
    assert.equal(trigger.getAttribute("aria-expanded"), "true", "移进面板保持展开");
    await pointer(panel, "pointerout");
    await h.React.act(async () => context.mock.timers.tick(500));
    assert.equal(trigger.getAttribute("aria-expanded"), "false", "离开两者后收起");

    await h.React.act(async () => trigger.click());
    await h.React.act(async () => context.mock.timers.tick(500));
    const reopened = [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    assert.ok(document.activeElement === reopened[2], "点击打开时焦点落在当前档位");
    const press = async (key: string) => { await h.React.act(async () => document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))); };
    await press("ArrowDown");
    assert.ok(document.activeElement === reopened[0], "方向键循环移动");
    await press("Escape");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.ok(document.activeElement === trigger, "Escape 关闭后焦点回到触发器");

    await h.React.act(async () => trigger.click());
    await h.React.act(async () => context.mock.timers.tick(500));
    await h.React.act(async () => menu()!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[1]!.click());
    assert.deepEqual(selected, ["low"]);
  } finally { input.remove(); await h.close(); context.mock.timers.reset(); }
});
