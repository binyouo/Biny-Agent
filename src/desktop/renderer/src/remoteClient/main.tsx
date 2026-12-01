import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RemoteClientApp } from "./RemoteClientApp.js";
import { desktopWindowPlatform } from "./platform.js";
import { installRemoteBridge } from "./remoteBridge.js";
import "../styles/layers.css";
import "katex/dist/katex.min.css";
import "./remote-client.css";

const root = document.getElementById("root");
if (!root) throw new Error("Biny remote client root is missing.");
installRemoteBridge();
document.documentElement.dataset.platform = navigator.userAgent.includes("Mac OS") ? "darwin" : "other";
const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");
const applyTheme = (): void => {
  document.documentElement.dataset.theme = darkScheme.matches ? "dark" : "light";
  document.documentElement.dataset.themePreference = "system";
};
applyTheme();
darkScheme.addEventListener("change", applyTheme);
const platform = desktopWindowPlatform();
createRoot(root).render(<StrictMode><RemoteClientApp platform={platform} /></StrictMode>);
