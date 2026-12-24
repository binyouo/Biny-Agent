import { BrowserWindow, screen } from "electron";
import {
  PERMISSION_OVERLAY_HEIGHT as HEIGHT,
  PERMISSION_OVERLAY_WIDTH as WIDTH,
  overlayBounds,
  type OverlayRect
} from "./computerPermissionGeometry.js";

/** 每次定位都要截图并识别文字，不能太密。 */
const TRACK_INTERVAL_MS = 1200;

export const permissionOverlayHtml = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
*{box-sizing:border-box}html,body{margin:0;height:100%}
body{display:flex;align-items:center;gap:10px;padding:12px 16px;
  font:13px -apple-system,system-ui;color:#f2f2f7;background:rgba(28,28,32,.92);
  border:1px solid rgba(255,255,255,.16);border-radius:14px}
.pin{flex:0 0 auto;width:8px;height:8px;border-radius:999px;background:#5ac8fa;
  box-shadow:0 0 0 4px rgba(90,200,250,.22)}
.copy{min-width:0}
strong{display:block;font-size:13px;margin-bottom:2px}
small{color:rgba(242,242,247,.72);line-height:1.5}
</style></head><body>
<div class="pin"></div>
<div class="copy">
  <strong>在这里开启「辅助功能」</strong>
  <small>打开下面的开关，Biny 才能读取窗口内容。授权后回到 Biny 即可。</small>
</div>
</body></html>`;

/** 指向系统设置里某一行的引导窗。跟着那一行移动，那一行不见了就关闭。 */
export class ComputerPermissionOverlay {
  private window?: BrowserWindow;
  private timer?: ReturnType<typeof setInterval>;

  reveal(rect: OverlayRect, locate: () => Promise<OverlayRect | undefined>): void {
    this.close();
    const window = this.window = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: true,
      roundedCorners: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
      show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(permissionOverlayHtml)}`).catch(() => undefined);
    this.place(rect);
    window.setOpacity(0.9);
    window.showInactive();
    let running = false;
    this.timer = setInterval(() => {
      if (running) return;
      running = true;
      void locate().catch(() => undefined).then((next) => {
        running = false;
        if (this.window !== window) return;
        if (next) this.place(next);
        else this.close();
      });
    }, TRACK_INTERVAL_MS);
  }

  close(): void {
    clearInterval(this.timer);
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = undefined;
  }

  private place(rect: OverlayRect): void {
    if (!this.window || this.window.isDestroyed()) return;
    const area = screen.getDisplayMatching({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }).workArea;
    this.window.setBounds(overlayBounds(rect, area));
  }
}
