/** 个人助手头像在侧栏展开与图标栏两种形态下的入口与图层；视觉、动画与点击由用户人工验收。 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import React, { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_SIDEBAR_LAYOUT, resolveSidebarLayout } from "../src/desktop/sidebarLayout.js";

const assets = registerHooks({ load(url, context, next) {
  return url.endsWith(".css") ? { format: "module", source: "export {};", shortCircuit: true } : next(url, context);
} });
const { Sidebar } = await import("../src/desktop/renderer/src/components/Sidebar.js").finally(() => assets.deregister());

const unexpected = (): never => { throw new Error("static rendering must not invoke a desktop action"); };
const pointerHandlers = { onPointerEnter: unexpected, onPointerLeave: unexpected, onPointerMove: unexpected };
const renderSidebar = (baseMode: "expanded" | "rail", personalActive: boolean): string => {
  const props: ComponentProps<typeof Sidebar> = {
    layout: resolveSidebarLayout({ ...DEFAULT_SIDEBAR_LAYOUT, baseMode }),
    peekDrawerHandlers: pointerHandlers, peekDrawerRef: { current: null }, peekTriggerHandlers: pointerHandlers,
    resizeHandlers: { onResizeStart: unexpected, onWidthChange: unexpected, onResizeEnd: unexpected },
    projects: [], sessions: [],
    onOpenProject: unexpected, onCreateEmptyProject: unexpected, onOpenRemoteProject: unexpected, onSelectSession: unexpected,
    onLoadSessionChildren: unexpected, onSessionAction: unexpected, onDeleteSessions: unexpected,
    onProjectPinned: unexpected, onReorderProjects: unexpected, onRefreshProject: unexpected,
    onRevealProject: unexpected, onOpenTerminalProject: unexpected, onRenameProject: unexpected,
    onNewTask: unexpected, onNewTopLevelTask: unexpected, onImportSession: unexpected,
    onRemoveProject: unexpected, onSearch: unexpected, onToggleSidebar: unexpected,
    onOpenPersonal: unexpected, personalActive
  };
  const previousReact = Object.getOwnPropertyDescriptor(globalThis, "React");
  try {
    Object.defineProperty(globalThis, "React", { configurable: true, value: React });
    return renderToStaticMarkup(createElement(Sidebar, props));
  } finally {
    if (previousReact) Object.defineProperty(globalThis, "React", previousReact);
    else Reflect.deleteProperty(globalThis, "React");
  }
};

const expanded = renderSidebar("expanded", true);
assert.match(expanded, /<button aria-current="page" aria-label="Biny" class="biny-sidebar-mascot is-active"/u, "展开的侧栏顶部是 Biny 头像圆盘，位于主对话时标为当前页");
assert.equal(expanded.match(/class="biny-mascot-eye"/gu)?.length, 2, "头像叠两只可动的眼睛");
const images = [...expanded.matchAll(/src="([^"]+)"/gu)].map(([, src]) => src!).filter((src) => src.startsWith("file:"));
assert.equal(images.length, 7, "透明立绘加每只眼的眼白、虹膜、眼睑");
for (const src of images) assert.ok(existsSync(fileURLToPath(src)), `头像图层缺文件：${src}`);
assert.doesNotMatch(expanded, /biny-sidebar-personal[ "]/u, "展开时不再显示小头像行");
assert.match(renderSidebar("expanded", false), /aria-label="Biny" class="biny-sidebar-mascot"/u, "不在主对话时圆盘不标当前页");

const rail = renderSidebar("rail", false);
assert.match(rail, /aria-label="Biny" class="biny-sidebar-settings-item biny-sidebar-personal"/u, "图标栏里只留小头像入口");
assert.doesNotMatch(rail, /biny-mascot/u, "图标栏放不下眼睛动画的圆盘");
console.log("personal mascot tests passed");
