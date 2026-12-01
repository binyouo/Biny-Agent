/** 设置操作契约使用 IPC fake；颜色、尺寸和原生控件体验由用户人工验收。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { PROVIDER_ICON_DATA } from "../src/desktop/renderer/src/assets/provider-icon-data.js";
import { providerCatalog } from "../src/desktop/renderer/src/providerCatalog.js";
import { loadProviderIconData } from "../src/desktop/renderer/src/components/ProviderIconData.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defaultConfig } from "../src/config/schema.js";
import { loadConfigFile, saveConfigFile } from "../src/config/loader.js";
import { DesktopConfigStore } from "../src/desktop/electron/main/DesktopConfigStore.js";
import { settingsSaveInputSchema } from "../src/desktop/electron/main/settingsSaveInputSchema.js";
import type { DesktopAppearanceSnapshot } from "../src/desktop/protocol.js";
import type { DesktopSettingsSaveInput, DesktopSettingsSnapshot, DesktopSkillCatalogEntry, DesktopSkillCatalogSnapshot, DesktopWorkspaceSnapshot } from "../src/desktop/protocol.js";
import type { ApplicationImportSnapshot } from "../src/imports/types.js";

function snapshot(): DesktopSettingsSnapshot {
  const config = structuredClone(defaultConfig);
  return {
    projectId: "project", hasRunningTasks: false, preferenceRevision: 1, configRevision: "config:1",
    themePreference: "system", fontPreference: { family: "system", size: 14 },
    activity: { ...config.activity, outputDirectory: "/tmp/settings-test" }, identity: config.identity,
    memory: config.context.memory, compaction: config.context.compaction, chatParams: config.chat, toolExecutionMode: config.agent.toolExecutionMode,
    subagent: { enabled: false, runtime: "builtin" }, externalSubagentBlockers: [],
    permission: config.permission, webSearch: config.web.search,
    models: { configured: [], connections: [], embeddingModels: [], defaultModel: "default", thinking: "off", modelProfiles: {} },
    skills: { projectId: "project", projectKey: "project", globalDefaults: {}, projectOverrides: {}, activations: [] }
  };
}

async function harness(api: Record<string, unknown> = {}) {
  const imports = registerHooks({ load(url, context, next) {
    if (/\.(svg|png)$/u.test(url)) return { format: "module", source: 'export default "asset";', shortCircuit: true };
    return url.endsWith(".css") ? { format: "module", source: "export {};", shortCircuit: true } : next(url, context);
  } });
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "https://desktop.local", pretendToBeVisual: true });
  const React = await import("react");
  const confirmations: string[] = [];
  dom.window.confirm = message => { confirmations.push(message ?? ""); return false; };
  Object.assign(dom.window, {
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    biny: { updateSettingsDraftState: async () => {}, releaseSettingsCredentials: async () => {}, previewAppearance: async () => {},
      settingsSnapshot: async () => snapshot(), onActivityEvent: () => () => {}, activitySnapshot: async () => { throw new Error("offline"); },
      activityPermissions: async () => { throw new Error("offline"); },
      // 快速对话现在挂在通用页里，任何一次渲染设置外壳都会读它 —— 所以默认就要有桩。
      quickChatSettings: async () => ({ autoHideOnBlur: true, injectScreenContext: false, clickThrough: false }),
      setQuickChatSettings: async (value: unknown) => value, ...api }
  });
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  dom.window.scrollTo = () => {};
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, React,
    HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, Element: dom.window.Element,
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
    const element = document.querySelector<HTMLElement>(selector);
    assert.ok(element, selector);
    await React.act(async () => element.click());
  };
  const input = async (selector: string, value: string) => {
    const element = document.querySelector<HTMLInputElement>(selector);
    assert.ok(element, selector);
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  };
  const overlay = async (extra: Record<string, unknown> = {}, appearance?: DesktopAppearanceSnapshot) => {
    const { SettingsOverlay } = await import("../src/desktop/renderer/src/components/settings/SettingsOverlay.js");
    const props = { open: true, version: "test", projects: [], workspace: { project: { id: "project", name: "Project" }, models: [], connections: [] },
      themePreference: "system", fontPreference: { family: "system", size: 14 }, sessionRunning: false,
      onNotify() {}, onThemePreference() {}, onFontPreference() {}, onSettingsCommitted() {}, onClose() {}, ...extra };
    const node = React.createElement(SettingsOverlay, props as unknown as React.ComponentProps<typeof SettingsOverlay>);
    if (appearance) {
      const { AppearanceProvider } = await import("../src/desktop/renderer/src/AppearanceProvider.js");
      await render(React.createElement(AppearanceProvider, { snapshot: appearance, children: node }));
    } else await render(node);
  };
  return { React, dom, confirmations, render, click, input, overlay, async close() {
    await React.act(() => root.unmount()); dom.window.close(); imports.deregister();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  } };
}

test("打开和重开设置时聚焦页面标题，搜索仍可手动使用", async () => {
  const h = await harness();
  try {
    await h.overlay();
    const title = document.querySelector<HTMLElement>(".settings-titlebar h2")!;
    const search = document.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')!;
    assert.ok(document.activeElement === title, "打开时焦点应位于页面标题");
    search.focus();
    await h.input('[aria-label="搜索设置"]', "流式");
    assert.ok(document.activeElement === search, "输入搜索时应保留焦点");
    assert.match(document.querySelector('[aria-label="设置搜索结果"]')?.textContent ?? "", /聊天偏好/u);
    await h.overlay({ open: false });
    await h.overlay();
    assert.ok(document.activeElement === title, "重开时焦点应回到页面标题");
  } finally { await h.close(); }
});

test("设置导航搜索不重新读取内容区模型，跳转仍更新页面与焦点", async () => {
  let modelReads = 0;
  const models: DesktopWorkspaceSnapshot["models"] = [];
  const workspace = { project: { id: "project", name: "Project" }, connections: [],
    get models() { modelReads++; return models; } };
  const h = await harness();
  try {
    await h.overlay({ targetTab: "关于", workspace });
    modelReads = 0;
    for (const query of ["工", "工具", "工具审批"]) await h.input('[aria-label="搜索设置"]', query);
    assert.equal(document.querySelector('.settings-titlebar h2')?.textContent, "关于");
    assert.match(document.querySelector('[aria-label="设置搜索结果"]')?.textContent ?? "", /聊天偏好/u);
    assert.equal(modelReads, 0, "输入导航关键词不应使内容区重新读取模型目录");
    await h.click('[aria-label="设置搜索结果"] button');
    assert.equal(document.querySelector('.settings-titlebar h2')?.textContent, "聊天偏好");
    assert.equal(document.activeElement, document.querySelector('.settings-titlebar h2'));
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="搜索设置"]')?.value, "");
  } finally { await h.close(); }
});

test("设置详情优先聚焦可用输入而非关闭按钮，Escape 返回原入口；导航测试未覆盖详情焦点", async () => {
  const h = await harness();
  const host = document.createElement("div");
  document.body.append(host);
  try {
    const { SettingsDetailLayer } = await import("../src/desktop/renderer/src/components/settings/SettingsDetailLayer.js");
    const { SettingsDetailHostContext } = await import("../src/desktop/renderer/src/components/settings/SettingsDetailHostContext.js");
    function DetailExample(): React.ReactNode {
      const [open, setOpen] = h.React.useState(false);
      return h.React.createElement(SettingsDetailHostContext.Provider, { value: host },
        h.React.createElement("button", { id: "detail-trigger", onClick: () => setOpen(true) }, "编辑"),
        open ? h.React.createElement(SettingsDetailLayer, { onClose: () => setOpen(false), children:
          h.React.createElement("section", { role: "dialog", "aria-label": "编辑配置" },
            h.React.createElement("button", { onClick: () => setOpen(false) }, "关闭"),
            h.React.createElement("input", { disabled: true, "data-settings-detail-autofocus": true, "aria-label": "不可用字段" }),
            h.React.createElement("input", { "aria-label": "名称" }),
            h.React.createElement("input", { "data-settings-detail-autofocus": true, "aria-label": "服务地址" })
          )
        }) : null
      );
    }
    await h.render(h.React.createElement(DetailExample));
    document.querySelector<HTMLButtonElement>("#detail-trigger")!.focus();
    await h.click("#detail-trigger");
    assert.equal(document.activeElement?.getAttribute("aria-label"), "服务地址");
    await h.React.act(() => document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
    assert.equal(document.activeElement?.textContent, "关闭");
    await h.React.act(() => document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })));
    assert.equal(document.activeElement?.getAttribute("aria-label"), "服务地址");
    await h.React.act(() => document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(document.activeElement?.id, "detail-trigger");
  } finally { host.remove(); await h.close(); }
});

test("摘要配置不出现在设置导航和搜索中，旧页面目标回到通用", async () => {
  const h = await harness();
  try {
    await h.overlay({ targetTab: "数据" });
    assert.equal(document.querySelector(".settings-titlebar h2")?.textContent, "通用");
    assert.doesNotMatch(document.querySelector(".settings-nav-list")?.textContent ?? "", /对话摘要|数据/u);
    assert.equal(document.querySelector(".biny-thread-brief-settings"), null);
    await h.input('[aria-label="搜索设置"]', "对话摘要");
    assert.equal(document.querySelector('[aria-label="设置搜索结果"] button'), null);
    assert.match(document.querySelector('[role="status"]')?.textContent ?? "", /没有找到/u);
  } finally { await h.close(); }
});

test("外观分段选择支持原生单选语义，自定义字体与字号重置可用", async () => {
  const h = await harness();
  try {
    const { SettingsAppearance } = await import("../src/desktop/renderer/src/components/settings/SettingsAppearance.js");
    let theme = "";
    let font = { family: "Custom Font", size: 18 };
    await h.render(h.React.createElement(SettingsAppearance, { theme: "system", font, onThemeChange: value => { theme = value; }, onFontChange: value => { font = value; } }));
    assert.equal(document.querySelectorAll('[role="radiogroup"][aria-label="外观"] input[type="radio"]').length, 3);
    await h.click('input[type="radio"][value="dark"]');
    assert.equal(theme, "dark");
    assert.equal(document.querySelector<HTMLSelectElement>('#appearance-font-family')?.value, "Custom Font");
    await h.click('[aria-label="恢复默认字体"]');
    assert.deepEqual(font, { family: "system", size: 13 });
  } finally { await h.close(); }
});

test("搜索按设置内容定位子页，空结果可清除，跨页草稿继续保留", async () => {
  const h = await harness();
  try {
    await h.overlay({ targetTab: "通用" });
    await h.click('input[type="radio"][value="dark"]');
    await h.input('[aria-label="搜索设置"]', "流式");
    assert.match(document.querySelector('[aria-label="设置搜索结果"]')?.textContent ?? "", /聊天偏好/u);
    await h.click('[aria-label="设置搜索结果"] button');
    assert.equal(document.querySelector('.settings-titlebar h2')?.textContent, "聊天偏好");
    assert.ok(document.activeElement === document.querySelector('.settings-titlebar h2'), "搜索跳转后应聚焦页面标题");
    assert.deepEqual([...document.querySelectorAll('.settings-chat-page h3')].map(node => node.textContent),
      ["新对话默认能力", "工具审批", "聊天参数", "回复显示", "自动压缩", "编辑工具"], "聊天首屏优先展示新对话配置，显示与维护设置随后");
    assert.ok(document.querySelector('[aria-label="启用流式响应"]'));
    for (const selector of ['[aria-label="温度"]', '#chat-max-output-tokens', '[aria-label="压缩阈值"]']) {
      const control = document.querySelector(selector);
      assert.ok(control, "常用聊天设置无需展开即可访问");
      assert.equal(control.closest("details"), null, "常用参数不能藏在折叠区，原覆盖要求手动展开");
    }
    await h.input('[aria-label="搜索设置"]', "no_such_setting");
    assert.match(document.querySelector('[role="status"]')?.textContent ?? "", /没有找到/u);
    await h.click('[aria-label="清除设置搜索"]');
    await h.click('[data-settings-tab="通用"]');
    assert.equal(document.querySelector<HTMLInputElement>('input[value="dark"]')?.checked, true);
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /未保存/u);
    await h.input('[aria-label="搜索设置"]', "字体");
    assert.equal(document.querySelector('[aria-label="设置搜索结果"] strong')?.textContent, "通用");
    await h.click('[aria-label="设置搜索结果"] button');
    assert.ok(document.querySelector('#appearance-font-family'));
    assert.equal(document.querySelector('.settings-titlebar h2')?.textContent, "通用");
    assert.equal(document.querySelector<HTMLInputElement>('input[value="dark"]')?.checked, true);
  } finally { await h.close(); }
});

test("独立页面切换保留未保存主题和关闭确认，Activity Record 搜索别名仍定位中文页面", async () => {
  const h = await harness({ quickChatSettings: async () => ({ autoHideOnBlur: true, injectScreenContext: false, clickThrough: false }) });
  try {
    await h.overlay({ targetTab: "通用" });
    await h.click('input[value="dark"]');
    const navLabels = [...document.querySelectorAll<HTMLButtonElement>(".settings-nav-list button")].map(button => button.textContent);
    assert.deepEqual(navLabels.slice(0, 6), ["通用", "模型供应商", "聊天偏好", "Token 节省", "记忆", "技能"], "日常偏好应先于扩展与系统工具，旧覆盖只检查入口存在");
    assert.ok(!navLabels.includes("快速对话"), "快速对话不再是独立页面，已并入通用");
    assert.ok(!navLabels.includes("工具模型"), "工具模型不再是独立页面，已并入通用");
    const general = [...document.querySelectorAll<HTMLButtonElement>(".settings-nav-list button")].find(button => button.textContent === "通用");
    assert.equal(document.querySelector('[data-settings-tab="配色"]'), null);
    await h.click('[data-settings-tab="聊天"]');
    assert.ok(general); general.focus();
    await h.React.act(() => general.click());
    assert.equal(document.querySelector(".settings-titlebar h2")?.textContent, "通用");
    assert.ok(document.querySelector("#vision-model"), "已接入的视觉模型设置应显示在通用页");
    const quickChat = document.querySelector("#quickchat-behavior")!;
    assert.ok(document.querySelector("#subagent")!.compareDocumentPosition(quickChat) & 4, "工具模型、视觉模型和 Coding Agent 设置先于快速对话");
    assert.equal(document.querySelector("#tool-execution"), null, "工具编排设置已归属 Token 节省页");
    assert.ok(document.querySelector("#tool-model"), "工具模型卡片在通用页里");
    assert.ok(document.querySelector("#appearance-theme")!.compareDocumentPosition(document.querySelector("#tool-model")!) & 4, "外观设置位于工具模型之前");
    assert.ok(document.querySelector("#quickchat-behavior"), "快速对话卡片在通用页里");
    assert.ok(document.querySelector("#quickchat-shortcut") === null, "移除没有配置入口的快捷键展示块");
    assert.ok(document.activeElement === general, "切换页面后应保留导航按钮焦点");
    // 搜索别名走的是中文旧名（用户仍会这么叫），命中的页面标题已经是新名。
    await h.input('[aria-label="搜索设置"]', "电脑历史");
    assert.match(document.querySelector('[aria-label="设置搜索结果"]')?.textContent ?? "", /Computer History/u);
    await h.click('[aria-label="设置搜索结果"] button');
    assert.equal(document.querySelector(".settings-titlebar h2")?.textContent, "Computer History");
    await h.click('[data-settings-tab="通用"]');
    assert.equal(document.querySelector<HTMLInputElement>('input[value="dark"]')?.checked, true);
    assert.match(document.querySelector(".settings-page-footer")?.textContent ?? "", /未保存/u);
    await h.click('[aria-label="关闭设置"]');
    assert.equal(h.confirmations.length, 1);
    assert.match(h.confirmations[0] ?? "", /未保存|关闭/u);
    assert.match(document.querySelector(".settings-page-footer")?.textContent ?? "", /未保存/u);
  } finally { await h.close(); }
});

test("通用页首帧保留全部固定控件，快照返回前的外观修改进入同一保存事务", async () => {
  const gate = Promise.withResolvers<DesktopSettingsSnapshot>();
  const writes: DesktopSettingsSaveInput[] = [];
  const quick = { autoHideOnBlur: true, injectScreenContext: true, clickThrough: false };
  const h = await harness({ settingsSnapshot: () => gate.promise,
    quickChatSettings: () => new Promise(() => {}),
    saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
      writes.push(input);
      return { status: "committed", journalId: "early-appearance", appliedFields: ["themePreference"],
        snapshot: { ...snapshot(), themePreference: input.themePreference } };
    } });
  try {
    await h.overlay({ targetTab: "通用", quickChatSettings: quick });
    assert.equal(document.querySelector(".settings-load-state"), null);
    assert.doesNotMatch(document.querySelector(".settings-content")?.textContent ?? "", /正在加载/u);
    for (const label of ["工具模型", "启用视觉模型", "默认 Coding Agent", "失焦时自动隐藏", "注入前台应用上下文", "以环境（点击穿透）模式启动"]) {
      assert.ok(document.querySelector(`[aria-label="${label}"]`), `${label} must exist before any settings response`);
    }
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="注入前台应用上下文"]')?.checked, true);
    await h.click('input[value="dark"]');
    assert.equal(document.querySelector<HTMLInputElement>('input[value="dark"]')?.checked, true);
    assert.match(document.querySelector(".settings-page-footer")?.textContent ?? "", /未保存/u);
    assert.equal(document.querySelector<HTMLButtonElement>(".settings-save-button")?.disabled, true);
    await h.React.act(async () => gate.resolve(snapshot()));
    assert.equal(document.querySelector<HTMLInputElement>('input[value="dark"]')?.checked, true, "late config must not replace an early edit");
    await h.click(".settings-save-button");
    assert.equal(writes.length, 1);
    assert.equal(writes[0]?.themePreference, "dark");
    assert.equal(writes[0]?.expectedPreferenceRevision, 1);
    assert.equal(writes[0]?.models, undefined);
  } finally { await h.close(); }
});

test("首次读取期间丢弃外观编辑，迟到快照不恢复已丢弃的草稿", async () => {
  const gate = Promise.withResolvers<DesktopSettingsSnapshot>();
  const previews: string[] = [];
  let closes = 0;
  const h = await harness({ settingsSnapshot: () => gate.promise });
  h.dom.window.confirm = () => true;
  try {
    await h.overlay({ targetTab: "通用", onThemePreference: (value: string) => previews.push(value), onClose: () => { closes++; } });
    await h.click('input[value="dark"]');
    await h.click('[aria-label="关闭设置"]');
    assert.equal(closes, 1);
    assert.equal(previews.at(-1), "system");
    await h.React.act(async () => gate.resolve(snapshot()));
    assert.equal(document.querySelector<HTMLInputElement>('input[value="system"]')?.checked, true);
    assert.equal(document.querySelector<HTMLButtonElement>(".settings-save-button")?.disabled, true);
  } finally { await h.close(); }
});

test("无项目的通用页不读取无关的 Computer History 配置", async () => {
  let activityReads = 0;
  let settingsReads = 0;
  const h = await harness({ activitySettings: async () => { activityReads++; return { activity: snapshot().activity }; },
    settingsSnapshot: async () => { settingsReads++; return snapshot(); } });
  try {
    await h.overlay({ targetTab: "通用", workspace: undefined });
    assert.equal(activityReads, 0);
    assert.equal(settingsReads, 0);
    assert.equal(document.querySelectorAll('[role="radiogroup"][aria-label="外观"] input').length, 3);
  } finally { await h.close(); }
});

test("通用页读取失败保留固定控件和重试入口，重试不重新遮挡页面", async () => {
  let attempt = 0;
  const deferred = Promise.withResolvers<DesktopSettingsSnapshot>();
  const h = await harness({ settingsSnapshot: async () => { if (++attempt === 1) throw new Error("读取失败"); return await deferred.promise; } });
  try {
    await h.overlay({ targetTab: "通用" });
    assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /读取失败/u);
    assert.equal(document.querySelectorAll('[role="radiogroup"][aria-label="外观"] input').length, 3);
    assert.doesNotMatch(document.querySelector('.settings-page-footer')?.textContent ?? "", /无待保存更改/u);
    await h.click('[aria-label="重新加载设置"]');
    assert.equal(document.querySelector(".settings-load-state"), null);
    await h.React.act(async () => deferred.resolve(snapshot()));
    assert.ok(document.querySelector('[aria-label="重新加载设置"]') === null, "加载成功后应移除重试入口");
    assert.equal(document.querySelectorAll('[role="radiogroup"][aria-label="外观"] input').length, 3);
    assert.equal(attempt, 2);
  } finally { await h.close(); }
});

test("模型即时保存期间底栏文案和按钮保持稳定，关闭仍等待实际保存", async () => {
  const gate = Promise.withResolvers<unknown>();
  let closes = 0;
  const h = await harness({ saveSettings: async () => await gate.promise });
  try {
    await h.overlay({ targetTab: "通用", onClose: () => { closes += 1; } });
    const footer = document.querySelector('.settings-page-footer')!;
    const controls = [...footer.querySelectorAll<HTMLButtonElement>('button')];
    const before = footer.textContent;
    assert.deepEqual(controls.map(button => button.textContent), ["关闭", "保存"]);
    assert.equal(footer.querySelector('.settings-save-scope') === null, true, "底栏不再常驻每页保存规则");
    await h.click('[aria-label="工具模型"]');
    await h.click('.settings-model-picker-option');
    assert.equal(footer.textContent, before, "局部模型保存不改变全局底栏文案");
    assert.ok([...footer.querySelectorAll('button')].every((button, index) => button === controls[index]));
    assert.equal(controls[0]!.disabled, false);
    assert.equal(controls[1]!.disabled, true);
    await h.click('[data-settings-tab="关于"]');
    assert.equal(footer.textContent, before);
    await h.click('.settings-footer-actions .settings-secondary-button');
    assert.equal(closes, 0, "稳定的关闭入口仍等待已发出的事务");
    await h.React.act(async () => gate.resolve({ status: "committed", journalId: "stable-footer", appliedFields: ["models"], snapshot: snapshot() }));
    assert.equal(closes, 1);
    assert.equal(h.confirmations.length, 0, "没有手动草稿时不用丢弃确认");
  } finally { gate.resolve({ status: "rolled_back", snapshot: snapshot() }); await h.close(); }
});

for (const model of ["工具模型", "视觉模型"] as const) for (const outcome of ["rolled_back", "rejected"] as const) for (const navigation of ["page", "project", "session"] as const) test(`${model} 保存 ${outcome} 后 ${navigation} 的失败反馈归属正确`, async () => {
  const gate = Promise.withResolvers<void>();
  const notices: string[] = [];
  const h = await harness({ settingsSnapshot: async (projectId: string) => ({ ...snapshot(), projectId }), saveSettings: async () => {
    await gate.promise;
    if (outcome === "rejected") throw new Error(`${model}保存失败`);
    return { status: "rolled_back", snapshot: snapshot(), message: `${model}保存失败` };
  } });
  try {
    const props = { targetTab: "通用", onNotify: (message: string) => { notices.push(message); } };
    await h.overlay(props);
    if (model === "视觉模型") await h.click('[aria-label="启用视觉模型"]');
    else {
      await h.click('[aria-label="工具模型"]');
      await h.click('.settings-model-picker-option');
    }
    if (navigation === "page") await h.click('[data-settings-tab="关于"]');
    else if (navigation === "project") await h.overlay({ ...props, workspace: { project: { id: "other", name: "Other" }, models: [], connections: [] } });
    else await h.overlay({ ...props, sessionId: "other-session" });
    const footer = document.querySelector('.settings-page-footer')?.textContent;
    await h.React.act(async () => gate.resolve());
    assert.deepEqual(notices, navigation === "page" ? [`${model}保存失败`] : [], "切页后仍反馈一次，旧项目或会话结果不能通知新范围");
    assert.equal(document.querySelector('.settings-page-footer')?.textContent, footer);
  } finally { gate.resolve(); await h.close(); }
});

for (const outcome of ["rolled_back", "rejected"] as const) test(`关闭等待中的模型保存 ${outcome} 后留在原页展示错误，再次关闭可退出`, async () => {
  const gate = Promise.withResolvers<void>();
  let closes = 0;
  const h = await harness({ saveSettings: async () => {
    await gate.promise;
    if (outcome === "rejected") throw new Error("模型保存失败，请重试");
    return { status: "rolled_back", journalId: "failed-footer-close", message: "模型保存失败，请重试", snapshot: snapshot() };
  } });
  try {
    await h.overlay({ targetTab: "通用", onClose: () => { closes += 1; } });
    await h.click('[aria-label="工具模型"]');
    await h.click('.settings-model-picker-option');
    await h.click('.settings-footer-actions .settings-secondary-button');
    assert.equal(closes, 0);
    await h.React.act(async () => gate.resolve());
    assert.equal(closes, 0, "失败不能自动关闭并吞掉本项错误");
    assert.match(document.querySelector('#tool-model [role="alert"]')?.textContent ?? "", /模型保存失败/u);
    assert.equal(h.confirmations.length, 0);
    assert.equal(document.querySelector('.settings-page-footer [role="alert"]'), null);
    await h.click('.settings-footer-actions .settings-secondary-button');
    assert.equal(closes, 1, "错误已展示后仍允许主动关闭，无需伪造手动草稿");
  } finally { gate.resolve(); await h.close(); }
});

test("即时页面保留固定操作栏，跨页草稿仍能保存与确认关闭", async () => {
  const h = await harness();
  try {
    await h.overlay({ targetTab: "模型" });
    const controls = [...document.querySelectorAll<HTMLButtonElement>('.settings-footer-actions button')];
    assert.deepEqual(controls.map(button => button.textContent), ["关闭", "保存"]);
    assert.equal(controls[1]!.disabled, true);
    assert.equal(document.querySelector(".settings-save-status")?.textContent, "无待保存更改");
    await h.click('[data-settings-tab="关于"]');
    assert.ok([...document.querySelectorAll('.settings-footer-actions button')].every((button, index) => button === controls[index]));
    assert.equal(controls[1]!.disabled, true);
    assert.equal(document.querySelector(".settings-save-status")?.textContent, "无待保存更改");
    await h.click('[data-settings-tab="通用"]');
    await h.click('input[value="dark"]');
    await h.click('[data-settings-tab="关于"]');
    assert.equal(document.querySelector<HTMLButtonElement>(".settings-save-button")?.disabled, false);
    assert.equal(document.querySelector(".settings-save-status")?.textContent, "有未保存更改");
    assert.deepEqual(controls.map(button => button.textContent), ["关闭", "保存"]);
    await h.click('[aria-label="关闭设置"]');
    assert.equal(h.confirmations.length, 1, "跨页后关闭仍需处理草稿");
  } finally { await h.close(); }
});

test("模型页首次读取失败或重试时优先说明加载状态", async () => {
  let resolve!: (value: DesktopSettingsSnapshot) => void;
  let reads = 0;
  const h = await harness({ settingsSnapshot: () => ++reads === 1
    ? Promise.reject(new Error("设置暂不可读")) : new Promise<DesktopSettingsSnapshot>(done => { resolve = done; }) });
  try {
    await h.overlay({ targetTab: "模型" });
    assert.equal(document.querySelector(".settings-save-status")?.textContent, "设置尚未加载");
    await h.click('[aria-label="重新加载设置"]');
    assert.equal(document.querySelector(".settings-save-status")?.textContent, "正在加载设置…");
    await h.React.act(() => resolve(snapshot()));
    assert.equal(document.querySelector(".settings-save-status")?.textContent, "无待保存更改");
    assert.equal(document.querySelector<HTMLButtonElement>(".settings-save-button")?.disabled, true);
  } finally { await h.close(); }
});

test("已发现的待恢复设置事务切到独立页后仍可见", async () => {
  const h = await harness({ settingsSnapshot: async () => ({ ...snapshot(),
    pendingRecovery: { journalId: "interrupted", message: "上次保存尚待恢复" } }) });
  try {
    await h.overlay({ targetTab: "通用" });
    await h.click('[data-settings-tab="关于"]');
    assert.match(document.querySelector(".settings-save-status")?.textContent ?? "", /需要恢复/u);
    assert.match(document.querySelector(".settings-save-error")?.textContent ?? "", /上次保存尚待恢复/u);
    assert.equal(document.querySelector<HTMLButtonElement>(".settings-save-button")?.disabled, true);
  } finally { await h.close(); }
});

test("保存失败保留草稿并就地显示原因，重试提交同一组更改", async () => {
  const writes: DesktopSettingsSaveInput[] = [];
  const h = await harness({ saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
    writes.push(input);
    if (writes.length === 1) return { status: "rolled_back", snapshot: snapshot(), draftRetained: true, message: "磁盘暂时不可写" };
    return { status: "committed", journalId: "test", appliedFields: ["themePreference"], snapshot: { ...snapshot(), themePreference: input.themePreference } };
  } });
  try {
    await h.overlay({ targetTab: "通用" });
    assert.equal(document.querySelector<HTMLButtonElement>('.settings-save-button')?.disabled, true);
    await h.click('input[value="dark"]');
    assert.equal(document.querySelector('.settings-footer-actions button')?.textContent, "关闭");
    await h.click('.settings-save-button');
    assert.match(document.querySelector('.settings-page-footer [role="alert"]')?.textContent ?? "", /磁盘暂时不可写/u);
    assert.equal(document.querySelector<HTMLInputElement>('input[value="dark"]')?.checked, true);
    await h.click('.settings-save-button');
    assert.equal(writes.length, 2);
    assert.equal(writes[1]?.themePreference, "dark");
    assert.ok(document.querySelector('.settings-page-footer [role="alert"]') === null, "保存成功后应清除页脚错误");
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /无待保存更改/u);
  } finally { await h.close(); }
});

test("外观窄回执保留配置基线，冲突后保留草稿并按新偏好版本重试", async () => {
  const writes: DesktopSettingsSaveInput[] = [];
  const commits: Array<{ snapshot: DesktopSettingsSnapshot; scope?: string }> = [];
  const previews: string[] = [];
  const h = await harness({ saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
    writes.push(input);
    const preferences = { projectId: "project", hasRunningTasks: false,
      preferenceRevision: writes.length + 1, themePreference: writes.length === 1 ? "light" : "dark",
      fontPreference: { family: "system", size: 14 } };
    return writes.length === 1
      ? { status: "rolled_back", draftRetained: true, preferences, message: "外观已在另一窗口更改" }
      : { status: "committed", journalId: "appearance", appliedFields: ["themePreference"], preferences };
  } });
  try {
    await h.overlay({ targetTab: "通用", onThemePreference: (theme: string) => previews.push(theme),
      onSettingsCommitted: (next: DesktopSettingsSnapshot, scope?: string) => commits.push({ snapshot: next, scope }) });
    await h.click('input[value="dark"]');
    await h.click('.settings-save-button');
    assert.match(document.querySelector('.settings-save-error')?.textContent ?? "", /另一窗口/u);
    assert.equal(document.querySelector<HTMLInputElement>('input[value="dark"]')?.checked, true);
    assert.equal(previews.at(-1), "light", "冲突后恢复权威外观预览，草稿仍可重试");
    await h.click('.settings-save-button');
    assert.equal(writes[1]?.expectedPreferenceRevision, 2);
    assert.equal(writes[1]?.expectedConfigRevision, "config:1");
    assert.equal(writes[1]?.themePreference, "dark");
    assert.equal(commits.length, 1);
    assert.equal(commits[0]?.scope, "preferences", "父层只更新外观，不刷新项目运行时");
    assert.equal(commits[0]?.snapshot.configRevision, "config:1");
    assert.equal(commits[0]?.snapshot.models.defaultModel, "default");
    assert.equal(commits[0]?.snapshot.preferenceRevision, 3);
    assert.equal(document.querySelector('.settings-save-error'), null);
  } finally { await h.close(); }
});

test("聊天偏好仅开关改变草稿，点击行和说明不切换；原保存用例未覆盖整行误触", async () => {
  const h = await harness();
  try {
    await h.overlay({ targetTab: "聊天" });
    const streaming = document.querySelector<HTMLInputElement>('[aria-label="启用流式响应"]')!;
    assert.equal(streaming.checked, true);
    await h.React.act(() => streaming.parentElement!.click());
    await h.React.act(() => streaming.parentElement!.querySelector("strong")!.click());
    await h.React.act(() => streaming.parentElement!.querySelector("small")?.click());
    assert.equal(streaming.checked, true, "行、标题和说明不应触发开关");
    assert.equal(document.querySelector<HTMLButtonElement>(".settings-save-button")?.disabled, true);
    assert.equal(streaming.getAttribute("role"), "switch");
    assert.equal(streaming.getAttribute("aria-checked"), "true");
    const description = document.querySelector('[aria-label="在内置浏览器打开链接"]')?.getAttribute("aria-describedby");
    assert.ok(description && document.getElementById(description)?.textContent, "开关保留说明的可访问关联");
    streaming.focus();
    assert.equal(document.activeElement, streaming);
    await h.click('[aria-label="启用流式响应"]');
    assert.equal(streaming.checked, false);
    assert.equal(streaming.getAttribute("aria-checked"), "false");
    assert.equal(document.querySelector<HTMLButtonElement>(".settings-save-button")?.disabled, false);
    await h.click('[aria-label="启用 Markdown 渲染"]');
    const math = document.querySelector<HTMLInputElement>('[aria-label="渲染单美元符号数学公式"]')!;
    const originalMath = math.checked;
    assert.equal(math.disabled, true);
    await h.React.act(() => math.click());
    assert.equal(math.checked, originalMath, "依赖被关闭的选项不能操作");
  } finally { await h.close(); }
});

test("运行中允许保存外观，但共享设置更改明确说明禁用原因", async () => {
  const h = await harness({ settingsSnapshot: async () => ({ ...snapshot(), hasRunningTasks: true }) });
  try {
    await h.overlay({ targetTab: "通用" });
    await h.click('input[value="dark"]');
    assert.equal(document.querySelector<HTMLButtonElement>('.settings-save-button')?.disabled, false);
    await h.input('[aria-label="搜索设置"]', "流式");
    await h.click('[aria-label="设置搜索结果"] button');
    await h.click('[aria-label="启用流式响应"]');
    assert.equal(document.querySelector<HTMLButtonElement>('.settings-save-button')?.disabled, true);
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /任务运行中/u);
    assert.match(document.querySelector('.settings-save-button')?.getAttribute("aria-describedby") ?? "", /settings-save-status/u);
  } finally { await h.close(); }
});

test("运行中的工具模型选择仍可打开并即时保存，不夹带其它模型草稿", async () => {
  const writes: DesktopSettingsSaveInput[] = [];
  const running = { ...snapshot(), hasRunningTasks: true };
  const h = await harness({ settingsSnapshot: async () => running, saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
    writes.push(input);
    return { status: "committed", journalId: "test", appliedFields: ["models"], snapshot: running };
  } });
  try {
    await h.overlay({ sessionRunning: true });
    await h.input('[aria-label="搜索设置"]', "工具模型");
    await h.click('[aria-label="设置搜索结果"] button');
    const picker = document.querySelector('[aria-label="工具模型"]');
    assert.ok(picker);
    assert.notEqual(picker.getAttribute("aria-disabled"), "true");
    await h.click('[aria-label="工具模型"]');
    await h.click('.settings-model-picker-option');
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0]?.models, { upserts: [], removeAliases: [], toolModel: { alias: undefined } });
    assert.match(document.querySelector('#tool-model')?.textContent ?? "", /下回合生效/u);
  } finally { await h.close(); }
});

test("首次打开导入不等待其他设置或重跑 bootstrap，来源可立即预览；静态内容测试未覆盖外壳加载门禁", async () => {
  const settings = Promise.withResolvers<DesktopSettingsSnapshot>();
  const imports = Promise.withResolvers<ApplicationImportSnapshot>();
  let bootstraps = 0;
  const chosen: string[] = [];
  const h = await harness({
    settingsSnapshot: async () => await settings.promise,
    applicationImports: async () => await imports.promise,
    onApplicationImportsChanged: () => () => {},
    bootstrap: async () => { bootstraps++; return { projects: [] }; },
    previewApplicationImport: async (source: string) => {
      chosen.push(source);
      return { id: "preview", source, label: "ChatGPT", items: [{ id: "chat", category: "sessions", label: "Conversation", detail: "" }], warnings: [] };
    }
  });
  try {
    await h.overlay({ targetTab: "导入", projects: [{ id: "project", name: "Project", path: "/fixture" }] });
    assert.ok(!document.querySelector('.settings-load-state'), "导入页不依赖模型和聊天设置快照");
    assert.equal(document.querySelectorAll('.import-source-row').length, 3);
    assert.equal(bootstraps, 0, "不得为项目列表重新初始化客户端及所有项目");
    await h.click('[aria-label="从 ChatGPT 导入"]');
    assert.deepEqual(chosen, ["chatgpt"]);
    assert.equal(document.querySelector<HTMLSelectElement>('.import-target select')?.value, "project");
    assert.equal(document.querySelector<HTMLButtonElement>('.import-preview-dialog footer .settings-primary-button')?.disabled, false);
  } finally {
    settings.resolve(snapshot());
    imports.resolve({ sources: [], history: [], sync: { enabled: false, hasSelection: false } });
    await h.close();
  }
});

test("Token 节省首屏独立于设置快照，数字读取前不阻塞页面", async () => {
  let settingsReads = 0;
  const statistics = Promise.withResolvers<import("../src/desktop/protocol.js").DesktopToolOptimizationStats>();
  void statistics.promise.catch(() => undefined);
  let reads = 0;
  const h = await harness({ settingsSnapshot: async () => { settingsReads++; throw new Error("settings offline"); },
    toolOptimizationStats: () => { reads++; return statistics.promise; } });
  try {
    await h.overlay({ targetTab: "Token 节省" });
    assert.ok(!document.querySelector('.settings-load-state'), "统计页不依赖完整设置快照");
    assert.ok(document.querySelector('.tool-optimization-page'));
    assert.equal(document.querySelector('.savings-loading'), null);
    assert.equal(reads, 1, "统计读取不等待完整设置返回");
    assert.equal(settingsReads, 0, "统计页不发起无关设置请求");
    assert.ok(document.querySelector('.tool-optimization-page'), "无关设置失败不阻塞统计页");
    await h.React.act(() => statistics.reject(new Error("stats offline")));
    assert.match(document.querySelector('.tool-optimization-page')?.textContent ?? "", /统计读取失败.*stats offline/u);
  } finally {
    await h.React.act(() => { statistics.reject(new Error("closed")); });
    await h.close();
  }
});

test("导入页切换后保留已读历史，隐藏时停止订阅；首次可见测试未覆盖页签卸载", async () => {
  const previous: ApplicationImportSnapshot = { sources: [], history: [{ id: "cached", source: "claude", label: "Claude Code",
    time: "2026-10-08T00:00:00Z", workspaceRoot: "/fixture", results: [{ id: "chat", category: "sessions", label: "Imported chat", status: "imported" }]
  }], sync: { enabled: false, hasSelection: false } };
  const refresh = Promise.withResolvers<ApplicationImportSnapshot>();
  let reads = 0;
  const listeners = new Set<() => void>();
  const h = await harness({
    applicationImports: async () => ++reads === 1 ? previous : await refresh.promise,
    onApplicationImportsChanged: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); }
  });
  const props = { targetTab: "导入", onThemePreference() {}, onFontPreference() {}, onNotify() {} };
  try {
    await h.overlay(props);
    const history = document.querySelector('.import-history');
    assert.ok(history);
    assert.equal(listeners.size, 2, "历史读取与设置导入失效各自订阅");
    await h.overlay({ ...props, targetTab: "聊天" });
    assert.ok(history.isConnected, "切换设置页不丢弃已读取的导入历史");
    assert.ok(history.closest('[hidden]'));
    assert.equal(listeners.size, 1, "隐藏只保留配置失效订阅，不再读取导入历史");
    assert.equal(reads, 1);
    await h.overlay(props);
    assert.equal(reads, 2);
    assert.ok(document.querySelector('.import-history') === history, "重新校验期间保留原记录，不重建空页面");
    assert.ok(!history.closest('[hidden]'));
    await h.React.act(async () => refresh.resolve(previous));
    await h.overlay({ ...props, open: false });
    assert.equal(listeners.size, 0);
  } finally { refresh.resolve(previous); await h.close(); }
});

test("导入缓存刷新不能覆盖已保存的同步开关；保留历史测试未覆盖刷新与写入竞态", async () => {
  const previous: ApplicationImportSnapshot = { sources: [], history: [], sync: { enabled: false, hasSelection: true } };
  const refresh = Promise.withResolvers<ApplicationImportSnapshot>();
  let reads = 0;
  const writes: boolean[] = [];
  const h = await harness({
    applicationImports: async () => ++reads === 1 ? previous : await refresh.promise,
    onApplicationImportsChanged: () => () => {},
    setApplicationImportSync: async (enabled: boolean) => { writes.push(enabled); return { ...previous, sync: { ...previous.sync, enabled } }; }
  });
  const props = { targetTab: "导入", onThemePreference() {}, onFontPreference() {}, onNotify() {} };
  try {
    await h.overlay(props);
    await h.overlay({ ...props, open: false });
    await h.overlay(props);
    await h.click('[aria-label="保持导入同步"]');
    assert.deepEqual(writes, [true]);
    await h.React.act(async () => refresh.resolve(previous));
    assert.equal(document.querySelector('[aria-label="保持导入同步"]')?.getAttribute("aria-checked"), "true");
  } finally { refresh.resolve(previous); await h.close(); }
});

test("关闭再打开设置直接显示已读取内容；仅测 Provider 未覆盖外壳卸载导致的缓存丢失", async () => {
  const refresh = Promise.withResolvers<DesktopSettingsSnapshot>();
  let reads = 0;
  const h = await harness({ settingsSnapshot: async () => ++reads === 1 ? snapshot() : await refresh.promise });
  const props = { targetTab: "通用", onThemePreference() {}, onFontPreference() {}, onNotify() {} };
  try {
    await h.overlay(props);
    assert.ok(document.querySelector('input[type="radio"][value="system"]'));
    await h.overlay({ ...props, open: false });
    assert.equal(reads, 1);
    await h.overlay(props);
    assert.equal(reads, 2);
    assert.ok(!document.querySelector(".settings-load-state"), "后台校验不能把已有设置换回加载页");
    assert.ok(document.querySelector('input[type="radio"][value="system"]'));
    await h.React.act(async () => refresh.resolve({ ...snapshot(), themePreference: "dark", preferenceRevision: 2 }));
    assert.equal(document.querySelector<HTMLInputElement>('input[type="radio"][value="dark"]')?.checked, true);
  } finally { refresh.resolve(snapshot()); await h.close(); }
});

test("关闭设置不读取新项目，首次打开其他项目不展示旧项目缓存", async () => {
  const refresh = Promise.withResolvers<DesktopSettingsSnapshot>();
  const reads: string[] = [];
  const h = await harness({ settingsSnapshot: async (projectId: string) => {
    reads.push(projectId);
    return projectId === "project" ? snapshot() : await refresh.promise;
  } });
  const props = { targetTab: "通用", onThemePreference() {}, onFontPreference() {}, onNotify() {} };
  const other = { project: { id: "other", name: "Other" }, models: [], connections: [] };
  try {
    await h.overlay({ ...props, open: false });
    assert.deepEqual(reads, []);
    await h.overlay(props);
    await h.overlay({ ...props, open: false });
    await h.overlay({ ...props, open: false, workspace: other });
    assert.deepEqual(reads, ["project"]);
    await h.overlay({ ...props, workspace: other });
    assert.equal(document.querySelector<HTMLInputElement>('input[value="system"]')?.checked, true, "全局外观可直接使用启动值");
    assert.equal(document.querySelector<HTMLSelectElement>('[aria-label="默认 Coding Agent"]')?.disabled, true, "项目设置不能复用旧项目基线");
    assert.equal(document.querySelector<HTMLSelectElement>('[aria-label="默认 Coding Agent"]')?.value, "");
    await h.React.act(async () => refresh.resolve({ ...snapshot(), projectId: "other", themePreference: "light" }));
    assert.equal(document.querySelector<HTMLInputElement>('input[type="radio"][value="light"]')?.checked, true);
  } finally { refresh.resolve(snapshot()); await h.close(); }
});

test("关闭设置保留浏览器状态但停止轮询；重新打开在刷新完成前仍显示旧状态", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const refresh = Promise.withResolvers<unknown>();
  let reads = 0;
  const status = { running: true, connected: true, browsers: [{ browserId: "chrome", browserName: "Chrome" }] };
  const h = await harness({ browserRelayStatus: async () => ++reads === 1 ? status : await refresh.promise,
    browserRelayInstall: async () => {}, browserRelayOpenChrome: async () => {}, browserRelaySetup: async () => {}, browserRelayDisconnect: async () => {} });
  const props = { targetTab: "浏览器", onThemePreference() {}, onFontPreference() {}, onNotify() {} };
  try {
    await h.overlay(props);
    assert.equal(reads, 1);
    const before = document.querySelector('.browser-connection-status')?.textContent;
    assert.ok(before?.includes("Chrome"));
    await h.overlay({ ...props, open: false });
    await h.React.act(async () => context.mock.timers.tick(6000));
    assert.equal(reads, 1);
    await h.overlay(props);
    assert.equal(reads, 2);
    assert.equal(document.querySelector('.browser-connection-status')?.textContent, before);
    await h.React.act(async () => refresh.resolve(status));
  } finally { refresh.resolve(status); await h.close(); context.mock.timers.reset(); }
});

test("缓存设置关闭后详情层不再拦截主界面的 Escape；页面缓存测试未覆盖全局键盘监听", async () => {
  const h = await harness();
  const props = { targetTab: "模型", onThemePreference() {}, onFontPreference() {}, onNotify() {} };
  try {
    await h.overlay(props);
    await h.click('.provider-settings-toolbar > button');
    assert.ok(document.querySelector('[role="dialog"][aria-label="添加自定义服务商"]'));
    await h.overlay({ ...props, open: false });
    const escape = new h.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await h.React.act(() => document.body.dispatchEvent(escape));
    assert.equal(escape.defaultPrevented, false, "关闭的设置不能消费聊天区的快捷键");
    assert.ok(!document.querySelector('.settings-detail-layer'));
  } finally { await h.close(); }
});

test("记忆页重开保留已确认的空列表，后台刷新不再把列表替换成加载文案", async () => {
  const refresh = Promise.withResolvers<void>();
  let reads = 0;
  const h = await harness();
  const maintenance = { state: "idle", eligible: 0, processed: 0, written: 0, failed: 0 };
  const props = { targetTab: "记忆", onThemePreference() {}, onFontPreference() {}, onNotify() {},
    onLoadMemoryStats: async () => {
      if (++reads > 1) await refresh.promise;
      return { configRevision: "config:1", revision: 0, settings: defaultConfig.context.memory, totalEntries: 0,
        memoryStats: { total: 0, autoGenerated: 0, manualAdded: 0 }, maintenance };
    },
    onLoadMemoryEntries: async () => ({ revision: 0, entries: [], total: 0, offset: 0, limit: 20 }),
    onLoadArchivedMemory: async () => ({ revision: 0, entries: [], total: 0, offset: 0, limit: 25 }),
    onSleepStatus: async () => maintenance, onSleepRuns: async () => [],
    onLoadMemoryEmbeddingStatus: async () => { throw new Error("No embedding provider configured"); }
  };
  try {
    await h.overlay(props);
    assert.match(document.querySelector('.activity-memory-empty')?.textContent ?? "", /暂无记忆/u);
    await h.overlay({ ...props, open: false });
    await h.overlay(props);
    assert.equal(reads, 2);
    assert.match(document.querySelector('.activity-memory-empty')?.textContent ?? "", /暂无记忆/u);
    assert.ok(!document.querySelector('.activity-memory-empty-hint'));
  } finally { await h.React.act(async () => refresh.resolve()); await h.close(); }
});

test("设置后台刷新保留刚修改的草稿并更新未编辑字段；重开可见性测试未覆盖刷新覆盖输入", async () => {
  const refresh = Promise.withResolvers<DesktopSettingsSnapshot>();
  let reads = 0;
  const h = await harness({ settingsSnapshot: async () => ++reads === 1 ? snapshot() : await refresh.promise });
  const props = { targetTab: "通用", onThemePreference() {}, onFontPreference() {}, onNotify() {} };
  try {
    await h.overlay(props);
    await h.overlay({ ...props, open: false });
    await h.overlay(props);
    await h.click('input[type="radio"][value="dark"]');
    await h.React.act(async () => refresh.resolve({ ...snapshot(), fontPreference: { family: "system", size: 18 }, preferenceRevision: 2 }));
    assert.equal(document.querySelector<HTMLInputElement>('input[type="radio"][value="dark"]')?.checked, true);
    assert.equal(document.querySelector<HTMLInputElement>('.font-size-input')?.value, "18");
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /未保存/u);
  } finally { refresh.resolve(snapshot()); await h.close(); }
});

test("丢弃外观草稿并关闭设置恢复已保存预览；保留缓存不能留下取消的主题", async () => {
  const h = await harness();
  h.dom.window.confirm = () => true;
  try {
    const { SettingsOverlay } = await import("../src/desktop/renderer/src/components/settings/SettingsOverlay.js");
    const callbacks = { onNotify() {}, onFontPreference() {}, onSettingsCommitted() {} };
    function Host() {
      const [open, setOpen] = h.React.useState(true);
      const [theme, setTheme] = h.React.useState("system");
      const props = { ...callbacks, open, version: "test", targetTab: "通用",
        workspace: { project: { id: "project", name: "Project" }, models: [], connections: [] },
        themePreference: theme, fontPreference: { family: "system", size: 14 }, sessionRunning: false,
        onThemePreference: setTheme, onClose: () => setOpen(false)
      };
      return h.React.createElement(h.React.Fragment, null,
        h.React.createElement("output", { "data-theme-preview": true }, theme),
        h.React.createElement(SettingsOverlay, props as unknown as React.ComponentProps<typeof SettingsOverlay>));
    }
    await h.render(h.React.createElement(Host));
    await h.click('input[type="radio"][value="dark"]');
    assert.equal(document.querySelector('[data-theme-preview]')?.textContent, "dark");
    await h.click('[aria-label="关闭设置"]');
    assert.equal(document.querySelector<HTMLDialogElement>('dialog.desktop-settings-dialog')?.open, false);
    assert.equal(document.querySelector('[data-theme-preview]')?.textContent, "system");
  } finally { await h.close(); }
});

test("复用设置缓存期间公开重新校验状态，读取完成后恢复空闲", async () => {
  const refresh = Promise.withResolvers<DesktopSettingsSnapshot>();
  let reads = 0;
  const h = await harness({ settingsSnapshot: async () => ++reads === 1 ? snapshot() : await refresh.promise });
  try {
    const { SettingsDraftProvider } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftProvider.js");
    const { useSettingsDraft } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftContext.js");
    let current!: ReturnType<typeof useSettingsDraft>;
    function Probe() { current = useSettingsDraft(); return null; }
    const props = { projectId: "project", sessionRunning: false, onCommitted() {}, onFontPreview() {},
      onThemePreview() {}, onNotify() {}, children: h.React.createElement(Probe) };
    await h.render(h.React.createElement(SettingsDraftProvider, { ...props, active: true }));
    assert.equal(current.revalidating, false);
    const cached = current.snapshot;
    await h.render(h.React.createElement(SettingsDraftProvider, { ...props, active: false }));
    await h.render(h.React.createElement(SettingsDraftProvider, { ...props, active: true }));
    assert.equal(current.revalidating, true, "缓存刷新期间调用方必须能观察忙碌状态");
    assert.equal(current.loading, false);
    assert.equal(current.snapshot, cached);
    await h.React.act(async () => refresh.resolve({ ...snapshot(), preferenceRevision: 2 }));
    assert.equal(current.revalidating, false);
    assert.equal(current.snapshot?.preferenceRevision, 2);
  } finally { await h.close(); }
});

test("工具模型即时保存保留未提交的供应商模型草稿", async () => {
  const h = await harness({ saveSettings: async () => ({ status: "committed", journalId: "test", appliedFields: ["models"], snapshot: snapshot() }) });
  try {
    const { SettingsDraftProvider } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftProvider.js");
    const { useSettingsDraft } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftContext.js");
    let current!: ReturnType<typeof useSettingsDraft>;
    function Probe() { current = useSettingsDraft(); return null; }
    await h.render(h.React.createElement(SettingsDraftProvider, { active: true, projectId: "project", sessionRunning: true,
      onCommitted() {}, onFontPreview() {}, onThemePreview() {}, onNotify() {}, children: h.React.createElement(Probe) }));
    await h.React.act(() => current.removeModel("draft-model"));
    assert.deepEqual(current.draft?.models.removeAliases, ["draft-model"]);
    await h.React.act(async () => { await current.saveModels({ upserts: [], removeAliases: [], toolModel: {} }); });
    assert.deepEqual(current.draft?.models.removeAliases, ["draft-model"], "只保存工具模型不应清空未提交的模型操作");
  } finally { await h.close(); }
});

test("工具与视觉模型分别保存，独立编辑不被禁用，窄回执保留其他域和草稿", async () => {
  const base = snapshot();
  const gates = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
  const writes: DesktopSettingsSaveInput[] = [];
  let reads = 0;
  let previews = 0;
  const h = await harness({
    settingsSnapshot: async () => { reads += 1; return base; },
    saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
      writes.push(input);
      return await gates[writes.length - 1]!.promise;
    }
  });
  try {
    const { SettingsDraftProvider } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftProvider.js");
    const { useSettingsDraft } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftContext.js");
    const { SettingsToolModel } = await import("../src/desktop/renderer/src/components/settings/SettingsToolModel.js");
    const { SettingsVisionModel } = await import("../src/desktop/renderer/src/components/settings/SettingsVisionModel.js");
    const { SettingsSubagent } = await import("../src/desktop/renderer/src/components/settings/SettingsSubagent.js");
    let current!: ReturnType<typeof useSettingsDraft>;
    function Probe() { current = useSettingsDraft(); return null; }
    await h.render(h.React.createElement(SettingsDraftProvider, { active: true, projectId: "project", sessionRunning: false,
      onCommitted() {}, onFontPreview() { previews += 1; }, onThemePreview() { previews += 1; },
      onNotify() {}, children: h.React.createElement(h.React.Fragment, null,
        h.React.createElement(Probe), h.React.createElement(SettingsToolModel, { onTest: async () => ({ ok: true, message: "ok" }), onNotify() {} }),
        h.React.createElement(SettingsVisionModel, { onNotify() {} }), h.React.createElement(SettingsSubagent, { onOpenProviders() {} })) }));
    const before = current.snapshot!;
    const previewsBeforeSelection = previews;
    await h.React.act(() => current.removeModel("unsaved-model"));
    await h.click('[aria-label="工具模型"]');
    await h.click('.settings-model-picker-option');
    assert.equal(writes.length, 1);
    assert.equal(document.querySelector<HTMLButtonElement>('[aria-label="工具模型"]')?.disabled, true);
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="启用视觉模型"]')?.disabled, false);
    assert.equal(document.querySelector<HTMLSelectElement>('[aria-label="默认 Coding Agent"]')?.disabled, false);
    await h.React.act(() => {
      const select = document.querySelector<HTMLSelectElement>('[aria-label="默认 Coding Agent"]')!;
      select.value = "claude-code";
      select.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    });
    await h.click('[aria-label="启用视觉模型"]');
    assert.equal(writes.length, 1, "独立选择沿已有队列提交，避免配置版本冲突");
    const draftBeforeReceipts = current.draft;
    await h.React.act(async () => gates[0]!.resolve({ status: "committed", journalId: "tool", appliedFields: ["models"],
      modelSelection: { projectId: "project", hasRunningTasks: false, preferenceRevision: 1, configRevision: "config:2",
        models: { toolModel: undefined, resolvedToolModel: "tool-selected", visionModel: undefined, visionModelEnabled: false } } }));
    assert.equal(writes.length, 2);
    assert.equal(writes[1]!.expectedConfigRevision, "config:2");
    assert.equal(document.querySelector<HTMLButtonElement>('[aria-label="工具模型"]')?.disabled, false);
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="启用视觉模型"]')?.disabled, true);
    await h.React.act(async () => gates[1]!.resolve({ status: "committed", journalId: "vision", appliedFields: ["models"],
      modelSelection: { projectId: "project", hasRunningTasks: false, preferenceRevision: 1, configRevision: "config:3",
        models: { toolModel: undefined, resolvedToolModel: "tool-selected", visionModel: undefined, visionModelEnabled: true } } }));
    assert.equal(current.snapshot?.configRevision, "config:3");
    assert.equal(current.snapshot?.models.visionModelEnabled, true);
    assert.equal(current.snapshot?.models.visionModel, undefined, "仅开启开关不能自动选择模型");
    assert.equal(document.querySelector('[aria-label="视觉模型"]')?.textContent, "选择模型…");
    assert.deepEqual(writes[1]!.models, { upserts: [], removeAliases: [], visionModelEnabled: true });
    assert.equal(current.snapshot?.models.resolvedToolModel, "tool-selected");
    assert.equal(current.snapshot?.models.configured, before.models.configured);
    assert.equal(current.snapshot?.models.connections, before.models.connections);
    assert.equal(current.snapshot?.memory, before.memory);
    assert.equal(current.snapshot?.skills, before.skills);
    assert.equal(current.draft?.subagent.runtime, "claude-code");
    assert.deepEqual(current.draft?.models.removeAliases, ["unsaved-model"]);
    assert.equal(current.draft, draftBeforeReceipts, "模型选择回执不重建其它设置草稿");
    assert.equal(previews, previewsBeforeSelection, "模型选择不能重复触发外观预览");
    assert.equal(reads, 1, "局部保存无需重新读取整份设置");
  } finally {
    for (const gate of gates) gate.resolve({ status: "rolled_back", snapshot: base });
    await h.close();
  }
});

test("独立设置页不读取完整配置，进入需要草稿的页才加载且同次打开复用", async () => {
  let reads = 0;
  const h = await harness({ settingsSnapshot: async () => { reads += 1; return snapshot(); } });
  try {
    await h.overlay({ targetTab: "关于" });
    assert.equal(document.querySelector(".settings-titlebar h2")?.textContent, "关于");
    assert.equal(reads, 0);
    await h.click('[data-settings-tab="聊天"]');
    assert.equal(reads, 1);
    await h.click('[aria-label="启用流式响应"]');
    await h.click('[data-settings-tab="关于"]');
    await h.click('[data-settings-tab="聊天"]');
    assert.equal(reads, 1, "同次打开切换分页不重读配置");
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /未保存/u);
    await h.overlay({ open: false, targetTab: "关于" });
    await h.overlay({ open: true, targetTab: "关于" });
    assert.equal(reads, 1, "重新只看独立页不刷新完整设置");
    await h.click('[data-settings-tab="聊天"]');
    assert.equal(reads, 2, "重新进入配置页仍校验本次打开的配置");
  } finally { await h.close(); }
});

for (const status of ["committed", "rolled_back"] as const) test(`非模型保存 ${status} 回执保留模型目录和保存期间的新草稿`, async () => {
  const base = snapshot();
  const gate = Promise.withResolvers<unknown>();
  let reads = 0;
  const commits: Array<{ scope?: string; fields?: string[] }> = [];
  const h = await harness({ settingsSnapshot: async () => { reads += 1; return base; }, saveSettings: async () => await gate.promise });
  try {
    const { SettingsDraftProvider } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftProvider.js");
    const { useSettingsDraft } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftContext.js");
    let current!: ReturnType<typeof useSettingsDraft>;
    function Probe() { current = useSettingsDraft(); return null; }
    await h.render(h.React.createElement(SettingsDraftProvider, { active: true, projectId: "project", sessionRunning: false,
      onCommitted(_next, scope, fields) { commits.push({ scope, fields }); }, onFontPreview() {}, onThemePreview() {}, onNotify() {},
      children: h.React.createElement(Probe) }));
    const models = current.snapshot!.models;
    const changedChat = { ...base.chatParams, response: { ...base.chatParams.response, streaming: false } };
    await h.React.act(() => current.setChatParams(changedChat));
    let saving!: ReturnType<typeof current.saveAll>;
    await h.React.act(() => { saving = current.saveAll(); });
    await h.React.act(() => current.setFontPreference({ family: "system", size: 16 }));
    const { models: _models, ...settings } = base;
    await h.React.act(async () => {
      gate.resolve({ status, journalId: "non-model", appliedFields: ["chatParams"],
        settings: { ...settings, configRevision: "config:2", chatParams: status === "committed" ? changedChat : base.chatParams } });
      await saving;
    });
    assert.equal(current.snapshot!.models, models);
    assert.equal(current.snapshot!.configRevision, "config:2");
    assert.equal(current.draft!.fontPreference.size, 16);
    assert.equal(current.draft!.chatParams.response?.streaming, false);
    assert.equal(reads, 1);
    assert.deepEqual(commits, status === "committed" ? [{ scope: "settings", fields: ["chatParams"] }] : []);
  } finally { gate.resolve({ status: "rolled_back", snapshot: base }); await h.close(); }
});

for (const kind of ["project", "global", "mixed", "current-running"] as const) test(`技能草稿 ${kind} 按实际修改范围检查运行门禁`, async () => {
  const base = { ...snapshot(), hasRunningTasks: true };
  let writes = 0;
  const h = await harness({ settingsSnapshot: async () => base, saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
    writes += 1;
    const { models: _models, ...settings } = base;
    return { status: "committed", journalId: "project-skills", appliedFields: ["skills"], settings: { ...settings,
      skills: { ...settings.skills, ...input.skills } } };
  } });
  try {
    const { SettingsDraftProvider } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftProvider.js");
    const { useSettingsDraft } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftContext.js");
    let current!: ReturnType<typeof useSettingsDraft>;
    function Probe() { current = useSettingsDraft(); return null; }
    await h.render(h.React.createElement(SettingsDraftProvider, { active: true, projectId: "project", sessionRunning: kind === "current-running",
      onCommitted() {}, onFontPreview() {}, onThemePreview() {}, onNotify() {}, children: h.React.createElement(Probe) }));
    await h.React.act(() => {
      current.setSkills({ globalDefaults: kind === "global" ? { "project:skill": false } : {}, projectOverrides: { "project:skill": false } });
      if (kind === "mixed") current.setChatParams({ ...base.chatParams, temperature: 0.2 });
    });
    await h.React.act(async () => { await current.saveAll(); });
    assert.equal(writes, kind === "project" ? 1 : 0);
  } finally { await h.close(); }
});

for (const tab of ["插件", "MCP 服务器"]) test(`${tab} 直接打开只读取自身目录`, async () => {
  let settingsReads = 0;
  let ownReads = 0;
  const h = await harness({
    settingsSnapshot: async () => { settingsReads += 1; throw new Error("unrelated model catalog offline"); },
    pluginCatalog: async () => { ownReads += 1; return { plugins: [], warnings: [] }; },
    mcpSnapshot: async () => { ownReads += 1; return { servers: [], catalog: { status: "idle", source: "", entries: [], categories: [] }, configRevision: "mcp:1" }; }
  });
  try {
    await h.overlay({ targetTab: tab });
    assert.equal(settingsReads, 0);
    assert.equal(ownReads, 1);
    assert.equal(document.querySelector('.settings-load-state'), null);
  } finally { await h.close(); }
});

test("工具模型保存不阻塞独立分页，切页后仍接收保存结果", async () => {
  const gate = Promise.withResolvers<unknown>();
  const commits: DesktopSettingsSnapshot[] = [];
  let writes = 0;
  const h = await harness({ saveSettings: async () => { writes += 1; return await gate.promise; } });
  try {
    await h.overlay({ targetTab: "通用", onSettingsCommitted: (next: DesktopSettingsSnapshot) => commits.push(next) });
    await h.click('[aria-label="工具模型"]');
    await h.click('.settings-model-picker-option');
    assert.equal(writes, 1);
    await h.click('[data-settings-tab="模型"]');
    assert.equal(document.querySelector(".settings-titlebar h2")?.textContent, "模型供应商");
    await h.click('[data-settings-tab="关于"]');
    assert.equal(document.querySelector(".settings-titlebar h2")?.textContent, "关于");
    await h.React.act(async () => gate.resolve({ status: "committed", journalId: "navigation", appliedFields: ["models"],
      modelSelection: { projectId: "project", hasRunningTasks: false, preferenceRevision: 1, configRevision: "config:2",
        models: { toolModel: undefined, visionModel: undefined, resolvedToolModel: "saved-tool" } } }));
    assert.equal(commits.length, 1, "分页切换不丢失已提交回执");
    assert.equal(commits[0]!.models.resolvedToolModel, "saved-tool");
  } finally { await h.React.act(async () => gate.resolve({ status: "rolled_back", snapshot: snapshot() })); await h.close(); }
});

test("快速对话首帧使用已有偏好，迟到的读取不能覆盖新保存", async () => {
  const read = Promise.withResolvers<{ autoHideOnBlur: boolean; injectScreenContext: boolean; clickThrough: boolean }>();
  const initial = { autoHideOnBlur: true, injectScreenContext: false, clickThrough: false };
  const receipts: typeof initial[] = [];
  const h = await harness({ quickChatSettings: () => read.promise, setQuickChatSettings: async (value: typeof initial) => value });
  try {
    const { SettingsQuickChat } = await import("../src/desktop/renderer/src/components/settings/SettingsQuickChat.js");
    await h.render(h.React.createElement(SettingsQuickChat, { initialSettings: initial, onSettingsChanged: value => receipts.push(value) }));
    assert.equal(document.querySelectorAll('[role="switch"]').length, 3);
    assert.equal(document.querySelector(".settings-load-state"), null);
    await h.click('[aria-label="失焦时自动隐藏"]');
    await h.React.act(async () => read.resolve(initial));
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="失焦时自动隐藏"]')?.checked, false);
    assert.deepEqual(receipts, [{ ...initial, autoHideOnBlur: false }]);
  } finally { await h.close(); }
});

test("快速对话读取失败可重试，写入失败保留待保存值并提供明确重试", async () => {
  const saved = { autoHideOnBlur: true, injectScreenContext: false, clickThrough: false };
  let reads = 0;
  let writes = 0;
  const write = Promise.withResolvers<never>();
  const h = await harness({ quickChatSettings: async () => { if (++reads === 1) throw new Error("读取失败"); return saved; },
    setQuickChatSettings: async (value: typeof saved) => { if (++writes === 1) return await write.promise; return value; } });
  try {
    const { SettingsQuickChat } = await import("../src/desktop/renderer/src/components/settings/SettingsQuickChat.js");
    await h.render(h.React.createElement(SettingsQuickChat));
    await h.click('[aria-label="重新加载快速对话设置"]');
    await h.click('[role="switch"][aria-label="失焦时自动隐藏"]');
    assert.equal(document.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled, true);
    await h.React.act(async () => write.reject(new Error("无法写入偏好")));
    assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /无法写入偏好/u);
    assert.equal(document.querySelector('[role="switch"]')?.getAttribute("aria-checked"), "false");
    assert.equal(document.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled, false);
    await h.click('[aria-label="重试保存快速对话设置"]');
    assert.equal(writes, 2);
    assert.ok(document.querySelector('[role="alert"]') === null, "保存成功后应清除错误");
  } finally { await h.close(); }
});

test("没有项目也能修改外观，偏好保存成功后才更新界面", async () => {
  const saved = Promise.withResolvers<"dark">();
  const writes: string[] = [];
  const previews: string[] = [];
  const h = await harness({ activitySettings: async () => ({ activity: snapshot().activity, configRevision: "config:1" }),
    setThemePreference: async (value: string) => { writes.push(value); return await saved.promise; } });
  try {
    await h.overlay({ workspace: undefined, onThemePreference: (value: string) => previews.push(value), targetTab: "通用" });
    await h.click('input[value="dark"]');
    assert.deepEqual(writes, ["dark"]);
    assert.deepEqual(previews, []);
    assert.equal(document.querySelector<HTMLInputElement>('input[value="dark"]')?.closest('fieldset')?.disabled, true);
    await h.React.act(async () => saved.resolve("dark"));
    assert.deepEqual(previews, ["dark"]);
    assert.equal(document.querySelector('.settings-save-status')?.textContent, "");
    assert.equal(document.querySelector<HTMLButtonElement>('.settings-save-button')?.disabled, true);
  } finally { await h.close(); }
});

test("关闭的模型选择菜单不抢占设置页焦点", async () => {
  const h = await harness();
  try {
    const { SettingsModelPicker } = await import("../src/desktop/renderer/src/components/settings/SettingsModelPicker.js");
    await h.render(h.React.createElement(SettingsModelPicker, { ariaLabel: "模型", groups: [], placeholder: "选择模型", onChange() {} }));
    assert.ok(document.activeElement !== document.querySelector('[aria-label="搜索模型或服务商"]'), "页面加载不应抢占搜索框焦点");
  } finally { await h.close(); }
});

test("设置模型菜单以单行模型 ID 展示，仍可按显示名搜索并选择正确连接", async () => {
  const h = await harness();
  const chosen: Array<string | undefined> = [];
  try {
    const { SettingsModelPicker } = await import("../src/desktop/renderer/src/components/settings/SettingsModelPicker.js");
    const { modelPickerGroups } = await import("../src/desktop/renderer/src/components/settings/settingsModelPickerData.js");
    const models = [
      { alias: "first", displayName: "快速模型", model: "deepseek-v4-flash", provider: "直连" },
      { alias: "second", displayName: "备用模型", model: "deepseek-v4-flash", provider: "中转" }
    ].map(model => ({ ...model, providerType: "openai-compatible", available: true, efforts: [], thinkingLevelMap: {}, defaultThinking: "off" as const }));
    await h.render(h.React.createElement(SettingsModelPicker, {
      ariaLabel: "模型", groups: modelPickerGroups(models), inheritLabel: "使用默认工具模型",
      placeholder: "选择模型", value: "first", onChange: value => chosen.push(value)
    }));
    assert.equal(document.querySelector('.settings-model-picker-trigger-copy')?.textContent, "deepseek-v4-flash");
    await h.click('[aria-label="模型"]');
    assert.deepEqual([...document.querySelectorAll('.settings-model-picker-option-copy')].map(node => node.textContent),
      ["使用默认工具模型", "deepseek-v4-flash", "deepseek-v4-flash"]);
    assert.equal(document.querySelector('.settings-model-picker-option-copy small'), null);
    await h.input('[aria-label="搜索模型或服务商"]', "不存在的模型");
    await h.React.act(() => document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    assert.deepEqual(chosen, [], "没有匹配时 Enter 不应清除当前模型");
    await h.input('[aria-label="搜索模型或服务商"]', "备用模型");
    assert.equal(document.querySelectorAll('.settings-model-picker-option:not(.is-inherit)').length, 1);
    const press = async (key: string): Promise<void> => { await h.React.act(() => document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))); };
    await press("Enter");
    assert.deepEqual(chosen, ["second"], "搜索框 Enter 选择匹配模型，不选择默认项");
    assert.equal(document.querySelector('[aria-label="模型"]')?.getAttribute("aria-expanded"), "false");
    await h.click('[aria-label="模型"]');
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="搜索模型或服务商"]')?.value, "");
    await h.click('.is-inherit');
    assert.deepEqual(chosen, ["second", undefined]);
  } finally { await h.close(); }
});

test("自动工具模型显示实际模型，打开菜单不保存也不发起模型测试", async () => {
  const base = snapshot();
  let saves = 0;
  let tests = 0;
  const h = await harness({ settingsSnapshot: async () => ({ ...base, models: { ...base.models,
    configured: [{ alias: "auto-flash", displayName: "快速模型", provider: "relay", providerType: "openai-compatible",
      model: "deepseek-v4-flash", available: true, efforts: [], thinkingLevelMap: {}, defaultThinking: "off" },
    { alias: "old", displayName: "旧模型", provider: "disabled", providerType: "openai-compatible",
      model: "old-model", available: false, efforts: [], thinkingLevelMap: {}, defaultThinking: "off" }], resolvedToolModel: "auto-flash"
  } }), saveSettings: async () => { saves++; } });
  try {
    await h.overlay({ targetTab: "通用", onTestModelConfiguration: async () => { tests++; return { ok: true }; } });
    assert.match(document.querySelector('#tool-model .settings-model-picker-trigger')?.textContent ?? "", /deepseek-v4-flash.*自动/u);
    await h.click('#tool-model [aria-label="工具模型"]');
    assert.deepEqual([...document.querySelectorAll('.settings-model-picker-option:not(.is-inherit) strong')]
      .map(node => node.textContent), ["deepseek-v4-flash"]);
    assert.equal(saves, 0);
    assert.equal(tests, 0);
    assert.equal(document.querySelector('.is-inherit')?.getAttribute("aria-selected"), "true");
    assert.equal(document.querySelector(".is-inherit")?.textContent, "自动选择");
    assert.match(document.querySelector(".is-inherit")?.getAttribute("title") ?? "", /deepseek-v4-flash/u);
    assert.equal(document.querySelectorAll('[role="option"][aria-selected="true"]').length, 1);
    const panel = document.querySelector('.settings-model-picker-panel');
    assert.ok(panel?.closest('.settings-modal'), "浮层保留设置主题作用域");
    assert.equal(panel.closest('.settings-scroll'), null, "浮层脱离页面滚动区");
    await h.React.act(() => document.querySelector('[aria-label="搜索模型或服务商"]')!.dispatchEvent(new h.dom.window.Event("pointerdown", { bubbles: true })));
    assert.ok(document.querySelector('.settings-model-picker-panel'), "点击浮层内部不应被当作外部点击");
    await h.React.act(() => document.body.dispatchEvent(new h.dom.window.Event("pointerdown", { bubbles: true })));
    assert.equal(document.querySelector('.settings-model-picker-panel'), null);
    assert.equal(saves, 0);
    assert.equal(tests, 0);
  } finally { await h.close(); }
});

test("继承模型不在可选列表时仍展示实际模型，并保留默认来源", async () => {
  const h = await harness();
  try {
    const { SettingsModelPicker } = await import("../src/desktop/renderer/src/components/settings/SettingsModelPicker.js");
    await h.render(h.React.createElement(SettingsModelPicker, {
      ariaLabel: "模型", groups: [], inheritLabel: "使用默认工具模型", inheritDetail: "relay/deepseek-v4-flash",
      placeholder: "使用默认工具模型", onChange() {}
    }));
    assert.equal(document.querySelector('.settings-model-picker-trigger-copy strong')?.textContent, "relay/deepseek-v4-flash");
    assert.equal(document.querySelector('.settings-model-picker-trigger-copy small')?.textContent, "使用默认工具模型");
    await h.click('[aria-label="模型"]');
    assert.equal(document.querySelector('.is-inherit')?.textContent, "使用默认工具模型");
    assert.equal(document.querySelectorAll('.settings-model-picker-option:not(.is-inherit)').length, 0);
  } finally { await h.close(); }
});

test("模型菜单退场期间保留搜索结果并停止选择，重新展开取消退场，减少动态效果立即关闭", async context => {
  const h = await harness();
  const chosen: Array<string | undefined> = [];
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  const mediaListeners = new Set<() => void>();
  const motion = { matches: false, addEventListener: (_: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => mediaListeners.delete(listener) };
  h.dom.window.matchMedia = () => motion as unknown as MediaQueryList;
  h.dom.window.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  h.dom.window.cancelAnimationFrame = id => { frames.delete(id); };
  document.documentElement.style.setProperty("--dropdown-close-dur", "180ms");
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const frame = async () => { await h.React.act(() => {
    const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(0));
  }); };
  try {
    const { SettingsModelPicker } = await import("../src/desktop/renderer/src/components/settings/SettingsModelPicker.js");
    await h.render(h.React.createElement(SettingsModelPicker, {
      ariaLabel: "模型", groups: [{ key: "local", label: "本地", iconTone: "local", options: [
        { value: "first", label: "first-model" }, { value: "second", label: "second-model" }
      ] }], inheritLabel: "使用默认工具模型", placeholder: "选择模型", value: "first", onChange: value => chosen.push(value)
    }));
    await h.click('[aria-label="模型"]');
    await frame();
    await h.input('[aria-label="搜索模型或服务商"]', "second");
    await h.click('.settings-model-picker-option:not(.is-inherit)');
    assert.deepEqual(chosen, ["second"]);
    const panel = document.querySelector('.settings-model-picker-panel');
    assert.ok(panel, "收起时保留浮层以播放退场");
    assert.equal(panel.getAttribute("aria-hidden"), "true");
    assert.ok(panel.hasAttribute("inert"), "退场期间不可再次操作");
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="搜索模型或服务商"]')?.value, "second");
    assert.equal(document.activeElement?.getAttribute("aria-label"), "模型");
    await h.click('.settings-model-picker-option:not(.is-inherit)');
    assert.deepEqual(chosen, ["second"]);
    await h.React.act(() => context.mock.timers.tick(90));
    await h.click('[aria-label="模型"]');
    await frame();
    await h.React.act(() => context.mock.timers.tick(180));
    assert.equal(document.querySelector('.settings-model-picker-panel'), panel, "上次退场不能卸载重新展开的菜单");
    assert.equal(panel.hasAttribute("inert"), false);
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="搜索模型或服务商"]')?.value, "");
    assert.equal(document.activeElement?.getAttribute("aria-label"), "搜索模型或服务商");
    await h.input('[aria-label="搜索模型或服务商"]', "first");
    await h.click('[aria-label="模型"]');
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="搜索模型或服务商"]')?.value, "first", "点击触发器关闭也保留搜索结果直到退场结束");
    await h.React.act(() => context.mock.timers.tick(179));
    assert.equal(document.querySelector('.settings-model-picker-panel'), panel);
    await h.React.act(() => context.mock.timers.tick(1));
    assert.equal(document.querySelector('.settings-model-picker-panel'), null, "退场结束释放节点");
    await h.click('[aria-label="模型"]');
    await frame();
    await h.React.act(() => { motion.matches = true; mediaListeners.forEach(listener => listener()); });
    await h.click('[aria-label="模型"]');
    assert.equal(document.querySelector('.settings-model-picker-panel'), null);
    assert.deepEqual(chosen, ["second"]);
    await h.render(null);
    assert.equal(frames.size, 0);
    assert.equal(mediaListeners.size, 0);
  } finally { await h.close(); context.mock.timers.reset(); }
});

test("Coding Agent 仅解释所选后端，并按连接保存选择", async () => {
  const h = await harness();
  try {
    const { SettingsSubagent } = await import("../src/desktop/renderer/src/components/settings/SettingsSubagent.js");
    const { SettingsDraftContext } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftContext.js");
    const connections = [
      { providerAlias: "worker", providerType: "acp", displayName: "Claude ACP", enabled: true },
      { providerAlias: "codex", providerType: "acp", displayName: "Codex CLI", enabled: true },
      { providerAlias: "gemini", providerType: "acp", displayName: "Gemini CLI", enabled: true },
      { providerAlias: "offline", providerType: "acp", displayName: "Offline ACP", enabled: false }
    ];
    let selected: { model?: string; providerAlias?: string; runtime?: string; enabled?: boolean } | undefined;
    let openProviders = 0;
    const context = { draft: { subagent: { enabled: true, runtime: "auto" }, permission: { mode: "full-access", denyPaths: [] } },
      snapshot: { ...snapshot(), models: { configured: [], connections } }, saveState: "idle",
      setSubagent: (next: typeof selected) => { selected = next; } };
    await h.render(h.React.createElement(SettingsDraftContext.Provider, { value: context as never },
      h.React.createElement(SettingsSubagent, { onOpenProviders: () => { openProviders++; } })));
    const select = document.querySelector<HTMLSelectElement>('[aria-label="默认 Coding Agent"]');
    assert.ok(select);
    assert.equal(select.value, "auto");
    assert.deepEqual([...select.options].map(option => option.textContent), ["自动", "Claude Code", "内置 Agent", "Claude ACP", "Codex CLI", "Gemini CLI", "Offline ACP"]);
    assert.equal(select.querySelector<HTMLOptionElement>('option[value="acp:offline"]')?.disabled, true, "已配置但停用的 Provider 不可选择");
    assert.match(document.querySelector(".settings-subagent-help")?.textContent ?? "", /优先使用本机 Claude Code/u);
    assert.equal(document.querySelectorAll(".settings-subagent-help p").length, 1, "只解释当前选择，其他后端的说明随选择切换");
    assert.match(document.querySelector("#subagent")?.textContent ?? "", /已配置 4 个 ACP 连接/u);
    const selectValue = Object.getOwnPropertyDescriptor(h.dom.window.HTMLSelectElement.prototype, "value")!.set!;
    await h.React.act(() => {
      selectValue.call(select, "acp:gemini");
      select.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    });
    assert.deepEqual(selected, { enabled: true, runtime: "acp", providerAlias: "gemini" });
    await h.click("#subagent .settings-subagent-manage");
    assert.equal(openProviders, 1);

    const noAcp = snapshot();
    let emptyProviderChoice = "";
    const noAcpContext = { draft: { subagent: { enabled: true, runtime: "builtin" }, permission: { mode: "full-access", denyPaths: [] } },
      snapshot: noAcp, saveState: "idle", setSubagent(next: { runtime: string }) { emptyProviderChoice = next.runtime; } };
    await h.render(h.React.createElement(SettingsDraftContext.Provider, { value: noAcpContext as never },
      h.React.createElement(SettingsSubagent, { onOpenProviders() {} })));
    const emptySelect = document.querySelector<HTMLSelectElement>('[aria-label="默认 Coding Agent"]');
    assert.deepEqual([...emptySelect!.options].map(option => option.textContent), ["自动", "Claude Code", "内置 Agent"]);
    assert.match(document.querySelector("#subagent")?.textContent ?? "", /尚未配置 ACP 连接/u);
    assert.match(document.querySelector(".settings-subagent-help")?.textContent ?? "", /沿用当前聊天模型/u);
    assert.doesNotMatch(document.querySelector(".settings-subagent-help")?.textContent ?? "", /Claude Code/u);
    await h.React.act(() => {
      selectValue.call(emptySelect, "auto");
      emptySelect!.dispatchEvent(new h.dom.window.Event("change", { bubbles: true }));
    });
    assert.equal(emptyProviderChoice, "auto");
  } finally { await h.close(); }
});

test("Coding Agent 的管理 Providers 按钮打开模型供应商设置", async () => {
  const h = await harness();
  try {
    await h.overlay({ targetTab: "通用" });
    await h.click("#subagent .settings-subagent-manage");
    assert.equal(document.querySelector(".settings-titlebar h2")?.textContent, "模型供应商");
  } finally { await h.close(); }
});

test("设置模型选择跳过不可用项，Escape 先收起选择再退出详情；关闭态用例未覆盖嵌套返回", async () => {
  const h = await harness();
  const host = document.createElement("div");
  document.body.append(host);
  try {
    const { SettingsModelPicker } = await import("../src/desktop/renderer/src/components/settings/SettingsModelPicker.js");
    const { SettingsDetailLayer } = await import("../src/desktop/renderer/src/components/settings/SettingsDetailLayer.js");
    const { SettingsDetailHostContext } = await import("../src/desktop/renderer/src/components/settings/SettingsDetailHostContext.js");
    let closed = 0;
    await h.render(h.React.createElement(SettingsDetailHostContext.Provider, { value: host },
      h.React.createElement(SettingsDetailLayer, { onClose: () => { closed++; }, children:
        h.React.createElement("section", { role: "dialog", "aria-label": "配置" }, h.React.createElement(SettingsModelPicker, {
          ariaLabel: "模型", placeholder: "选择模型", onChange() {}, groups: [{ key: "local", label: "本地", iconTone: "local", options: [
            { value: "missing", label: "未配置", disabled: true }, { value: "ready", label: "可用模型" }
          ] }]
        }))
      })
    ));
    const trigger = document.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    await h.click('[role="combobox"]');
    const press = async (key: string): Promise<void> => { await h.React.act(() => document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))); };
    await press("ArrowDown");
    assert.equal(document.activeElement?.textContent, "可用模型");
    await press("Escape");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(closed, 0);
    assert.ok(document.activeElement === trigger);
    await press("Escape");
    assert.equal(closed, 1);
  } finally { host.remove(); await h.close(); }
});

test("配色入口和搜索项已移除，旧页面目标返回通用并保留明暗选择", async () => {
  const h = await harness();
  try {
    await h.overlay({ targetTab: "配色" });
    assert.equal(document.querySelector(".settings-titlebar h2")?.textContent, "通用");
    assert.equal(document.querySelector('[data-settings-tab="配色"]'), null);
    assert.equal(document.querySelector(".settings-theme-page"), null);
    assert.deepEqual([...document.querySelectorAll<HTMLInputElement>('#appearance-theme input')].map(input => input.value), ["system", "light", "dark"]);
    await h.input('[aria-label="搜索设置"]', "配色");
    assert.equal(document.querySelector('[aria-label="设置搜索结果"] button'), null);
    await h.input('[aria-label="搜索设置"]', "主题");
    assert.equal(document.querySelector('[aria-label="设置搜索结果"] button')?.textContent?.includes("通用"), true);
  } finally { await h.close(); }
});

test("深浅色切换保留当前分页、未保存修改和内容节点", async () => {
  const h = await harness();
  try {
    const noop = () => {};
    const props = { onNotify: noop, onThemePreference: noop, onFontPreference: noop, onSettingsCommitted: noop, onClose: noop };
    const initial: DesktopAppearanceSnapshot = { themePreference: "dark", fontPreference: { family: "system", size: 14 } };
    await h.overlay(props, initial);
    await h.click('[data-settings-tab="聊天"]');
    const streaming = document.querySelector<HTMLInputElement>('[aria-label="启用流式响应"]');
    assert.ok(streaming);
    assert.equal(streaming.type, "checkbox");
    const original = streaming.checked;
    await h.click('[aria-label="启用流式响应"]');
    const content = document.querySelector(".settings-content");
    assert.ok(content);
    const unsaved = document.querySelector<HTMLInputElement>('[aria-label="启用流式响应"]')?.checked;
    assert.equal(typeof unsaved, "boolean");
    assert.notEqual(unsaved, original);
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /未保存/u);
    for (const mode of ["light", "dark"] as const) {
      await h.overlay(props, { ...initial, themePreference: mode });
      assert.equal(document.documentElement.dataset.theme, mode);
      assert.ok(document.querySelector(".settings-content") === content, `${mode}: 切换明暗不应重挂载设置内容`);
      assert.equal(document.querySelector('.settings-titlebar h2')?.textContent, "聊天偏好", mode);
      assert.equal(document.querySelector<HTMLInputElement>('[aria-label="启用流式响应"]')?.checked, unsaved, mode);
      assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /未保存/u);
    }
    await h.overlay(props, initial);
    assert.ok(document.querySelector(".settings-content") === content, "切换明暗不应重挂载设置内容");
    assert.equal(document.querySelector('.settings-titlebar h2')?.textContent, "聊天偏好");
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="启用流式响应"]')?.checked, unsaved);
  } finally { await h.close(); }
});

function skillCatalog(): DesktopSkillCatalogSnapshot {
  const skill = (name: string, scope: DesktopSkillCatalogEntry["scope"]): DesktopSkillCatalogEntry => ({
    id: name, ref: `${scope}:${name}`, name, scope, description: `Use ${name} for a repeatable workflow.`,
    source: scope === "builtin" ? "builtin" : "biny", precedence: 0, engine: "biny", linkedEngines: ["biny"],
    absolutePath: `/tmp/${scope}/${name}`, mdPath: `/tmp/${scope}/${name}/SKILL.md`,
    files: [{ name: "SKILL.md", path: "SKILL.md", kind: "file", size: 100 }], frontmatter: { name }
  });
  const skills = [skill("project-workflow", "project"), skill("global-workflow", "global"), skill("report", "builtin"), skill("diary", "builtin")];
  return { skills, inventory: skills, unmanagedSkills: [], plugins: [], warnings: [], diagnostics: [] };
}

test("保留扩展页状态的容器传递可收缩高度，技能页可滚动且隐藏页不占空间；分组测试未检查滚动样式装配", async () => {
  const h = await harness({ skillCatalog: async () => skillCatalog(),
    pluginRegistry: async () => ({ registryUrl: "", stale: false, plugins: [] }) });
  try {
    for (const file of ["desktop-v2.css", "biny.css", "settings.css"]) {
      const style = document.createElement("style");
      style.textContent = await readFile(new URL(`../src/desktop/renderer/src/styles/${file}`, import.meta.url), "utf8");
      document.head.append(style);
    }
    await h.overlay();
    await h.click('[data-settings-tab="技能"]');
    const skills = document.querySelector<HTMLElement>('#settings-extensions-skills')!;
    const page = skills.parentElement!;
    const computed = (element: Element) => h.dom.window.getComputedStyle(element);
    assert.equal(computed(page).display, "flex", "页面容器必须将可用高度传递给扩展内容");
    assert.equal(computed(page).flexDirection, "column", "扩展内容应沿高度撑满，避免 height: 0 在横向布局中压扁页面");
    assert.equal(computed(page).flexGrow, "1");
    assert.equal(computed(page).minHeight, "0px");
    assert.equal(computed(skills).flexGrow, "1");
    assert.equal(computed(skills).overflow, "auto", "提取设置与技能列表共用滚动区域");
    assert.equal(computed(skills.querySelector('.settings-extension-scroll')!).overflow, "visible");
    await h.input('[aria-label="搜索技能名称、描述或路径"]', "report");
    await h.click('[data-settings-tab="插件"]');
    assert.equal(computed(page).display, "none", "保留状态的隐藏页面不能挤占当前页");
    const plugins = document.querySelector<HTMLElement>('#settings-extensions-plugins')!;
    assert.equal(Number.parseFloat(computed(plugins.parentElement!).marginTop), 0, "隐藏的技能页不能给插件页添加顶部组间距");
    assert.equal(computed(plugins.parentElement!).display, "flex");
    assert.equal(computed(plugins).flexGrow, "1");
    // 插件页与技能页一样整页滚动：工具栏和卡片共用一个滚动条位置，右缘对齐。
    assert.equal(computed(plugins).overflow, "auto", "插件页应整页滚动");
    assert.equal(computed(plugins.querySelector('.settings-plugin-list')!).overflow, "visible", "插件列表不能再单独滚动");
    await h.click('[data-settings-tab="技能"]');
    assert.equal(document.querySelector('#settings-extensions-skills'), skills);
    assert.equal(computed(page).display, "flex");
    assert.equal(computed(plugins.parentElement!).display, "none");
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="搜索技能名称、描述或路径"]')!.value, "report");
  } finally { await h.close(); }
});

test("重新进入技能设置读取更新后的目录与英文描述，保留搜索；首次加载测试无法发现常驻页的旧快照", async () => {
  let current = skillCatalog();
  current.skills[0]!.description = "旧的中文描述";
  let reads = 0;
  const h = await harness({ skillCatalog: async () => { reads += 1; return structuredClone(current); },
    pluginRegistry: async () => ({ registryUrl: "", stale: false, plugins: [] }) });
  try {
    await h.overlay();
    await h.click('[data-settings-tab="技能"]');
    const page = document.querySelector('#settings-extensions-skills');
    assert.match(page?.textContent ?? "", /旧的中文描述/u);
    await h.input('[aria-label="搜索技能名称、描述或路径"]', "workflow");
    await h.click('[data-settings-tab="关于"]');
    const beforeReturn = reads;
    current = skillCatalog();
    current.skills.push({ ...current.skills[0]!, id: "new-workflow", ref: "builtin:new-workflow", name: "new-workflow", scope: "builtin", source: "builtin" });
    await h.click('[data-settings-tab="技能"]');
    assert.equal(reads, beforeReturn + 1, "重新进入常驻页面必须重新读取目录");
    assert.equal(document.querySelector('#settings-extensions-skills'), page, "刷新不能重挂载并丢失页面状态");
    assert.doesNotMatch(page?.textContent ?? "", /旧的中文描述/u);
    assert.match(page?.textContent ?? "", /new-workflow/u);
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="搜索技能名称、描述或路径"]')!.value, "workflow");
    const beforeClose = reads;
    await h.overlay({ open: false });
    assert.equal(reads, beforeClose, "设置关闭时不加载隐藏目录");
    current.skills[0]!.description = "Updated again while settings were closed";
    await h.overlay({ open: true });
    assert.equal(reads, beforeClose + 1);
    assert.match(page?.textContent ?? "", /Updated again while settings were closed/u);
  } finally { await h.close(); }
});

test("技能设置按内置、全局、项目展示，搜索保留来源分组与匹配数量", async () => {
  const h = await harness({ skillCatalog: async () => skillCatalog() });
  try {
    await h.overlay();
    await h.input('[aria-label="搜索设置"]', "skill");
    await h.click('[aria-label="设置搜索结果"] button');
    assert.deepEqual([...document.querySelectorAll('.settings-extension-group-title h3')].map(node => node.textContent), ["内置技能", "全局技能", "项目技能"]);
    assert.deepEqual([...document.querySelectorAll('[aria-label="内置技能"] h4')].map(node => node.textContent), ["diary", "report"]);
    assert.equal(document.querySelector('[aria-label="内置技能"] .settings-extension-group-title span')?.textContent, "2");
    assert.match(document.querySelector('.settings-extension-list-heading')?.textContent ?? "", /4 个技能/u);
    await h.input('[aria-label="搜索技能名称、描述或路径"]', "REPORT");
    assert.deepEqual([...document.querySelectorAll('.settings-extension-group-title h3')].map(node => node.textContent), ["内置技能"]);
    assert.match(document.querySelector('.settings-extension-list-heading')?.textContent ?? "", /1 \/ 4/u);
    await h.input('[aria-label="搜索技能名称、描述或路径"]', "/tmp/global/");
    assert.deepEqual([...document.querySelectorAll('.settings-extension-group-title h3')].map(node => node.textContent), ["全局技能"]);
    await h.input('[aria-label="搜索技能名称、描述或路径"]', "no-matching-skill");
    assert.equal(document.querySelectorAll('.settings-extension-group-title').length, 0);
    assert.match(document.querySelector('[aria-label="技能列表"]')?.textContent ?? "", /没有匹配/u);
  } finally { await h.close(); }
});

test("恢复自动输出额度清除全局覆盖并保留温度，原有手填数字不能阻止恢复模型默认", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "biny-settings-auto-output-"));
  const credentials = { persistent: false, get: async () => undefined, set: async () => {}, delete: async () => {} };
  const config = structuredClone(defaultConfig);
  config.chat.maxOutputTokens = 8192;
  config.chat.temperature = 0.3;
  await saveConfigFile(directory, config);
  const store = new DesktopConfigStore(directory, credentials);
  const before = await store.loadVersioned();
  const initial = { ...snapshot(), configRevision: before.revision, chatParams: before.config.chat };
  const writes: DesktopSettingsSaveInput[] = [];
  let saving: ReturnType<DesktopConfigStore["saveVersioned"]> | undefined;
  const settingsView = await harness({
    settingsSnapshot: async () => initial,
    saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
      writes.push(input);
      const payload = settingsSaveInputSchema.parse(JSON.parse(JSON.stringify(input)));
      const candidate = structuredClone(before.config);
      candidate.chat = payload.chatParams!;
      saving = store.saveVersioned(candidate, payload.expectedConfigRevision!);
      const saved = await saving;
      return { status: "committed", journalId: "test", appliedFields: ["chatParams"], snapshot: { ...initial, configRevision: saved.revision, chatParams: saved.config.chat } };
    }
  });
  try {
    await settingsView.overlay({ targetTab: "聊天" });
    assert.equal(document.querySelector<HTMLInputElement>("#chat-max-output-tokens")?.value, "8192");
    await settingsView.click('[aria-label="恢复自动输出额度"]');
    assert.equal(document.querySelector<HTMLInputElement>("#chat-max-output-tokens")?.value, "");
    assert.match(document.querySelector(".chat-params-settings")?.textContent ?? "", /自动跟随当前模型/u);
    await settingsView.click(".settings-save-button");
    assert.ok(saving);
    await settingsView.React.act(async () => { await saving; });
    assert.equal(writes.length, 1);
    assert.equal(writes[0]?.chatParams?.maxOutputTokens, undefined);
    assert.equal(writes[0]?.chatParams?.temperature, 0.3);
    assert.equal(document.querySelector('[aria-label="恢复自动输出额度"]'), null);
    const expected = structuredClone(before.config.chat);
    delete expected.maxOutputTokens;
    assert.deepEqual((await loadConfigFile(directory)).chat, expected);
  } finally { await settingsView.close(); await rm(directory, { recursive: true, force: true }); }
});

test("自动技能提取与技能开关进入统一草稿，保存时保留聊天参数与来源继承", async () => {
  const initial = snapshot();
  initial.chatParams.temperature = 0.3;
  initial.skills.globalDefaults["builtin:diary"] = false;
  const writes: DesktopSettingsSaveInput[] = [];
  const h = await harness({ settingsSnapshot: async () => initial, skillCatalog: async () => skillCatalog(),
    readSkillFile: async () => ({ path: "/tmp/builtin/diary/SKILL.md", content: "# Diary\nReusable workflow.", binary: false, truncated: false, bytes: 27 }),
    skillVersion: async () => undefined,
    saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
      writes.push(input);
      return { status: "committed", journalId: "test", appliedFields: ["skills", "chatParams"], snapshot: { ...initial, chatParams: input.chatParams } };
    } });
  try {
    await h.overlay();
    await h.input('[aria-label="搜索设置"]', "自动技能提取");
    await h.click('[aria-label="设置搜索结果"] button');
    assert.equal(document.querySelector('.settings-titlebar h2')?.textContent, "技能");
    const skillList = document.querySelector('[aria-label="技能列表"]')!;
    const extraction = document.querySelector('#skill-extraction')!;
    assert.equal(skillList.contains(extraction), false, "自动提取独立于技能列表滚动区");
    assert.ok(extraction.compareDocumentPosition(document.querySelector('.settings-extension-list-heading')!) & 4, "自动提取位于技能数量、操作栏和搜索框上方");
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="启用自动技能提取"]')?.checked, true);
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="最少工具调用次数"]')?.value, "5");
    assert.equal(document.querySelectorAll('#skill-extraction p').length, 0, "标题与阈值标签已说明用途，不重复添加说明段落");
    assert.equal(document.querySelector('[aria-label="启用技能 diary"]')?.getAttribute("aria-checked"), "false");
    await h.click('[aria-label="启用技能 diary"]');
    assert.equal(document.querySelector('[aria-label="停用技能 diary"]')?.getAttribute("aria-checked"), "true");
    const card = document.querySelector('[aria-label="停用技能 diary"]')?.closest('article');
    assert.ok(card);
    assert.deepEqual([...card.querySelectorAll('.settings-skill-card-footer button')].map(node => node.textContent), ["查看内容"]);
    assert.equal(card.querySelector('.settings-skill-card-heading')?.textContent, "diary");
    await h.click('[aria-label="内置技能"] .settings-skill-content-toggle');
    assert.match(document.querySelector('[aria-label="diary 内容"]')?.textContent ?? "", /Reusable workflow/u);
    const restore = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="diary 内容"] button')].find(button => button.textContent === "恢复继承");
    assert.ok(restore, "展开内容后仍可管理继承状态");
    await h.React.act(() => restore.click());
    assert.equal(document.querySelector('[aria-label="启用技能 diary"]')?.getAttribute("aria-checked"), "false");
    await h.click('[aria-label="启用技能 diary"]');
    await h.input('[aria-label="最少工具调用次数"]', "9");
    await h.click('[aria-label="启用自动技能提取"]');
    assert.ok(document.querySelector('[aria-label="最少工具调用次数"]') === null, "关闭后收起阈值控件");
    assert.equal(writes.length, 0, "开关与阈值应等待统一保存");
    await h.click('.settings-save-button');
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0]?.chatParams?.skillExtraction, { enabled: false, minToolCalls: 9 });
    assert.equal(writes[0]?.chatParams?.temperature, 0.3);
    assert.deepEqual(writes[0]?.skills, { globalDefaults: { "builtin:diary": false }, projectOverrides: { "builtin:diary": true } });
  } finally { await h.close(); }
});

test("图标入口只给没有自带品牌图标的服务商：内置服务商用自带的，自定义服务商才可选", async () => {
  const base = snapshot();
  const deepseek = providerCatalog.find((item) => item.id === "deepseek");
  assert.ok(deepseek?.baseUrl, "目录里应当有 DeepSeek 的接入地址");
  const builtIn = { providerAlias: "deepseek", providerType: deepseek.value, baseUrl: deepseek.baseUrl, requiresApiKey: true, hasCredential: true };
  const custom = { providerAlias: "我的中转站", providerType: "openai-compatible", displayName: "我的中转站", baseUrl: "https://relay.example.com/v1", requiresApiKey: true, hasCredential: true };
  // 先把图标数据灌进缓存，这样列表行的品牌标首帧就画得出来（不必等动态 import）。
  await loadProviderIconData();
  const h = await harness({ settingsSnapshot: async () => ({ ...base, models: { ...base.models, connections: [builtIn, custom] } }) });
  try {
    await h.overlay({ targetTab: "模型" });
    const rows = [...document.querySelectorAll<HTMLButtonElement>(".provider-row")];
    const rowFor = (needle: string): HTMLButtonElement => {
      const row = rows.find((element) => (element.textContent ?? "").includes(needle));
      assert.ok(row, "列表里应当有 " + needle + " 这一行（实际：" + rows.map((element) => element.textContent).join(" / ") + "）");
      return row;
    };

    // 内置服务商：画它自带的品牌图标，并且没有图标选择入口。
    await h.React.act(async () => { rowFor("DeepSeek").click(); });
    assert.equal(
      document.querySelector(".provider-row.is-active svg.provider-logo")?.getAttribute("viewBox"),
      PROVIDER_ICON_DATA.DeepSeek!.vb,
      "DeepSeek 这一行应当画它自带的品牌图标"
    );
    assert.equal(document.querySelector('label[for$="-icon"]'), null, "自带图标的服务商不该有图标选择入口");
    const pane = document.querySelector(".provider-detail-pane");
    assert.ok(document.querySelector('label[for$="-api-key"]'), "面板其它字段照常出现（面板实际内容：" + (pane?.textContent ?? "空").slice(0, 400) + "）");

    // 自定义服务商（没有品牌）：才给选择入口。
    await h.React.act(async () => { rowFor("我的中转站").click(); });
    assert.ok(document.querySelector('label[for$="-icon"]'), "自定义服务商应当能选图标");
  } finally { await h.close(); }
});

test("工具模型选择器只显示模型 ID 一行，并画服务商自己的图标", async () => {
  await loadProviderIconData();
  const base = snapshot();
  const freeRelay = {
    providerAlias: "free", providerType: "openai-compatible", displayName: "free",
    icon: "Apple", baseUrl: "http://127.0.0.1:3425/v1", requiresApiKey: true, hasCredential: true
  };
  const model = {
    alias: "free-deepseek", displayName: "Deepseek-V4.1-Flash", provider: "free",
    providerType: "openai-compatible", model: "workbuddy-ai/deepseek-v4.1-flash",
    baseUrl: "http://127.0.0.1:3425/v1", efforts: [], thinkingLevelMap: {}, defaultThinking: "off", showInPicker: true, available: true
  };
  const h = await harness({
    settingsSnapshot: async () => ({
      ...base,
      models: {
        ...base.models, connections: [freeRelay], configured: [model],
        toolModel: "free-deepseek", resolvedToolModel: "free-deepseek"
      } as never
    })
  });
  try {
    await h.overlay({ targetTab: "通用" });
    const trigger = document.querySelector<HTMLElement>("#tool-model .settings-model-picker-trigger");
    assert.ok(trigger, "工具模型卡片里应当有选择器");
    const copy = trigger.querySelector(".settings-model-picker-trigger-copy");
    assert.equal(copy?.children.length, 1, "选择器只显示一行（实际：" + (copy?.textContent ?? "") + "）");
    assert.equal(copy?.textContent, "workbuddy-ai/deepseek-v4.1-flash", "显示实际模型 ID，显示名用于搜索和悬停详情");
    assert.doesNotMatch(trigger.textContent ?? "", /free/u, "不该再把服务商名当第二行显示");
    assert.doesNotMatch(document.querySelector("#tool-model")?.textContent ?? "", /当前使用/u, "不再回显「当前使用」");
    // 比 innerHTML 而不是 viewBox：Apple 和兜底字形的 viewBox 都是 "0 0 24 24"，只比那个等于没比。
    const logo = document.querySelector("#tool-model .settings-model-picker-provider-mark .provider-logo");
    assert.equal(
      logo?.innerHTML,
      PROVIDER_ICON_DATA.Apple!.body,
      "自定义服务商应当画用户在服务商页挑的那个图标（实际画的是：" + (logo?.innerHTML ?? "(没有图标)") + "）"
    );
  } finally { await h.close(); }
});

test("视觉模型只列出可用且明确支持图片输入的已启用 API 模型", async () => {
  const base = snapshot();
  const model = (alias: string, provider: string, vision: boolean | undefined, extra: Record<string, unknown> = {}) => ({
    alias, displayName: alias, provider, providerType: "openai-compatible", model: alias,
    capabilities: vision === undefined ? {} : { vision }, available: true, showInPicker: true,
    efforts: [], thinkingLevelMap: {}, defaultThinking: "off", ...extra
  });
  const configured = [
    model("vision-good", "vision", true),
    model("text-only", "vision", false),
    model("vision-unknown", "vision", undefined),
    model("vision-unavailable", "vision", true, { available: false }),
    model("vision-hidden", "vision", true, { showInPicker: false }),
    model("vision-disabled-provider", "disabled", true),
    model("vision-acp", "worker", true, { providerType: "acp" })
  ];
  const settings = {
    ...base,
    models: {
      ...base.models,
      configured,
      connections: [
        { providerAlias: "vision", providerType: "openai-compatible", enabled: true, requiresApiKey: true, hasCredential: true },
        { providerAlias: "disabled", providerType: "openai-compatible", enabled: false, requiresApiKey: true, hasCredential: true },
        { providerAlias: "worker", providerType: "acp", enabled: true, requiresApiKey: false, hasCredential: true }
      ],
      visionModel: "text-only"
    } as never
  };
  const writes: Array<{ visionModel?: { alias?: string } }> = [];
  const context = {
    snapshot: settings,
    saveState: "clean",
    saveModels: async (input: { visionModel?: { alias?: string } }) => { writes.push(input); return undefined; }
  };
  const h = await harness();
  try {
    const { SettingsDraftContext } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftContext.js");
    const { SettingsVisionModel } = await import("../src/desktop/renderer/src/components/settings/SettingsVisionModel.js");
    await h.render(h.React.createElement(SettingsDraftContext.Provider, { value: context as never }, h.React.createElement(SettingsVisionModel, { onNotify() {} })));
    assert.equal(writes.length, 0, "打开设置不能自动清除旧的无视觉能力配置");
    await h.click('[aria-label="视觉模型"]');
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    assert.deepEqual(options.map(option => option.textContent?.trim()), ["vision-good"]);
    assert.ok(!options.some(option => option.textContent?.includes("text-only")), "旧的无视觉能力模型不得作为选项出现");
    await h.React.act(async () => options.find(option => option.textContent?.includes("vision-good"))?.click());
    assert.deepEqual(writes, [{ upserts: [], removeAliases: [], visionModel: { alias: "vision-good" } }]);
  } finally { await h.close(); }
});
test("视觉模型开关独立保存，关闭隐藏选择并在重新打开设置后保留模型，失败保留原状态", async () => {
  const base = snapshot();
  base.models.visionModel = "remembered-vision";
  let enabled = false;
  let fail = false;
  const firstSave = Promise.withResolvers<void>();
  const writes: DesktopSettingsSaveInput[] = [];
  const current = () => ({ ...base, models: { ...base.models, visionModelEnabled: enabled } });
  const h = await harness({ settingsSnapshot: async () => current(),
    saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
      writes.push(input);
      if (writes.length === 1) await firstSave.promise;
      if (fail) return { status: "rolled_back", message: "未能保存视觉开关", snapshot: current() };
      enabled = input.models!.visionModelEnabled!;
      return { status: "committed", journalId: "vision-switch", appliedFields: ["models"], modelSelection: {
        projectId: base.projectId, hasRunningTasks: false, preferenceRevision: base.preferenceRevision,
        configRevision: `switch:${writes.length}`, models: { toolModel: base.models.toolModel,
          resolvedToolModel: base.models.resolvedToolModel, visionModel: "remembered-vision", visionModelEnabled: enabled }
      } };
    }
  });
  const toggle = () => document.querySelector<HTMLInputElement>('[role="switch"][aria-label="启用视觉模型"]')!;
  try {
    await h.overlay({ targetTab: "通用" });
    assert.equal(toggle().checked, false);
    assert.equal(document.querySelector('[role="combobox"][aria-label="视觉模型"]'), null);
    await h.click('[aria-label="启用视觉模型"]');
    assert.equal(toggle().disabled, true, "等待保存时不能重复切换");
    assert.deepEqual(writes[0]!.models, { upserts: [], removeAliases: [], visionModelEnabled: true });
    await h.React.act(async () => firstSave.resolve());
    assert.equal(toggle().checked, true);
    assert.equal(document.querySelector('[aria-label="视觉模型"]')?.textContent, "remembered-vision");
    fail = true;
    await h.click('[aria-label="启用视觉模型"]');
    assert.equal(toggle().checked, true);
    assert.equal(toggle().disabled, false);
    assert.match(document.querySelector('#vision-model [role="alert"]')?.textContent ?? "", /未能保存视觉开关/u);
    fail = false;
    await h.click('[aria-label="启用视觉模型"]');
    assert.equal(toggle().checked, false);
    assert.equal(document.querySelector('[aria-label="视觉模型"]'), null);
    assert.deepEqual(writes[2]!.models, { upserts: [], removeAliases: [], visionModelEnabled: false });
    await h.render(null);
    await h.overlay({ targetTab: "通用" });
    assert.equal(toggle().checked, false);
    await h.click('[aria-label="启用视觉模型"]');
    assert.equal(toggle().checked, true);
    assert.equal(document.querySelector('[aria-label="视觉模型"]')?.textContent, "remembered-vision");
  } finally { firstSave.resolve(); await h.close(); }
});

test("通用设置按工具模型、视觉模型、Coding Agent 顺序显示模型卡片", async () => {
  const h = await harness();
  try {
    await h.overlay({ targetTab: "通用" });
    const cards = [...document.querySelectorAll<HTMLElement>(".settings-general > section")]
      .map(section => section.id).filter(id => ["tool-model", "vision-model", "subagent"].includes(id));
    assert.deepEqual(cards, ["tool-model", "vision-model", "subagent"]);
  } finally { await h.close(); }
});

test("关闭握手只同步实际变化的布尔状态，保留无效草稿、保存中与关闭状态", async () => {
  const initial = snapshot();
  const committed = Promise.withResolvers<DesktopSettingsSnapshot>();
  const projections: Array<{ dirty: boolean; canSave: boolean; open: boolean }> = [];
  const h = await harness({ settingsSnapshot: async () => initial,
    updateSettingsDraftState: async (value: typeof projections[number]) => { projections.push(value); },
    saveSettings: async () => ({ status: "committed", journalId: "projection", appliedFields: ["subagent"], snapshot: await committed.promise })
  });
  try {
    const { SettingsDraftProvider } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftProvider.js");
    const { useSettingsDraft } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftContext.js");
    let context: ReturnType<typeof useSettingsDraft>;
    function Probe() { context = useSettingsDraft(); return null; }
    const props = { projectId: "project", sessionRunning: false,
      onCommitted() {}, onFontPreview() {}, onNotify() {}, onThemePreview() {}, children: h.React.createElement(Probe) };
    await h.render(h.React.createElement(SettingsDraftProvider, { ...props, active: true }));
    projections.length = 0;
    await h.React.act(async () => context!.setThemePreference("dark"));
    assert.deepEqual(projections, [{ dirty: true, canSave: true, open: true }], "首次编辑只发送一次实际状态");
    await h.React.act(async () => context!.setFontPreference({ ...initial.fontPreference, size: 15 }));
    assert.equal(context!.dirtyCount, 2);
    await h.React.act(async () => context!.setThemePreference(initial.themePreference));
    assert.equal(context!.dirtyCount, 1);
    assert.equal(projections.length, 1, "待保存字段数量变化不重复同步相同状态");
    await h.React.act(async () => context!.setFontPreference(initial.fontPreference));
    assert.deepEqual(projections.slice(1), [{ dirty: false, canSave: false, open: true }]);
    await h.React.act(async () => context!.setSubagent({ enabled: true, runtime: "codex" }));
    await h.React.act(async () => context!.setSubagent({ enabled: true, runtime: "codex", model: "configured-model" }));
    let saving: ReturnType<typeof context.saveAll> | undefined;
    await h.React.act(async () => { saving = context!.saveAll(); });
    assert.deepEqual(projections.slice(2), [
      { dirty: true, canSave: false, open: true },
      { dirty: true, canSave: true, open: true },
      { dirty: true, canSave: false, open: true }
    ], "无效、可保存与保存中的状态变化不能被去重掉");
    await h.React.act(async () => {
      committed.resolve({ ...initial, configRevision: "config:2", subagent: { enabled: true, runtime: "codex", model: "configured-model" } });
      await saving;
    });
    await h.render(h.React.createElement(SettingsDraftProvider, { ...props, active: false }));
    assert.deepEqual(projections.slice(5), [
      { dirty: false, canSave: false, open: true },
      { dirty: false, canSave: false, open: false }
    ]);
  } finally { committed.resolve(initial); await h.close(); }
});

test("保存响应保留等待期间修改的聊天草稿，再次保存使用新的修订号", async () => {
  const initial = snapshot();
  const originalStreaming = initial.chatParams.response?.streaming ?? true;
  const saved = Promise.withResolvers<DesktopSettingsSnapshot>();
  const writes: DesktopSettingsSaveInput[] = [];
  const projections: Array<{ dirty: boolean; canSave: boolean; open: boolean }> = [];
  const h = await harness({ settingsSnapshot: async () => initial,
    updateSettingsDraftState: async (value: typeof projections[number]) => { projections.push(value); },
    saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
      writes.push(input);
      const committed = writes.length === 1 ? await saved.promise : {
        ...initial, configRevision: "config:3", chatParams: input.chatParams!
      };
      return { status: "committed", journalId: "test", appliedFields: ["chatParams"], snapshot: committed };
    } });
  try {
    await h.overlay({ targetTab: "聊天" });
    await h.click('[aria-label="启用流式响应"]');
    await h.click('.settings-save-button');
    assert.equal(writes.length, 1);
    assert.equal(writes[0]?.chatParams?.response?.streaming, !originalStreaming);
    assert.equal(document.querySelector<HTMLButtonElement>('.settings-save-button')?.disabled, true);
    await h.click('[aria-label="启用流式响应"]');
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="启用流式响应"]')?.checked, originalStreaming);
    await h.React.act(async () => saved.resolve({ ...initial, configRevision: "config:2", chatParams: writes[0]!.chatParams! }));
    assert.equal(document.querySelector<HTMLInputElement>('[aria-label="启用流式响应"]')?.checked, originalStreaming,
      "保存的旧响应不得覆盖请求发出后用户已作出的更新");
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /未保存/u);
    assert.deepEqual(projections.at(-1), { dirty: true, canSave: true, open: true });
    await h.click('.settings-save-button');
    assert.equal(writes.length, 2);
    assert.equal(writes[1]?.expectedConfigRevision, "config:2");
    assert.equal(writes[1]?.chatParams?.response?.streaming, originalStreaming);
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /无待保存更改/u);
    assert.deepEqual(projections.at(-1), { dirty: false, canSave: false, open: true });
  } finally { await h.close(); }
});

test("保存期间跨页编辑保留，已提交字段跟随后端归一化且关闭仍需明确确认", async () => {
  const initial = snapshot();
  const saved = Promise.withResolvers<DesktopSettingsSnapshot>();
  const writes: DesktopSettingsSaveInput[] = [];
  let closes = 0;
  const h = await harness({ settingsSnapshot: async () => initial,
    saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
      writes.push(input);
      return { status: "committed", journalId: "test", appliedFields: ["chatParams"], snapshot: await saved.promise };
    } });
  try {
    await h.overlay({ targetTab: "聊天", onClose: () => { closes += 1; } });
    await h.click('[aria-label="启用流式响应"]');
    await h.click('.settings-save-button');
    const web = [...document.querySelectorAll<HTMLButtonElement>('.settings-nav-list button')].find(button => button.textContent === "网络搜索");
    assert.ok(web);
    await h.React.act(() => web.click());
    await h.click('[aria-label="可视化 Agent 浏览"]');
    await h.click('[aria-label="关闭设置"]');
    assert.equal(h.confirmations.length, 0, "保存期间暂不询问丢弃尚在提交中的设置");
    const committed = { ...initial, configRevision: "config:2", chatParams: { ...writes[0]!.chatParams!, temperature: 0.4 } };
    await h.React.act(async () => saved.resolve(committed));
    assert.equal(h.confirmations.length, 1, "提交后仍存在新草稿，关闭必须确认");
    assert.equal(closes, 0, "取消关闭不丢弃新编辑");
    assert.equal(document.querySelector('[aria-label="可视化 Agent 浏览"]')?.getAttribute("aria-checked"), String(!initial.webSearch.visibleBrowsing));
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /未保存/u);
    h.dom.window.confirm = () => true;
    await h.click('[aria-label="关闭设置"]');
    assert.equal(closes, 1);
    assert.equal(document.querySelector('[aria-label="可视化 Agent 浏览"]')?.getAttribute("aria-checked"), String(initial.webSearch.visibleBrowsing));
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /无待保存更改/u);
    assert.equal(writes.length, 1, "明确丢弃不触发新保存");
  } finally { await h.close(); }
});

test("跨页新编辑重试只保存剩余字段，不重复提交已归一化的聊天参数", async () => {
  const initial = snapshot();
  const saved = Promise.withResolvers<DesktopSettingsSnapshot>();
  const writes: DesktopSettingsSaveInput[] = [];
  let committed = initial;
  const h = await harness({ settingsSnapshot: async () => initial,
    saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
      writes.push(input);
      committed = writes.length === 1 ? await saved.promise : {
        ...committed, configRevision: "config:3", webSearch: { ...committed.webSearch, ...input.webSearch }
      };
      return { status: "committed", journalId: "test", appliedFields: [], snapshot: committed };
    } });
  try {
    await h.overlay({ targetTab: "聊天" });
    await h.click('[aria-label="启用流式响应"]');
    await h.click('.settings-save-button');
    const web = [...document.querySelectorAll<HTMLButtonElement>('.settings-nav-list button')].find(button => button.textContent === "网络搜索");
    assert.ok(web);
    await h.React.act(() => web.click());
    await h.click('[aria-label="可视化 Agent 浏览"]');
    await h.React.act(async () => saved.resolve({ ...initial, configRevision: "config:2", chatParams: { ...writes[0]!.chatParams!, temperature: 0.4 } }));
    await h.click('.settings-save-button');
    assert.equal(writes.length, 2);
    assert.equal(writes[1]?.expectedConfigRevision, "config:2");
    assert.equal(writes[1]?.chatParams, undefined, "服务端归一化后的已提交组不应再次作为旧值提交");
    assert.equal(writes[1]?.webSearch?.visibleBrowsing, !initial.webSearch.visibleBrowsing);
    assert.equal(committed.chatParams.temperature, 0.4);
    assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /无待保存更改/u);
  } finally { await h.close(); }
});

for (const response of ["rejected", "conflict"] as const) {
  test(`保存${response}仍保留等待期间的新选择并允许重试`, async () => {
    const initial = snapshot();
    const saved = Promise.withResolvers<unknown>();
    const writes: DesktopSettingsSaveInput[] = [];
    const h = await harness({ settingsSnapshot: async () => initial,
      saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
        writes.push(input);
        if (writes.length === 1) return await saved.promise;
        return { status: "committed", journalId: "test", appliedFields: [], snapshot: { ...initial, chatParams: input.chatParams! } };
      } });
    try {
      await h.overlay({ targetTab: "聊天" });
      await h.click('[aria-label="启用流式响应"]');
      await h.click('.settings-save-button');
      await h.click('[aria-label="显示令牌使用情况"]');
      const latest = document.querySelector<HTMLInputElement>('[aria-label="显示令牌使用情况"]')!.checked;
      await h.React.act(async () => {
        if (response === "rejected") saved.reject(new Error("写入失败"));
        else saved.resolve({ status: "rolled_back", snapshot: { ...initial, configRevision: "config:2" }, draftRetained: true, message: "配置冲突" });
      });
      assert.equal(document.querySelector<HTMLInputElement>('[aria-label="显示令牌使用情况"]')?.checked, latest);
      assert.match(document.querySelector('.settings-page-footer [role="alert"]')?.textContent ?? "", /写入失败|配置冲突/u);
      await h.click('.settings-save-button');
      assert.equal(writes.length, 2);
      assert.equal(writes[1]?.expectedConfigRevision, response === "conflict" ? "config:2" : "config:1");
      assert.equal(writes[1]?.chatParams?.response?.showTokenUsage, latest);
      assert.match(document.querySelector('.settings-page-footer')?.textContent ?? "", /无待保存更改/u);
    } finally { await h.close(); }
  });
}

for (const response of ["committed", "rejected", "conflict"] as const) {
  test(`项目切换后忽略旧项目的${response}保存响应`, async () => {
    const initial = snapshot();
    const next = { ...snapshot(), projectId: "next", configRevision: "next:1" };
    const saved = Promise.withResolvers<unknown>();
    const writes: Array<{ project: string; input: DesktopSettingsSaveInput }> = [];
    const committed: DesktopSettingsSnapshot[] = [];
    const notices: string[] = [];
    const h = await harness({ settingsSnapshot: async (project: string) => project === "next" ? next : initial,
      saveSettings: async (project: string, input: DesktopSettingsSaveInput) => {
        writes.push({ project, input });
        if (project === "project") return await saved.promise;
        return { status: "committed", journalId: "test", appliedFields: [], snapshot: { ...next, chatParams: input.chatParams! } };
      } });
    const props = { targetTab: "聊天", onNotify: (message: string) => notices.push(message), onSettingsCommitted: (value: DesktopSettingsSnapshot) => committed.push(value) };
    try {
      await h.overlay(props);
      await h.click('[aria-label="启用流式响应"]');
      await h.click('.settings-save-button');
      await h.overlay({ ...props, workspace: { project: { id: "next", name: "Next" }, models: [], connections: [] } });
      await h.click('[aria-label="显示令牌使用情况"]');
      const latest = document.querySelector<HTMLInputElement>('[aria-label="显示令牌使用情况"]')!.checked;
      await h.React.act(async () => {
        if (response === "rejected") saved.reject(new Error("旧项目写入失败"));
        else saved.resolve(response === "committed"
          ? { status: "committed", journalId: "old", appliedFields: [], snapshot: { ...initial, chatParams: writes[0]!.input.chatParams! } }
          : { status: "rolled_back", snapshot: initial, draftRetained: true, message: "旧项目冲突" });
      });
      assert.deepEqual(committed, []);
      assert.deepEqual(notices, []);
      assert.equal(document.querySelector<HTMLInputElement>('[aria-label="显示令牌使用情况"]')?.checked, latest);
      assert.equal(document.querySelector<HTMLInputElement>('[aria-label="启用流式响应"]')?.checked, next.chatParams.response?.streaming ?? true);
      assert.ok(document.querySelector('.settings-page-footer [role="alert"]') === null);
      await h.click('.settings-save-button');
      assert.equal(writes.length, 2);
      assert.equal(writes[1]?.project, "next");
      assert.equal(writes[1]?.input.expectedConfigRevision, "next:1");
    } finally { await h.close(); }
  });
}

for (const closeVia of ["titlebar", "escape", "html-dialog-cancel", "backdrop"] as const) {
  test(`${closeVia} 关闭在草稿改回旧基线后仍等待保存，保留新草稿直到明确丢弃`, async () => {
    // 真正的 DOM 与临时配置存储；IPC 只用闸门延迟，不启动 Electron 或访问真实凭据。
    const directory = await mkdtemp(path.join(os.tmpdir(), "biny-settings-close-save-"));
    const credentials = { persistent: false, get: async () => undefined, set: async () => {}, delete: async () => {} };
    const config = structuredClone(defaultConfig);
    config.chat.response = { streaming: true };
    await saveConfigFile(directory, config);
    const store = new DesktopConfigStore(directory, credentials);
    const initial = await store.loadVersioned();
    const asSnapshot = (value: typeof initial): DesktopSettingsSnapshot => ({
      ...snapshot(), configRevision: value.revision, chatParams: value.config.chat
    });
    const gate = Promise.withResolvers<void>();
    const completed = Promise.withResolvers<void>();
    const writes: DesktopSettingsSaveInput[] = [];
    const projections: Array<{ dirty: boolean; canSave: boolean; open: boolean }> = [];
    const committed: DesktopSettingsSnapshot[] = [];
    let closes = 0;
    const h = await harness({
      settingsSnapshot: async () => asSnapshot(initial),
      updateSettingsDraftState: async (value: typeof projections[number]) => { projections.push(value); },
      saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
        writes.push(structuredClone(input));
        try {
          await gate.promise;
          const candidate = structuredClone(initial.config);
          candidate.chat = structuredClone(input.chatParams!);
          const saved = await store.saveVersioned(candidate, input.expectedConfigRevision!);
          return { status: "committed", journalId: "close-save-test", appliedFields: ["chatParams"], snapshot: asSnapshot(saved) };
        } finally { completed.resolve(); }
      }
    });
    try {
      const { SettingsOverlay } = await import("../src/desktop/renderer/src/components/settings/SettingsOverlay.js");
      function Host() {
        const [open, setOpen] = h.React.useState(true);
        const props = { open, version: "test", targetTab: "聊天", modelSetupRequired: false,
          workspace: { project: { id: "project", name: "Project" }, models: [], connections: [] },
          themePreference: "system", fontPreference: { family: "system", size: 14 }, sessionRunning: false,
          onNotify() {}, onThemePreference() {}, onFontPreference() {},
          onSettingsCommitted(value: DesktopSettingsSnapshot) { committed.push(value); },
          onClose() { closes += 1; setOpen(false); }
        };
        return h.React.createElement(SettingsOverlay, props as unknown as React.ComponentProps<typeof SettingsOverlay>);
      }
      await h.render(h.React.createElement(Host));
      const original = initial.config.chat.response?.streaming ?? true;
      await h.click('[aria-label="启用流式响应"]');
      await h.click('.settings-save-button');
      assert.equal(writes.length, 1);
      assert.equal(writes[0]?.chatParams?.response?.streaming, !original);
      await h.click('[aria-label="启用流式响应"]');
      assert.equal(document.querySelector<HTMLInputElement>('[aria-label="启用流式响应"]')?.checked, original);
      assert.deepEqual(projections.at(-1), { dirty: true, canSave: false, open: true }, "原生关闭握手仍需保护尚未完成的保存事务");
      assert.equal(document.querySelector<HTMLButtonElement>('.settings-footer-actions button')?.disabled, true);
      assert.match(document.querySelector('#settings-save-status')?.textContent ?? "", /保存中/u);
      const requestClose = async () => {
        const dialog = document.querySelector('dialog.desktop-settings-dialog');
        assert.ok(dialog);
        if (closeVia === "titlebar") await h.click('[aria-label="关闭设置"]');
        else if (closeVia === "backdrop") await h.click('dialog.desktop-settings-dialog');
        else await h.React.act(async () => {
          dialog.dispatchEvent(closeVia === "escape"
            ? new h.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
            : new h.dom.window.Event("cancel", { cancelable: true }));
        });
      };
      await requestClose();
      const closesWhileSaving = closes;
      // 已发出的保存仍会落盘；关闭操作不能暗示它被取消，也不能提前丢弃后续编辑。
      assert.equal((await loadConfigFile(directory)).chat.response?.streaming ?? true, original);
      await h.React.act(async () => { gate.resolve(); await completed.promise; });
      assert.equal((await loadConfigFile(directory)).chat.response?.streaming, !original);
      assert.equal(closesWhileSaving, 0, "即使 dirtyCount 为 0，也不能在保存完成前关闭");
      assert.equal(closes, 0, "取消确认后设置保持打开");
      assert.equal(h.confirmations.length, 1, "保存结束后仅询问一次是否丢弃新草稿");
      assert.equal(committed.length, 1, "保持挂载以接收实际提交的快照");
      assert.equal(document.querySelector<HTMLInputElement>('[aria-label="启用流式响应"]')?.checked, original);
      assert.deepEqual(projections.at(-1), { dirty: true, canSave: true, open: true });
      assert.match(document.querySelector('#settings-save-status')?.textContent ?? "", /未保存/u);
      assert.equal(writes.length, 1, "关闭与取消确认不重复保存");
      h.dom.window.confirm = message => { h.confirmations.push(message ?? ""); return true; };
      await requestClose();
      assert.equal(h.confirmations.length, 2);
      assert.equal(closes, 1);
      assert.equal(document.querySelector<HTMLDialogElement>('dialog.desktop-settings-dialog')?.open ?? false, false, "关闭对话框但保留已读取设置，不再要求销毁缓存节点");
      assert.equal((await loadConfigFile(directory)).chat.response?.streaming, !original, "明确丢弃只丢弃草稿，不回滚已提交配置");
      assert.equal(writes.length, 1);
    } finally {
      await h.React.act(async () => { gate.resolve(); if (writes.length) await completed.promise; });
      await h.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}


test("工具审批从聊天偏好搜索和保存，移除独立权限入口但保留全局拒绝说明", async () => {
  const writes: DesktopSettingsSaveInput[] = [];
  const initial = snapshot();
  const h = await harness({ saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
    writes.push(input);
    return { status: "committed", journalId: "permission", appliedFields: ["permission"], snapshot: { ...initial, permission: input.permission } };
  } });
  try {
    await h.overlay();
    assert.ok(!document.querySelector('[data-settings-tab="权限"]'));
    await h.input('[aria-label="搜索设置"]', "工具审批");
    await h.click('[aria-label="设置搜索结果"] button');
    assert.equal(document.querySelector('.settings-titlebar h2')?.textContent, "聊天偏好");
    const control = document.querySelector<HTMLInputElement>('[aria-label="自动批准所有工具请求"]');
    assert.ok(control, "旧页面隔离导致聊天设置无法直接管理审批");
    const wasChecked = control.checked;
    assert.match(document.querySelector('#agent-permission-mode')?.textContent ?? "", /所有项目.*明确拒绝/u);
    await h.click('[aria-label="自动批准所有工具请求"]');
    await h.click('.settings-save-button');
    assert.equal(writes[0]?.permission?.mode, wasChecked ? "ask" : "full-access");
  } finally { await h.close(); }
});

test("子代理草稿阻止空外部模型保存，失败后保留修改，重试和放弃使用同一设置事务", async () => {
  let current = snapshot();
  let attempts = 0;
  let payload: DesktopSettingsSaveInput | undefined;
  const h = await harness({ settingsSnapshot: async () => current,
    saveSettings: async (_project: string, input: DesktopSettingsSaveInput) => {
      payload = settingsSaveInputSchema.parse(input);
      if (++attempts === 1) throw new Error("write failed");
      current = { ...current, subagent: input.subagent!, configRevision: "config:2" };
      return { status: "committed", journalId: "subagent", appliedFields: ["subagent"], snapshot: current };
    }
  });
  try {
    const { SettingsDraftProvider } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftProvider.js");
    const { useSettingsDraft } = await import("../src/desktop/renderer/src/components/settings/SettingsDraftContext.js");
    let context: ReturnType<typeof useSettingsDraft>;
    function Probe() { context = useSettingsDraft(); return null; }
    await h.render(h.React.createElement(SettingsDraftProvider, { active: true, projectId: "project", sessionRunning: false,
      onCommitted() {}, onFontPreview() {}, onNotify() {}, onThemePreview() {}, children: h.React.createElement(Probe) }));
    await h.React.act(async () => context!.setSubagent({ enabled: true, runtime: "codex" }));
    assert.equal(context!.invalid, true);
    assert.equal(context!.dirtyCount, 1);
    await h.React.act(async () => { await context!.saveAll(); });
    assert.equal(attempts, 0);
    await h.React.act(async () => context!.setSubagent({ enabled: true, runtime: "codex", model: "custom-model" }));
    await h.React.act(async () => { await context!.saveAll(); });
    assert.match(context!.saveError!, /write failed/);
    assert.equal(context!.draft!.subagent.model, "custom-model");
    await h.React.act(async () => { await context!.saveAll(); });
    assert.equal(context!.dirtyCount, 0);
    assert.deepEqual(payload!.subagent, { enabled: true, runtime: "codex", model: "custom-model" });
    assert.equal(payload!.permission, undefined);
    await h.React.act(async () => context!.setSubagent({ enabled: true, runtime: "builtin" }));
    await h.React.act(async () => { await context!.discard(); });
    assert.deepEqual(context!.draft!.subagent, current.subagent);
    await h.React.act(async () => context!.setSubagent({ enabled: true, runtime: "auto" }));
    assert.equal(context!.invalid, false, "Automatic routing does not require a model ID");
    await h.React.act(async () => { await context!.saveAll(); });
    assert.equal(payload!.subagent!.runtime, "auto");
    assert.equal(context!.dirtyCount, 0);
    await h.React.act(async () => context!.setSubagent({ enabled: true, runtime: "claude-code" }));
    assert.equal(context!.invalid, false);
    await h.React.act(async () => { await context!.saveAll(); });
    assert.deepEqual(payload!.subagent, { enabled: true, runtime: "claude-code" });
  } finally { await h.close(); }
});
