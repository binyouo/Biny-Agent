import { BaseWindow, type WebContents } from "electron";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { describeBrowserKey } from "../../browser/keyInput.js";
import type { DesktopBrowserService } from "../electron/main/DesktopBrowserService.js";

const coordinate = z.number().finite().min(-100_000).max(100_000);
const modifiers = z.number().int().min(0).max(15);
const point = { x: coordinate, y: coordinate, modifiers };
const areaSchema = z.object({ x: coordinate, y: coordinate, width: z.number().int().min(1).max(8_192), height: z.number().int().min(1).max(8_192) }).strict();
const inputSchema = z.array(z.discriminatedUnion("type", [
  z.object({ type: z.literal("move"), ...point, pressed: z.boolean() }).strict(),
  z.object({ type: z.enum(["press", "release"]), ...point, button: z.enum(["left", "right", "middle"]), clicks: z.number().int().min(1).max(3) }).strict(),
  z.object({ type: z.literal("wheel"), ...point, deltaX: coordinate, deltaY: coordinate }).strict(),
  z.object({ type: z.enum(["keyDown", "keyUp"]), key: z.string().min(1).max(20), modifiers, text: z.string().max(8).optional(), repeat: z.boolean().optional() }).strict(),
  z.object({ type: z.literal("text"), text: z.string().max(100_000) }).strict(),
  z.object({ type: z.literal("compose"), text: z.string().max(4_000), caret: z.number().int().min(0).max(4_000) }).strict(),
  z.object({ type: z.literal("command"), command: z.enum(["copy", "cut", "paste", "selectAll", "undo", "redo"]) }).strict(),
  z.object({ type: z.literal("choose"), index: z.number().int().min(-1).max(100_000) }).strict(),
  z.object({ type: z.literal("dialog"), accept: z.boolean() }).strict()
])).max(500);
type LiveInput = z.infer<typeof inputSchema>[number];

interface Box { x: number; y: number; width: number; height: number }
interface Choices extends Box { selected: number; items: Array<{ label: string; group?: string; disabled: boolean }> }
/** Electron 不支持 prompt，只会有提示和确认。替网页向用户提出请求时带上两个按钮的名字。 */
interface PageDialog { confirm: boolean; message: string; refuse?: string; agree?: string }
/** 一次交给界面的变化。choices 和 dialog 为 null 表示已经消失。 */
export interface BrowserLiveUpdate {
  frame?: { image: string; width: number; height: number };
  cursor?: string;
  caret?: Box;
  choices?: Choices | null;
  dialog?: PageDialog | null;
}

// macOS 的组合键由系统翻译成编辑命令，转发的按键要自己带上。
const editingCommands: Readonly<Record<string, string>> = {
  "4:ArrowLeft": "moveToLeftEndOfLine", "4:ArrowRight": "moveToRightEndOfLine", "4:ArrowUp": "moveToBeginningOfDocument", "4:ArrowDown": "moveToEndOfDocument",
  "12:ArrowLeft": "moveToLeftEndOfLineAndModifySelection", "12:ArrowRight": "moveToRightEndOfLineAndModifySelection",
  "12:ArrowUp": "moveToBeginningOfDocumentAndModifySelection", "12:ArrowDown": "moveToEndOfDocumentAndModifySelection",
  "1:ArrowLeft": "moveWordLeft", "1:ArrowRight": "moveWordRight", "9:ArrowLeft": "moveWordLeftAndModifySelection", "9:ArrowRight": "moveWordRightAndModifySelection",
  "4:Backspace": "deleteToBeginningOfLine", "1:Backspace": "deleteWordBackward", "1:Delete": "deleteWordForward"
};
const commandKeys = { copy: ["c", 4], cut: ["x", 4], paste: ["v", 4], selectAll: ["a", 4], undo: ["z", 4], redo: ["z", 12] } as const;

const isolatedWorld = 1_077;
// 沿同源框架和影子树找到真正的元素，累计它相对视口的偏移。
const locate = `const locate = (pick) => {
  let element = pick(document, 0, 0), left = 0, top = 0;
  for (;;) {
    let root = element?.shadowRoot;
    if (!root && element?.tagName === "IFRAME") {
      try { root = element.contentDocument; } catch { root = null; }
      if (root) { const r = element.getBoundingClientRect(); left += r.left + element.clientLeft; top += r.top + element.clientTop; }
    }
    const inner = root ? pick(root, left, top) : null;
    if (!inner || inner === element) return { element, left, top };
    element = inner;
  }
};`;
const caretScript = `(() => { ${locate}
  const { element, left, top } = locate(root => root.activeElement);
  if (!element || element === element.ownerDocument.body) return null;
  let r = element.getBoundingClientRect();
  if (element.isContentEditable) {
    const selection = element.ownerDocument.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    range?.collapse(false);
    r = range?.getClientRects()[0] ?? r;
  } else if (!/^(INPUT|TEXTAREA)$/u.test(element.tagName)) return null;
  return { x: left + r.left, y: top + r.top, width: r.width, height: Math.min(r.height, 40) };
})()`;
const choicesScript = (at?: { x: number; y: number }): string => `(() => { ${locate}
  const { element, left, top } = locate(${at ? `(root, l, t) => root.elementFromPoint(${at.x} - l, ${at.y} - t)` : "root => root.activeElement"});
  const select = element?.closest?.("select");
  if (!select || select.disabled || select.multiple || select.size > 1) return null;
  select.focus();
  globalThis.binySelect = select;
  const r = select.getBoundingClientRect();
  return { x: left + r.left, y: top + r.top, width: r.width, height: r.height, selected: select.selectedIndex,
    items: [...select.options].slice(0, 2000).map(o => ({ label: (o.label || o.text).slice(0, 300), group: o.parentElement?.tagName === "OPTGROUP" ? o.parentElement.label.slice(0, 300) : undefined,
      disabled: o.disabled || !!o.parentElement?.disabled })) };
})()`;
const chooseScript = (index: number): string => `(() => {
  const select = globalThis.binySelect; globalThis.binySelect = undefined;
  if (!select?.isConnected || ${index} < 0 || !select.options[${index}] || select.selectedIndex === ${index}) return;
  select.selectedIndex = ${index};
  for (const type of ["input", "change"]) select.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
})()`;

type WatchedTab = ReturnType<DesktopBrowserService["watchEmbeddedTab"]>;

class LiveTab {
  private readonly contents: WebContents;
  private pending: BrowserLiveUpdate = {};
  private acknowledgements: number[] = [];
  private waiting: ((update: BrowserLiveUpdate | null) => void) | undefined;
  private drag: { data: unknown; entered: boolean } | undefined;
  private pressed = false;
  private swallowRelease = false;
  private question: ((accept: boolean) => void) | undefined;
  private stopped = false;

  constructor(readonly tabId: string, private readonly tab: WatchedTab, private readonly host: BaseWindow, private readonly onStop: (tab: LiveTab) => void) {
    this.contents = tab.view.webContents;
  }

  async start(area: Box): Promise<void> {
    const contents = this.contents;
    this.host.contentView.addChildView(this.tab.view);
    this.tab.view.setVisible(true);
    this.resize(area);
    contents.on("cursor-changed", this.onCursor);
    contents.on("did-navigate", this.withdraw);
    contents.once("destroyed", this.stop);
    if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
    contents.debugger.on("message", this.onMessage);
    contents.debugger.on("detach", this.stop);
    this.showDialog();
    await this.send("Page.enable");
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    // 网页里的拖放若交给系统，会从看不见的窗口开始拖动。
    await this.send("Input.setInterceptDrags", { enabled: true });
    await this.cast();
  }

  /** 宿主窗口与面板重合，画面才会用面板所在显示器的清晰度，系统选择器也会出现在对的位置。 */
  resize(area: Box): boolean {
    const before = this.tab.view.getBounds();
    this.host.setBounds({ x: Math.round(area.x), y: Math.round(area.y), width: area.width, height: area.height });
    this.tab.view.setBounds({ x: 0, y: 0, width: area.width, height: area.height });
    return before.width !== area.width || before.height !== area.height;
  }

  async cast(): Promise<void> {
    if (!this.stopped) await this.send("Page.startScreencast", { format: "jpeg", quality: 85 });
  }

  /** 每次只交出一份变化，界面处理完再来取；没有取走之前网页不会继续编码新画面。 */
  next(): Promise<BrowserLiveUpdate | null> {
    this.waiting?.(null);
    this.waiting = undefined;
    if (this.stopped) return Promise.resolve(null);
    return new Promise((resolve) => { this.waiting = resolve; this.deliver(); });
  }

  async input(events: LiveInput[]): Promise<void> {
    for (const event of events) {
      if (this.stopped) return;
      await this.apply(event);
    }
  }

  /** 在面板里询问用户，与网页弹窗共用一处。已经有一个没回答时不叠加，按不同意处理。 */
  async confirm(message: string, refuse: string, agree: string): Promise<boolean> {
    if (this.stopped || this.question || this.tab.dialog) return false;
    return await new Promise((resolve) => {
      this.question = resolve;
      this.push({ dialog: { confirm: true, message, refuse, agree } });
    });
  }

  /** 网页停在弹窗上，先回答它。 */
  showDialog(): void {
    const { dialog } = this.tab;
    if (!dialog) return;
    this.withdraw();
    this.push({ dialog: { confirm: dialog.type === "confirm", message: dialog.message } });
  }

  /** 换了网页，或网页自己弹窗时，还没回答的提问作废。 */
  private readonly withdraw = (): void => {
    if (!this.question) return;
    this.question(false);
    this.question = undefined;
    this.push({ dialog: null });
  };

  readonly stop = (): void => {
    if (this.stopped) return;
    this.stopped = true;
    const contents = this.contents;
    if (!contents.isDestroyed()) {
      contents.off("cursor-changed", this.onCursor);
      contents.off("did-navigate", this.withdraw);
      contents.off("destroyed", this.stop);
      contents.debugger.off("message", this.onMessage);
      contents.debugger.off("detach", this.stop);
      if (contents.debugger.isAttached()) {
        for (const [method, params] of [["Page.stopScreencast", {}], ["Input.setInterceptDrags", { enabled: false }], ["Emulation.setFocusEmulationEnabled", { enabled: false }]] as const) void this.send(method, params);
      }
      // 浮窗打开时网页已经移过去了，只收回仍在宿主窗口里的。
      if (!this.host.isDestroyed() && this.host.contentView.children.includes(this.tab.view)) this.host.contentView.removeChildView(this.tab.view);
    }
    this.question?.(false);
    this.waiting?.(null);
    this.waiting = undefined;
    this.onStop(this);
  };

  private readonly onCursor = (_event: unknown, cursor: string): void => { this.push({ cursor }); };

  private readonly onMessage = (_event: unknown, method: string, params: Record<string, unknown>): void => {
    if (method === "Page.screencastFrame") {
      const { data, sessionId, metadata } = params as { data: string; sessionId: number; metadata: { deviceWidth: number; deviceHeight: number } };
      this.acknowledgements.push(sessionId);
      this.push({ frame: { image: data, width: metadata.deviceWidth, height: metadata.deviceHeight } });
    } else if (method === "Input.dragIntercepted") { if (this.pressed) this.drag = { data: params.data, entered: false }; }
    // Agent 也可能替用户回答了弹窗。
    else if (method === "Page.javascriptDialogClosed" && !this.question) this.push({ dialog: null });
  };

  private push(update: BrowserLiveUpdate): void {
    if (this.stopped) return;
    Object.assign(this.pending, update);
    this.deliver();
  }

  private deliver(): void {
    if (!this.waiting || Object.keys(this.pending).length === 0) return;
    const [resolve, update, acknowledgements] = [this.waiting, this.pending, this.acknowledgements];
    this.waiting = undefined; this.pending = {}; this.acknowledgements = [];
    resolve(update);
    for (const sessionId of acknowledgements) void this.send("Page.screencastFrameAck", { sessionId });
  }

  /** 网页随时可能导航或关闭，转发失败不影响后面的操作。 */
  private async send(method: string, params: Record<string, unknown> = {}): Promise<void> {
    if (this.contents.isDestroyed()) return;
    await this.contents.debugger.sendCommand(method, params).catch(() => undefined);
  }

  /** 网页忙或弹窗打开时按键不会返回，最多等一小会儿，后面的操作仍按顺序送达。 */
  private async dispatch(method: string, params: Record<string, unknown>): Promise<void> {
    await Promise.race([this.send(method, params), delay(150)]);
  }

  private async evaluate(code: string): Promise<unknown> {
    if (this.contents.isDestroyed()) return undefined;
    return await Promise.race([this.contents.executeJavaScriptInIsolatedWorld(isolatedWorld, [{ code }]).catch(() => undefined), delay(150)]);
  }

  private async openChoices(at?: { x: number; y: number }): Promise<boolean> {
    const choices = await this.evaluate(choicesScript(at)) as Choices | null | undefined;
    if (choices) this.push({ choices });
    return !!choices;
  }

  private async reportCaret(): Promise<void> {
    const caret = await this.evaluate(caretScript) as Box | null | undefined;
    if (caret) this.push({ caret });
  }

  private async apply(event: LiveInput): Promise<void> {
    switch (event.type) {
      case "move": case "release": {
        const { x, y } = event;
        if (event.type === "release") {
          this.pressed = false;
          if (this.swallowRelease) { this.swallowRelease = false; return; }
        }
        if (this.drag) {
          const { data, entered } = this.drag;
          this.drag.entered = true;
          const at = { x, y, data, modifiers: event.modifiers };
          if (!entered) await this.dispatch("Input.dispatchDragEvent", { type: "dragEnter", ...at });
          await this.dispatch("Input.dispatchDragEvent", { type: "dragOver", ...at });
          if (event.type === "move") return;
          this.drag = undefined;
          await this.dispatch("Input.dispatchDragEvent", { type: "drop", ...at });
        }
        await this.dispatch("Input.dispatchMouseEvent", event.type === "move"
          ? { type: "mouseMoved", x, y, modifiers: event.modifiers, ...event.pressed && { button: "left", buttons: 1 } }
          : { type: "mouseReleased", x, y, modifiers: event.modifiers, button: event.button, clickCount: event.clicks });
        if (event.type === "release") await this.reportCaret();
        return;
      }
      case "press":
        // 下拉框的系统菜单不在网页画面里，由界面显示同样的选项。
        if (event.button === "left" && await this.openChoices(event)) { this.swallowRelease = true; return; }
        this.swallowRelease = false;
        this.pressed = true;
        this.drag = undefined;
        await this.dispatch("Input.dispatchMouseEvent", { type: "mousePressed", x: event.x, y: event.y, modifiers: event.modifiers, button: event.button, clickCount: event.clicks });
        return;
      case "wheel":
        await this.dispatch("Input.dispatchMouseEvent", { type: "mouseWheel", x: event.x, y: event.y, modifiers: event.modifiers, deltaX: event.deltaX, deltaY: event.deltaY });
        return;
      case "keyDown": case "keyUp": {
        if (event.type === "keyDown" && [" ", "ArrowUp", "ArrowDown"].includes(event.key) && event.modifiers === 0 && await this.openChoices()) return;
        const { text, ...identity } = describeBrowserKey(event.key);
        const command = editingCommands[`${event.modifiers}:${event.key}`];
        const typed = (event.modifiers & 7) === 0 ? event.text ?? text : undefined;
        await this.dispatch("Input.dispatchKeyEvent", event.type === "keyUp" ? { type: "keyUp", ...identity, modifiers: event.modifiers }
          : { type: typed ? "keyDown" : "rawKeyDown", ...identity, modifiers: event.modifiers, text: typed, autoRepeat: event.repeat, commands: command ? [command] : undefined });
        return;
      }
      case "text":
        await this.dispatch("Input.insertText", { text: event.text });
        await this.reportCaret();
        return;
      case "compose":
        await this.dispatch("Input.imeSetComposition", { text: event.text, selectionStart: event.caret, selectionEnd: event.caret });
        await this.reportCaret();
        return;
      case "command": {
        const [key, held] = commandKeys[event.command];
        const identity = { ...describeBrowserKey(key), text: undefined, modifiers: held };
        await this.dispatch("Input.dispatchKeyEvent", { type: "rawKeyDown", ...identity, commands: [event.command] });
        await this.dispatch("Input.dispatchKeyEvent", { type: "keyUp", ...identity });
        return;
      }
      case "choose":
        await this.evaluate(chooseScript(event.index));
        return;
      case "dialog": {
        const { question } = this;
        this.question = undefined;
        if (question) question(event.accept);
        else this.tab.dialog?.answer(event.accept);
        return;
      }
      default: {
        const unhandled: never = event;
        throw new Error(`未知的网页操作：${String(unhandled)}`);
      }
    }
  }
}

/** 把共享浏览器的标签画面送进 MyGo 面板，并转回鼠标、键盘和输入法。同一时间只有面板里显示的那个标签有画面。 */
export class BrowserLive {
  private current: LiveTab | undefined;
  private host: BaseWindow | undefined;

  constructor(private readonly browser: Pick<DesktopBrowserService, "watchEmbeddedTab" | "leaveEmbeddedTab">) {}

  /** 开始显示、移动或缩放。area 是网页区域在屏幕上的位置，null 表示不再显示。 */
  async show(projectId: string, tabId: string, input: unknown): Promise<void> {
    const area = areaSchema.nullable().parse(input);
    if (!area) {
      if (this.current?.tabId === tabId) this.current.stop();
      return;
    }
    if (this.current?.tabId === tabId) {
      if (this.current.resize(area)) await this.current.cast();
      return;
    }
    this.current?.stop();
    const shown = (): LiveTab | undefined => this.current?.tabId === tabId ? this.current : undefined;
    const watched = this.browser.watchEmbeddedTab(projectId, tabId, {
      release: () => { shown()?.stop(); },
      confirm: async (...question) => await shown()?.confirm(...question) ?? false,
      dialogOpened: () => { shown()?.showDialog(); }
    });
    this.host ??= new BaseWindow({ show: false, frame: false, focusable: false, skipTaskbar: true, enableLargerThanScreen: true, width: area.width, height: area.height });
    const tab = new LiveTab(tabId, watched, this.host, (stopped) => {
      this.browser.leaveEmbeddedTab(stopped.tabId);
      if (this.current === stopped) this.current = undefined;
    });
    this.current = tab;
    try { await tab.start(area); }
    catch (error) { tab.stop(); throw error; }
  }

  async next(tabId: string): Promise<BrowserLiveUpdate | null> {
    return this.current?.tabId === tabId ? await this.current.next() : null;
  }

  async input(tabId: string, events: unknown): Promise<void> {
    const parsed = inputSchema.parse(events);
    if (this.current?.tabId === tabId) await this.current.input(parsed);
  }

  dispose(): void {
    this.current?.stop();
    if (this.host && !this.host.isDestroyed()) this.host.destroy();
    this.host = undefined;
  }
}
