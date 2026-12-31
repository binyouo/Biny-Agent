import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { screen } from "./app.js";
import { WebContents, type WebPreferences } from "./contents.js";
import { native, type Box } from "./native.js";

interface WindowOptions extends Partial<Box> {
  title?: string; minWidth?: number; minHeight?: number; show?: boolean; frame?: boolean; transparent?: boolean; focusable?: boolean; resizable?: boolean; movable?: boolean;
  alwaysOnTop?: boolean; hasShadow?: boolean; skipTaskbar?: boolean; vibrancy?: string; roundedCorners?: boolean; opacity?: number; webPreferences?: WebPreferences;
}

/** 网页在窗口里的位置由界面排版，这里只记住后台运行时的大小。 */
export class WebContentsView {
  readonly webContents: WebContents;
  private bounds: Box = { x: 0, y: 0, width: 1180, height: 820 };
  constructor({ webPreferences = {} }: { webPreferences?: WebPreferences } = {}) { this.webContents = new WebContents(webPreferences); }
  getBounds(): Box { return this.bounds; }
  setBounds(bounds: Box): void { this.bounds = bounds; if (!this.webContents.window) this.webContents.setBase(bounds); }
  setVisible(): void { /* 没有放进窗口的网页本来就看不见 */ }
}

const windows = new Set<BaseWindow>();

export class BaseWindow extends EventEmitter {
  readonly id = randomUUID();
  protected destroyed = false;
  private visible: boolean;
  private bounds: Box;
  private content: Box;
  // 从没显示过的窗口不创建，它的网页留在后台照常运行。
  private created: Promise<unknown> | undefined;
  private backlog: Array<[string, object]> = [];

  /** 整个窗口只显示一个网页。 */
  readonly contentView = {
    addChildView: (view: WebContentsView): void => {
      view.webContents.window = this;
      void view.webContents.ready().then((page) => { this.post("window.page", { page }); }, () => undefined);
    },
    removeChildView: (view: WebContentsView): void => {
      if (view.webContents.window === this) view.webContents.window = undefined;
      this.post("window.page", { page: "" });
    }
  };

  constructor(private readonly options: WindowOptions) {
    super();
    const { width = 800, height = 600 } = options;
    const { workArea } = screen.getPrimaryDisplay();
    this.bounds = { x: options.x ?? Math.round(workArea.x + (workArea.width - width) / 2), y: options.y ?? Math.round(workArea.y + (workArea.height - height) / 2), width, height };
    this.content = this.bounds;
    this.visible = options.show !== false;
    windows.add(this);
    const on = <Payload>(name: string, handler: (payload: Payload) => void): void => {
      const event = `${name}:${this.id}`;
      native.events.on(event, handler);
      this.once("closed", () => { native.events.off(event, handler); });
    };
    on<{ bounds: Box; content: Box }>("window.bounds", ({ bounds, content }) => {
      const before = this.bounds;
      this.bounds = bounds; this.content = content;
      if (before.x !== bounds.x || before.y !== bounds.y) { this.emit("move"); this.emit("moved"); }
      if (before.width !== bounds.width || before.height !== bounds.height) { this.emit("resize"); this.emit("resized"); }
    });
    on("window.focus", () => { this.emit("focus"); });
    on("window.blur", () => { this.emit("blur"); });
    on("window.closed", () => { this.emit("close", { preventDefault: () => undefined }); this.finish(); });
    if (this.visible) this.present(options.focusable !== false);
  }

  private present(focus: boolean): void {
    this.visible = true;
    if (this.destroyed) return;
    const { options } = this;
    this.created ??= (async () => {
      const { bounds, content } = await native.call<{ bounds: Box; content: Box }>("window.create", {
        id: this.id, page: "", title: options.title ?? "Biny", bounds: this.bounds, placed: true, minWidth: options.minWidth, minHeight: options.minHeight, frameless: options.frame === false,
        transparent: options.transparent, focusable: options.focusable !== false, resizable: options.resizable !== false, movable: options.movable !== false, alwaysOnTop: options.alwaysOnTop,
        noShadow: options.hasShadow === false, skipTaskbar: options.skipTaskbar, hud: options.vibrancy !== undefined, opacity: options.opacity ?? 1,
        cornerRadius: options.frame === false && options.roundedCorners !== false && !options.transparent ? 10 : 0
      });
      this.bounds = bounds; this.content = content;
      for (const [op, params] of this.backlog.splice(0)) await native.call(op, { id: this.id, ...params });
    })();
    this.created.catch((error: unknown) => { console.warn("[Browser] 无法创建窗口：", error instanceof Error ? error.message : String(error)); this.finish(); });
    this.post("window.show", { on: focus });
  }

  protected post(op: string, params: object = {}): void {
    if (!this.created) { this.backlog.push([op, params]); return; }
    void this.created.then(() => this.destroyed ? undefined : native.call(op, { id: this.id, ...params })).catch(() => undefined);
  }

  isDestroyed(): boolean { return this.destroyed; }
  isVisible(): boolean { return this.visible && !this.destroyed; }
  isMinimized(): boolean { return false; }
  restore(): void { this.show(); }
  getBounds(): Box { return this.bounds; }
  getContentBounds(): Box { return this.content; }
  setBounds(bounds: Partial<Box>): void {
    this.bounds = { ...this.bounds, ...bounds };
    this.content = this.bounds;
    const { x, y, width, height } = this.bounds;
    if (!this.created) return;
    this.post("window.bounds", { bounds: { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) } });
  }
  show(): void { this.present(true); }
  showInactive(): void { this.present(false); }
  hide(): void { this.visible = false; this.post("window.hide"); }
  focus(): void { this.post("window.focus"); }
  setTitle(title: string): void { this.post("window.title", { title }); }
  setOpacity(opacity: number): void { this.post("window.opacity", { opacity }); }
  setAlwaysOnTop(on: boolean): void { this.post("window.top", { on }); }
  setIgnoreMouseEvents(on: boolean): void { this.post("window.ignoreMouse", { on }); }
  setVisibleOnAllWorkspaces(on: boolean): void { this.post("window.allWorkspaces", { on }); }
  close(): void {
    if (this.destroyed) return;
    this.emit("close", { preventDefault: () => undefined });
    this.destroy();
  }
  destroy(): void {
    if (this.destroyed) return;
    void this.created?.then(() => native.call("window.destroy", { id: this.id })).catch(() => undefined);
    this.finish();
  }

  protected finish(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    windows.delete(this);
    this.emit("closed");
  }
}

export class BrowserWindow extends BaseWindow {
  private readonly page: { contents?: WebContents; create(): WebContents };

  constructor(options: WindowOptions = {}) {
    const contents = (): WebContents => new WebContents(options.webPreferences ?? {}, { width: options.width ?? 800, height: options.height ?? 600 }, options.transparent === true || options.vibrancy !== undefined);
    // 浮窗显示的是现有标签，自己的网页多半用不到，用到时再创建。
    super(options);
    this.page = { create: contents };
  }

  get webContents(): WebContents {
    if (!this.page.contents) {
      const contents = this.page.contents = this.page.create();
      contents.window = this;
      void contents.ready().then((page) => { this.post("window.page", { page }); }, () => undefined);
      contents.once("did-finish-load", () => { this.emit("ready-to-show"); });
      contents.on("page-title-updated", (_event, title: string) => { this.setTitle(title); });
      contents.once("destroyed", () => { this.destroy(); });
    }
    return this.page.contents;
  }

  async loadURL(url: string): Promise<void> { await this.webContents.loadURL(url); }
  async loadFile(file: string): Promise<void> { await this.webContents.loadFile(file); }

  protected override finish(): void {
    super.finish();
    this.page.contents?.close();
  }

  static fromWebContents(contents: WebContents): BrowserWindow | undefined {
    return [...windows].find((window): window is BrowserWindow => window instanceof BrowserWindow && window.page.contents === contents);
  }
  static getAllWindows(): BrowserWindow[] { return [...windows].filter((window): window is BrowserWindow => window instanceof BrowserWindow); }
}
