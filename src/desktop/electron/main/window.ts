import type { DesktopAppearanceSnapshot } from "../../protocol.js";
import path from "node:path";
import { app, BrowserWindow, nativeTheme, screen } from "electron";
import type { DesktopThemePreference } from "../../protocol.js";
import { DesktopStateStore } from "./DesktopStateStore.js";

export type WindowCloseDecision = "close" | "cancel";

export function sendToDesktopWindow(window: BrowserWindow | undefined, channel: string, payload: unknown): void {
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send(channel, payload);
}

export function syncDesktopWindowAppearance(mainWindow: BrowserWindow | undefined, snapshot: DesktopAppearanceSnapshot): void {
  if (nativeTheme.themeSource !== snapshot.themePreference) nativeTheme.themeSource = snapshot.themePreference;
  const background = themeBackgroundColor(snapshot.themePreference);
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || (window !== mainWindow && window.getTitle() !== "Biny Quick Chat")) continue;
    window.setBackgroundColor(process.platform === "darwin" ? "#00000000" : background);
  }
}

function themeBackgroundColor(preference: DesktopThemePreference = "system"): string {
  const dark = preference === "dark" || (preference === "system" && nativeTheme.shouldUseDarkColors);
  return dark ? "#1a1a1a" : "#f5f5f5";
}

export function createDesktopWindow(
  state: DesktopStateStore,
  decideClose: () => Promise<WindowCloseDecision>,
  getAppearance: () => DesktopAppearanceSnapshot = () => ({ themePreference: state.themePreference(), fontPreference: state.fontPreference() })
): BrowserWindow {
  const preference = state.themePreference();
  nativeTheme.themeSource = preference;
  const savedBounds = visibleBounds(state.windowBounds());
  const window = new BrowserWindow({
    width: savedBounds?.width ?? 1480,
    height: savedBounds?.height ?? 920,
    x: savedBounds?.x,
    y: savedBounds?.y,
    minWidth: 800,
    minHeight: 600,
    show: false,
    transparent: process.platform === "darwin",
    backgroundColor: process.platform === "darwin" ? "#00000000" : themeBackgroundColor(preference),
    title: "Biny",
    titleBarStyle: "hidden",
    visualEffectState: process.platform === "darwin" ? "active" : undefined,
    titleBarOverlay: process.platform === "darwin" ? true : undefined,
    trafficLightPosition: process.platform === "darwin" ? { x: 20, y: 24 } : undefined,
    webPreferences: {
      preload: path.join(app.getAppPath(), "out/preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  });

  const syncBackgroundColor = (): void => {
    if (window.isDestroyed()) return;
    const snapshot = getAppearance();
    window.setBackgroundColor(process.platform === "darwin" ? "#00000000" : themeBackgroundColor(snapshot.themePreference));
  };
  nativeTheme.on("updated", syncBackgroundColor);
  window.once("ready-to-show", () => {
    window.show();
  });
  window.on("closed", () => {
    nativeTheme.off("updated", syncBackgroundColor);
  });

  let allowClose = false;
  let closePromptOpen = false;
  let boundsTimer: ReturnType<typeof setTimeout> | undefined;
  const saveBounds = (): void => {
    if (window.isDestroyed() || window.isMaximized() || window.isFullScreen()) return;
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!window.isDestroyed()) void state.setWindowBounds(window.getBounds());
    }, 180);
  };
  window.on("move", saveBounds);
  window.on("resize", saveBounds);
  window.on("close", (event) => {
    if (allowClose) return;
    if (closePromptOpen) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    closePromptOpen = true;
    void decideClose().then((decision) => {
      closePromptOpen = false;
      if (window.isDestroyed()) return;
      if (decision === "close") {
        allowClose = true;
        window.close();
      }
    }, () => {
      closePromptOpen = false;
      if (window.isDestroyed()) return;
      allowClose = true;
      window.close();
    });
  });

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && event.url !== "about:srcdoc" && event.url !== "about:blank") event.preventDefault();
  });
  window.webContents.on("will-navigate", (event, url) => {
    const developmentUrl = process.env.ELECTRON_RENDERER_URL;
    if (url.startsWith("file://") || (developmentUrl && url.startsWith(developmentUrl))) return;
    event.preventDefault();
  });

  const developmentUrl = process.env.ELECTRON_RENDERER_URL;
  if (developmentUrl) {
    const joiner = developmentUrl.includes("?") ? "&" : "?";
    void window.loadURL(`${developmentUrl}${joiner}theme=${encodeURIComponent(preference)}`);
  } else {
    void window.loadFile(path.join(app.getAppPath(), "out/renderer/index.html"), {
      query: { theme: preference }
    });
  }
  return window;
}

function visibleBounds(bounds: ReturnType<DesktopStateStore["windowBounds"]>): ReturnType<DesktopStateStore["windowBounds"]> {
  if (!bounds) return undefined;
  const intersects = screen.getAllDisplays().some((display) => {
    const left = Math.max(bounds.x ?? 0, display.bounds.x);
    const top = Math.max(bounds.y ?? 0, display.bounds.y);
    const right = Math.min((bounds.x ?? 0) + bounds.width, display.bounds.x + display.bounds.width);
    const bottom = Math.min((bounds.y ?? 0) + bounds.height, display.bounds.y + display.bounds.height);
    return right - left >= 120 && bottom - top >= 80;
  });
  return intersects ? bounds : undefined;
}
