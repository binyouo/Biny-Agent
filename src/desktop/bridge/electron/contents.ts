import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { dialog as systemDialog } from "./dialog.js";
import { NativeImage } from "./app.js";
import { native, type Box } from "./native.js";
import { session as sessions, type Session } from "./session.js";

export interface WebPreferences { partition?: string; disableDialogs?: boolean }

interface PageState { url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; reason: string; /** 正要打开的地址，只在 start 和 redirect 时有。 */ target?: string }
interface PageDialog { token: string; type: string; message: string; defaultValue?: string; origin?: string; mediaTypes?: string[] }
type OpenHandler = (details: { url: string }) => { action: "allow" | "deny" };

const aborted = -3;
class PreventableEvent {
  defaultPrevented = false;
  preventDefault(): void { this.defaultPrevented = true; }
}

const kinds: Readonly<Record<string, number>> = { mouseMoved: 0, mousePressed: 1, mouseReleased: 2, mouseWheel: 3, keyDown: 4, rawKeyDown: 4, keyUp: 5 };
const buttons: Readonly<Record<string, number>> = { left: 0, right: 1, middle: 2 };

// 选取元素：跟随鼠标描出元素，点击时选中并拦下这次点击，按 Esc 放弃。
const pickScript = `new Promise((resolve) => {
  globalThis.binyPickCancel?.();
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;background:rgba(80,160,240,.25);outline:1px solid rgba(80,160,240,.8)";
  const at = (event) => { let node = event.composedPath()[0]; while (node && node.nodeType !== 1) node = node.parentNode; return node; };
  const move = (event) => { const node = at(event); if (!node) return; const r = node.getBoundingClientRect(); Object.assign(box.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" }); if (!box.isConnected) document.documentElement.append(box); };
  const swallow = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const types = ["mousedown", "mouseup", "pointerdown", "pointerup"];
  const finish = (picked) => { removeEventListener("mousemove", move, true); removeEventListener("click", click, true); removeEventListener("keydown", key, true); for (const type of types) removeEventListener(type, swallow, true); box.remove(); globalThis.binyPickCancel = undefined; resolve(picked); };
  const click = (event) => { swallow(event); globalThis.binyPicked = at(event); finish(true); };
  const key = (event) => { if (event.key === "Escape") { swallow(event); finish(false); } };
  globalThis.binyPickCancel = () => finish(false);
  addEventListener("mousemove", move, true); addEventListener("click", click, true); addEventListener("keydown", key, true);
  for (const type of types) addEventListener(type, swallow, true);
})`;

/** 按调试协议的命令名操作网页，只实现 Biny 用到的命令。 */
class Debugger extends EventEmitter {
  private attached = false;
  constructor(private readonly contents: WebContents) { super(); this.setMaxListeners(0); }

  isAttached(): boolean { return this.attached; }
  attach(): void { this.attached = true; }
  detach(): void { if (this.attached) { this.attached = false; this.emit("detach", {}, "target closed"); } }

  async sendCommand(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const { contents } = this;
    switch (method) {
      case "Runtime.evaluate":
        try { return { result: { value: await contents.executeJavaScript(String(params.expression)) } }; }
        catch (error) {
          if (contents.isDestroyed()) throw error;
          const text = error instanceof Error ? error.message : String(error);
          return { result: {}, exceptionDetails: { text, exception: { description: text } } };
        }
      case "Input.dispatchMouseEvent": case "Input.dispatchKeyEvent": {
        const type = String(params.type);
        await contents.call("page.input", { commands: type === "keyUp" ? [] : params.commands ?? [], input: {
          kind: kinds[type], x: params.x, y: params.y, deltaX: params.deltaX, deltaY: params.deltaY, button: buttons[String(params.button)] ?? 0, buttons: params.buttons,
          clickCount: params.clickCount, modifiers: params.modifiers, key: params.key, code: params.code, text: type === "rawKeyDown" ? "" : params.text, repeat: params.autoRepeat
        } });
        await contents.handled();
        return {};
      }
      case "Input.insertText":
        await contents.call("page.input", { input: { kind: 6, text: params.text } });
        await contents.handled();
        return {};
      case "Page.captureScreenshot": {
        const clip = params.clip as Box | undefined;
        return { data: await contents.call<string>("page.capture", { clip: clip && { x: Math.floor(clip.x), y: Math.floor(clip.y), width: Math.ceil(clip.width), height: Math.ceil(clip.height) } }) };
      }
      case "Page.getLayoutMetrics": {
        const [width, height, innerWidth, innerHeight, x, y] = await contents.executeJavaScript(
          "[Math.max(document.documentElement.scrollWidth, innerWidth), Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0, innerHeight), innerWidth, innerHeight, scrollX, scrollY]") as number[];
        return { cssContentSize: { x: 0, y: 0, width, height }, cssLayoutViewport: { pageX: x, pageY: y, clientWidth: innerWidth, clientHeight: innerHeight } };
      }
      case "Page.handleJavaScriptDialog":
        await contents.answerDialog(params.accept === true, typeof params.promptText === "string" ? params.promptText : undefined);
        return {};
      case "Overlay.setInspectMode":
        if (params.mode === "none") { await contents.executeJavaScript("void globalThis.binyPickCancel?.()"); return {}; }
        void contents.executeJavaScript(pickScript).then((picked) => { if (picked) this.emit("message", {}, "Overlay.inspectNodeRequested", { backendNodeId: 1 }); }, () => undefined);
        return {};
      case "DOM.resolveNode": return { object: { objectId: "picked" } };
      case "Runtime.callFunctionOn":
        return { result: { value: await contents.executeJavaScript(`globalThis.binyPicked?.isConnected ? (${String(params.functionDeclaration)}).call(globalThis.binyPicked) : null`) } };
      case "Runtime.releaseObject": await contents.executeJavaScript("void (globalThis.binyPicked = undefined)"); return {};
      case "Emulation.setDeviceMetricsOverride": contents.resize({ width: Number(params.width), height: Number(params.height) }); return {};
      case "Emulation.clearDeviceMetricsOverride": contents.resize(undefined); return {};
      // 后台网页一直按显示中的状态运行，不需要另外打开。
      case "Emulation.setFocusEmulationEnabled": case "Emulation.setTouchEmulationEnabled": case "Page.enable": case "DOM.enable": case "Overlay.enable": return {};
      case "Page.captureSnapshot": throw new Error("系统网页引擎不支持导出 MHTML，请改用 pdf、html 或 md。");
      default: throw new Error(`系统网页引擎不支持 ${method}。`);
    }
  }
}

let nextId = 0;
const all = new Set<WebContents>();

/** 界面进程里的一个网页。同步读取的状态来自最近一次通知。 */
export class WebContents extends EventEmitter {
  readonly id = ++nextId;
  readonly key = randomUUID();
  readonly session: Session;
  readonly debugger: Debugger = new Debugger(this);
  private readonly created: Promise<void>;
  private state: PageState = { url: "", title: "", loading: false, canGoBack: false, canGoForward: false, reason: "" };
  private status = -1;
  private navigating = false;
  private destroyed = false;
  private openHandler: OpenHandler = () => ({ action: "deny" });
  private pending: { url: string; resolve(): void; reject(error: Error): void } | undefined;
  private dialog: PageDialog | undefined;
  private base = { width: 1180, height: 820 };
  private readonly downloads = new Map<string, EventEmitter>();
  /** 显示这个网页的窗口。 */
  window: { isDestroyed(): boolean; isVisible(): boolean } | undefined;

  constructor(private readonly preferences: WebPreferences, size?: { width: number; height: number }, transparent = false) {
    super();
    this.setMaxListeners(0);
    if (size) this.base = size;
    const browsing = preferences.partition ? sessions.fromPartition(preferences.partition) : sessions.defaultSession;
    this.session = browsing;
    all.add(this);
    const on = <Payload>(name: string, handler: (payload: Payload) => void): void => {
      const event = `${name}:${this.key}`;
      native.events.on(event, handler);
      this.once("destroyed", () => { native.events.off(event, handler); });
    };
    on<PageState>("page.state", (state) => { this.update(state); });
    on<{ code: number }>("page.status", ({ code }) => { this.status = code; });
    on<{ url: string; code: number; description: string }>("page.fail", (failure) => { this.failed(failure); });
    on<{ reason: string }>("page.gone", ({ reason }) => { this.settle(new Error("网页进程已退出。")); this.emit("render-process-gone", {}, { reason }); });
    on<{ url: string }>("page.open", ({ url }) => { this.openHandler({ url }); });
    on<{ url: string }>("page.blocked", ({ url }) => { this.emit("will-navigate", new PreventableEvent(), url); });
    on("page.closed", () => { this.finish(); });
    on<PageDialog>("page.dialog", (dialog) => { this.ask(dialog); });
    on<{ token: string }>("page.dialogClosed", ({ token }) => {
      if (this.dialog?.token !== token) return;
      this.dialog = undefined;
      this.debugger.emit("message", {}, "Page.javascriptDialogClosed", {});
    });
    on<{ token: string; name?: string; state: string }>("page.download", (download) => { this.download(download); });
    // 没有别人接手时用系统对话框显示，与浏览器一致。
    this.on("-run-dialog", (info: { dialogType: string; messageText: string }, callback: (accept: boolean, text: string) => void) => {
      if (this.preferences.disableDialogs || !this.window?.isVisible() || info.dialogType === "prompt") { callback(false, ""); return; }
      const confirm = info.dialogType === "confirm";
      void systemDialog.showMessageBox({ message: info.messageText, buttons: confirm ? ["取消", "好"] : ["好"], defaultId: confirm ? 1 : 0, cancelId: 0 })
        .then(({ response }) => { callback(!confirm || response === 1, ""); }, () => { callback(false, ""); });
    });
    this.created = (async () => {
      await native.call("page.create", { id: this.key, session: await browsing.reference(), ...this.base, transparent });
    })();
    this.created.catch((error: unknown) => { console.warn("[Browser] 无法创建网页：", error instanceof Error ? error.message : String(error)); this.finish(); });
  }

  async call<Result = unknown>(op: string, params: object = {}): Promise<Result> {
    await this.created;
    if (this.destroyed) throw new Error("网页已关闭。");
    return await native.call<Result>(op, { id: this.key, ...params });
  }
  private post(op: string, params: object = {}): void { void this.call(op, params).catch(() => undefined); }

  /** 网页创建完成后，窗口才能显示它。 */
  async ready(): Promise<string> { await this.created; return this.key; }

  isDestroyed(): boolean { return this.destroyed; }
  getURL(): string { return this.state.url; }
  getTitle(): string { return this.state.title || this.state.url; }
  isLoading(): boolean { return this.state.loading; }
  getZoomFactor(): number { return 1; }
  readonly navigationHistory = {
    canGoBack: (): boolean => this.state.canGoBack,
    canGoForward: (): boolean => this.state.canGoForward,
    goBack: (): void => { this.post("page.back"); },
    goForward: (): void => { this.post("page.forward"); },
    getAllEntries: async (): Promise<Array<{ url: string; title: string }>> => await this.call("page.history")
  };

  async loadURL(url: string): Promise<void> {
    const load = async (): Promise<unknown> => {
      const data = /^data:text\/html[^,]*,/iu.exec(url);
      // 系统网页引擎不允许直接打开 data 地址，内容相同的页面直接载入。
      if (data) return await this.call("page.html", { html: data[0].includes(";base64") ? Buffer.from(url.slice(data[0].length), "base64").toString() : decodeURIComponent(url.slice(data[0].length)) });
      return url.startsWith("file:") ? await this.call("page.file", { url: decodeURIComponent(new URL(url).pathname) }) : await this.call("page.load", { url });
    };
    this.settle(loadError(aborted, "ERR_ABORTED", url));
    await new Promise<void>((resolve, reject) => {
      this.pending = { url, resolve, reject };
      load().catch((error: unknown) => { reject(error instanceof Error ? error : new Error(String(error))); });
    });
  }
  async loadFile(file: string): Promise<void> { await this.loadURL(new URL(`file://${encodeURI(file)}`).href); }
  reload(): void { this.post("page.reload"); }
  stop(): void { this.post("page.stop"); }
  focus(): void { this.post("page.focus"); }

  /** 等网页处理完刚送出的输入。处理时弹出对话框或离开了这个网页也算处理完，之后不会再有回应。 */
  async handled(): Promise<void> {
    if (this.dialog) return;
    const events = ["did-start-navigation", "render-process-gone", "destroyed"];
    let done!: () => void;
    const interrupted = new Promise<void>((resolve) => { done = resolve; });
    const opened = (_event: unknown, method: string): void => { if (method === "Page.javascriptDialogOpening") done(); };
    for (const name of events) this.on(name, done);
    this.debugger.on("message", opened);
    try { await Promise.race([interrupted, this.executeJavaScript("0").catch(() => undefined)]); }
    finally {
      for (const name of events) this.off(name, done);
      this.debugger.off("message", opened);
    }
  }

  async executeJavaScript(code: string): Promise<unknown> { return await this.call("page.eval", { code }); }
  async capturePage(): Promise<NativeImage> { return new NativeImage(Buffer.from(await this.call<string>("page.capture"), "base64")); }
  async printToPDF(): Promise<Buffer> { return Buffer.from(await this.call<string>("page.pdf"), "base64"); }

  setWindowOpenHandler(handler: OpenHandler): void {
    this.openHandler = handler;
    // 要让登录窗口与打开它的网页保持关联，窗口必须由网页引擎当场创建，等不及询问这里，所以事先问好是否允许。
    if (this.window && handler({ url: "https://example.com/" }).action === "allow") this.post("page.popups", { on: true });
  }

  /** 后台时的大小。显示在窗口里时跟随窗口。 */
  resize(size: { width: number; height: number } | undefined): void { this.post("page.size", { bounds: size ?? this.base }); }
  setBase(size: { width: number; height: number }): void {
    if (size.width <= 0 || size.height <= 0 || size.width === this.base.width && size.height === this.base.height) return;
    this.base = { width: size.width, height: size.height };
    this.resize(undefined);
  }

  close(): void { if (!this.destroyed) { void this.created.then(() => native.call("page.close", { id: this.key })).catch(() => undefined); this.finish(); } }

  async answerDialog(accept: boolean, text?: string): Promise<void> {
    if (!this.dialog) throw new Error("没有打开的弹窗。");
    await this.call("page.dialog", { token: this.dialog.token, accept, text: text ?? this.dialog.defaultValue ?? "" });
  }

  private finish(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    all.delete(this);
    this.settle(loadError(aborted, "ERR_ABORTED", this.state.url));
    this.debugger.detach();
    this.emit("destroyed");
  }

  private settle(error?: Error): void {
    const { pending } = this;
    this.pending = undefined;
    if (error) pending?.reject(error); else pending?.resolve();
  }

  private update(next: PageState): void {
    const before = this.state;
    this.state = next;
    if (next.reason === "start") {
      this.status = -1;
      this.navigating = true;
      this.emit("did-start-navigation", {}, next.target, false, true);
    } else if (next.reason === "redirect") {
      const event = new PreventableEvent();
      this.emit("will-redirect", event, next.target, false, true);
      if (event.defaultPrevented) this.stop();
    }
    if (next.loading !== before.loading && next.loading) this.emit("did-start-loading", {});
    if (next.reason === "navigate") {
      this.navigating = false;
      this.emit("did-navigate", {}, next.url, this.status, "");
    } else if (next.reason === "" && next.url !== before.url && !this.navigating) {
      this.emit("did-start-navigation", {}, next.url, true, true);
      this.emit("did-navigate-in-page", {}, next.url, true);
    }
    if (next.title !== before.title) this.emit("page-title-updated", {}, next.title, true);
    if (next.reason === "dom-ready") this.emit("dom-ready", {});
    if (next.reason === "finish") { this.settle(); this.emit("did-finish-load", {}); this.session.cookies.emit("changed"); }
    if (next.loading !== before.loading && !next.loading) this.emit("did-stop-loading", {});
  }

  private failed({ url, code, description }: { url: string; code: number; description: string }): void {
    // -999 是被新的导航或停止取消，102 是交给了下载。
    const cancelled = code === -999 || code === 102;
    this.navigating = false;
    // 前一次导航被这次取代时，取消通知属于前一次。
    if (!cancelled || !this.pending || sameAddress(url, this.pending.url)) this.settle(loadError(cancelled ? aborted : code, description, url));
    this.emit("did-fail-load", {}, cancelled ? aborted : code, description, url, true);
  }

  private ask(dialog: PageDialog): void {
    const answer = (accept: boolean, text = ""): void => { this.post("page.dialog", { token: dialog.token, accept, text }); };
    if (dialog.type === "media") {
      const handler = this.session.permission;
      if (!handler) { answer(false); return; }
      handler(this, "media", (granted) => { answer(granted); }, { requestingUrl: dialog.origin, mediaTypes: dialog.mediaTypes });
      return;
    }
    if (dialog.type === "beforeunload") {
      const event = new PreventableEvent();
      this.emit("will-prevent-unload", event);
      answer(event.defaultPrevented);
      // 留在原来的网页时系统不会再通知，正在打开的地址按取消处理。
      if (!event.defaultPrevented) {
        this.failed({ url: this.pending?.url ?? this.state.url, code: -999, description: "ERR_ABORTED" });
        this.state.loading = false;
        this.emit("did-stop-loading", {});
      }
      return;
    }
    this.dialog = dialog;
    this.debugger.emit("message", {}, "Page.javascriptDialogOpening", { type: dialog.type, message: dialog.message, defaultPrompt: dialog.defaultValue ?? "", url: this.state.url });
    this.emit("-run-dialog", { dialogType: dialog.type, messageText: dialog.message }, answer);
  }

  /** 文件先存进临时位置，由分区的 will-download 决定留下还是取消。没有给出位置时询问用户。 */
  private download({ token, name, state }: { token: string; name?: string; state: string }): void {
    if (state !== "started") {
      this.downloads.get(token)?.emit("done", {}, state);
      this.downloads.delete(token);
      return;
    }
    const event = new PreventableEvent();
    let target: string | undefined;
    const item = Object.assign(new EventEmitter(), { getFilename: () => name ?? "download", setSavePath: (file: string) => { target = file; } });
    this.session.emit("will-download", event, item, this);
    if (event.defaultPrevented) { this.post("page.saveDownload", { token, url: "" }); return; }
    this.downloads.set(token, item);
    void (async () => {
      const file = target ?? (await systemDialog.showSaveDialog({ defaultPath: name })).filePath;
      await this.call("page.saveDownload", { token, url: file });
    })().catch(() => { item.emit("done", {}, "interrupted"); this.downloads.delete(token); });
  }
}

function loadError(code: number, description: string, url: string): Error {
  return Object.assign(new Error(`${description} (${String(code)}) loading '${url.slice(0, 200)}'`), { errno: code, code: description });
}

function sameAddress(a: string, b: string): boolean {
  return URL.canParse(a) && URL.canParse(b) ? new URL(a).href === new URL(b).href : a === b;
}
