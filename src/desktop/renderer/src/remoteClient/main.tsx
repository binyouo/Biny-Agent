/** 远程客户端窗口入口：独立页面，不加载主窗口 preload；桌面聊天组件需要的少数接口由 remoteBridge 经远程协议提供。 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RemoteClientApp } from "./RemoteClientApp.js";
import { desktopWindowPlatform } from "./platform.js";
import { installRemoteBridge } from "./remoteBridge.js";
// 与桌面端共用聊天样式，远程页只叠加自己的布局与移动端适配。
import "../styles/layers.css";
import "katex/dist/katex.min.css";
import "./remote-client.css";

const root = document.getElementById("root");
if (!root) throw new Error("Biny remote client root is missing.");
installRemoteBridge();
document.documentElement.dataset.platform = navigator.userAgent.includes("Mac OS") ? "darwin" : "other";
// 桌面样式按 data-theme 取色；远程页跟随系统深浅色。
const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");
const applyTheme = (): void => {
  document.documentElement.dataset.theme = darkScheme.matches ? "dark" : "light";
  document.documentElement.dataset.themePreference = "system";
};
applyTheme();
darkScheme.addEventListener("change", applyTheme);
const platform = desktopWindowPlatform();
createRoot(root).render(<StrictMode><RemoteClientApp platform={platform} /></StrictMode>);
