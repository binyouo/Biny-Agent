/** 顶栏项目/分支菜单的 DOM 回归：搜索直达、搜索词新建分支与路径展示；视觉验收由用户完成。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DesktopGitBranch, DesktopProject } from "../src/desktop/protocol.js";

class NoopObserver { observe(): void {} unobserve(): void {} disconnect(): void {} }

function project(id: string, name: string, path: string, overrides: Partial<DesktopProject> = {}): DesktopProject {
  return { id, name, path, dirty: false, missing: false, pinned: false, addedAt: "2026-01-01", lastOpenedAt: "2026-01-01", branch: "main", ...overrides };
}

async function fixture(t: import("node:test").TestContext, branches: DesktopGitBranch[] = [{ name: "main", current: true }, { name: "release", current: false }]) {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<div id='root'></div>", { url: "https://localhost/", pretendToBeVisual: true });
  const React = await import("react");
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element, Node: dom.window.Node, navigator: dom.window.navigator, React, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: NoopObserver, IntersectionObserver: NoopObserver })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  Object.defineProperty(dom.window, "ResizeObserver", { configurable: true, value: NoopObserver });
  Object.defineProperty(dom.window, "IntersectionObserver", { configurable: true, value: NoopObserver });
  const { createRoot } = await import("react-dom/client");
  const { WorkspaceContextBar } = await import("../src/desktop/renderer/src/components/project/WorkspaceContextBar.js");
  const calls: string[] = [];
  const projects = [
    project("home", "biny", "/Users/think/CodingAgent/biny"),
    project("volume", "bin", "/Volumes/T7/Downloads/bin"),
    project("gone", "旧项目", "/Users/think/old", { missing: true })
  ];
  const root = createRoot(dom.window.document.getElementById("root")!);
  t.after(async () => {
    await React.act(async () => { root.unmount(); });
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  });
  await React.act(async () => {
    root.render(React.createElement(WorkspaceContextBar, {
      project: projects[0]!, projects, branches, branchesLoading: false,
      onCreateProject: () => { calls.push("create-project"); },
      onCreateBranch: async (projectId: string, name: string) => { calls.push(`create-branch:${projectId}:${name}`); },
      onOpenBranches: () => {},
      onSelectBranch: (projectId: string, name: string) => { calls.push(`branch:${projectId}:${name}`); },
      onSelectProject: (projectId: string) => { calls.push(`project:${projectId}`); }
    }));
  });
  const document = dom.window.document;
  const flushFrames = async (): Promise<void> => { await React.act(async () => { await new Promise((resolve) => dom.window.requestAnimationFrame(resolve)); }); };
  return {
    calls, document,
    async open(title: "选择项目" | "选择分支") {
      const trigger = document.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
      assert.ok(trigger, title);
      await React.act(async () => { trigger.click(); });
      await flushFrames();
    },
    async type(value: string) {
      const input = document.querySelector<HTMLInputElement>(".biny-workspace-context-menu input[type='search']");
      assert.ok(input);
      await React.act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    },
    async enter() {
      const input = document.querySelector<HTMLInputElement>(".biny-workspace-context-menu input[type='search']");
      assert.ok(input);
      await React.act(async () => { input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    },
    async pointer(element: Element) {
      await React.act(async () => { element.dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true, cancelable: true })); });
    },
    options: () => [...document.querySelectorAll<HTMLButtonElement>('.biny-workspace-context-menu [role="menuitemradio"]')],
    action: () => document.querySelector<HTMLButtonElement>('.biny-workspace-context-menu [role="menuitem"]'),
    expanded: (title: string) => document.querySelector(`button[title="${title}"]`)?.getAttribute("aria-expanded")
  };
}

test("项目菜单把家目录收成 ~，完整路径留在悬停提示，不可用项目不可选", async (t) => {
  const h = await fixture(t);
  await h.open("选择项目");
  const details = h.options().map((option) => [option.querySelector("small")?.textContent, option.title, option.disabled]);
  assert.deepEqual(details, [
    ["~/CodingAgent/biny", "/Users/think/CodingAgent/biny", false],
    ["/Volumes/T7/Downloads/bin", "/Volumes/T7/Downloads/bin", false],
    ["路径不可用", "/Users/think/old", true]
  ]);
  assert.equal(h.options()[0]?.getAttribute("aria-checked"), "true");
});

test("项目搜索按回车选中第一个可用匹配并关闭菜单", async (t) => {
  const h = await fixture(t);
  await h.open("选择项目");
  await h.type("downloads");
  assert.deepEqual(h.options().map((option) => option.querySelector(".biny-workspace-context-option-text > span")?.textContent), ["bin"]);
  await h.enter();
  assert.deepEqual(h.calls, ["project:volume"]);
  assert.equal(h.expanded("选择项目"), "false");
});

test("分支搜索词不是已有分支时提供创建并检出，点击后创建并关闭菜单", async (t) => {
  const h = await fixture(t);
  await h.open("选择分支");
  assert.equal(h.action(), null, "空搜索不出现新建入口");
  await h.type("feature/top-bar");
  assert.equal(h.options().length, 0);
  assert.equal(h.action()?.textContent, "创建并检出「feature/top-bar」");
  await h.pointer(h.action()!);
  assert.deepEqual(h.calls, ["create-branch:home:feature/top-bar"]);
  assert.equal(h.expanded("选择分支"), "false", "创建完成后关闭菜单");
});

test("分支搜索词与已有分支同名时只切换，不提供新建", async (t) => {
  const h = await fixture(t);
  await h.open("选择分支");
  await h.type("release");
  assert.equal(h.action(), null);
  await h.enter();
  assert.deepEqual(h.calls, ["branch:home:release"]);
});

test("分支搜索词只部分匹配时回车切到第一个匹配，新建只能显式点击", async (t) => {
  const h = await fixture(t);
  await h.open("选择分支");
  await h.type("rel");
  assert.deepEqual(h.options().map((option) => option.textContent), ["release"]);
  assert.equal(h.action()?.textContent, "创建并检出「rel」");
  await h.enter();
  assert.deepEqual(h.calls, ["branch:home:release"]);
});

test("分支搜索词没有任何匹配时回车创建并检出", async (t) => {
  const h = await fixture(t);
  await h.open("选择分支");
  await h.type("hotfix");
  await h.enter();
  assert.deepEqual(h.calls, ["create-branch:home:hotfix"]);
});
