import { z } from "zod";
import type { DesktopBrowserService } from "../electron/main/DesktopBrowserService.js";
import type { WebContents } from "./electron/contents.js";

/** 网页的弹窗，或替网页向用户提出的请求。请求带有两个按钮的名字。 */
interface PageDialog { confirm: boolean; message: string; refuse?: string; agree?: string }
/** dialog 为 null 表示已经消失。 */
export interface BrowserLiveUpdate { dialog: PageDialog | null }

type WatchedTab = ReturnType<DesktopBrowserService["watchEmbeddedTab"]>;

class LiveTab {
  readonly contents: WebContents;
  private pending: BrowserLiveUpdate | undefined;
  private waiting: ((update: BrowserLiveUpdate | null) => void) | undefined;
  private question: ((accept: boolean) => void) | undefined;
  private stopped = false;

  constructor(readonly tabId: string, private readonly tab: WatchedTab, private readonly onStop: (tab: LiveTab) => void) {
    const contents = this.contents = tab.view.webContents as unknown as WebContents;
    contents.on("did-navigate", this.withdraw);
    contents.once("destroyed", this.stop);
    contents.debugger.on("message", this.onMessage);
    this.showDialog();
  }

  /** 每次只交出一份变化，界面处理完再来取。 */
  next(): Promise<BrowserLiveUpdate | null> {
    this.waiting?.(null);
    this.waiting = undefined;
    if (this.stopped) return Promise.resolve(null);
    return new Promise((resolve) => { this.waiting = resolve; this.deliver(); });
  }

  answer(accept: boolean): void {
    const { question } = this;
    this.question = undefined;
    if (question) question(accept);
    else this.tab.dialog?.answer(accept);
  }

  /** 在面板里询问用户，与网页弹窗共用一处。已经有一个没回答时不叠加，按不同意处理。 */
  async confirm(message: string, refuse: string, agree: string): Promise<boolean> {
    if (this.stopped || this.question || this.tab.dialog) return false;
    return await new Promise((resolve) => {
      this.question = resolve;
      this.push({ confirm: true, message, refuse, agree });
    });
  }

  /** 网页停在弹窗上，先回答它。 */
  showDialog(): void {
    const { dialog } = this.tab;
    if (!dialog) return;
    this.withdraw();
    this.push({ confirm: dialog.type === "confirm", message: dialog.message });
  }

  /** 换了网页，或网页自己弹窗时，还没回答的提问作废。 */
  private readonly withdraw = (): void => {
    if (!this.question) return;
    this.question(false);
    this.question = undefined;
    this.push(null);
  };

  readonly stop = (): void => {
    if (this.stopped) return;
    this.stopped = true;
    this.contents.off("did-navigate", this.withdraw);
    this.contents.off("destroyed", this.stop);
    this.contents.debugger.off("message", this.onMessage);
    this.question?.(false);
    this.waiting?.(null);
    this.waiting = undefined;
    this.onStop(this);
  };

  // Agent 也可能替用户回答了弹窗。
  private readonly onMessage = (_event: unknown, method: string): void => {
    if (method === "Page.javascriptDialogClosed" && !this.question) this.push(null);
  };

  private push(dialog: PageDialog | null): void {
    if (this.stopped) return;
    this.pending = { dialog };
    this.deliver();
  }

  private deliver(): void {
    if (!this.waiting || !this.pending) return;
    const [resolve, update] = [this.waiting, this.pending];
    this.waiting = undefined; this.pending = undefined;
    resolve(update);
  }
}

const inputSchema = z.array(z.object({ type: z.literal("dialog"), accept: z.boolean() }).strict()).max(20);

/** 面板里正在看的共享标签。网页由界面直接显示，这里只转达弹窗和权限询问。同一时间只有一个。 */
export class BrowserLive {
  private current: LiveTab | undefined;

  constructor(private readonly browser: Pick<DesktopBrowserService, "watchEmbeddedTab" | "leaveEmbeddedTab">) {}

  /** 开始或停止显示，返回界面用来找到网页的编号。 */
  async show(projectId: string, tabId: string, visible: boolean): Promise<string | null> {
    if (!visible) {
      if (this.current?.tabId === tabId) this.current.stop();
      return null;
    }
    if (this.current?.tabId !== tabId) {
      this.current?.stop();
      const shown = (): LiveTab | undefined => this.current?.tabId === tabId ? this.current : undefined;
      const watched = this.browser.watchEmbeddedTab(projectId, tabId, {
        release: () => { shown()?.stop(); },
        confirm: async (...question) => await shown()?.confirm(...question) ?? false,
        dialogOpened: () => { shown()?.showDialog(); }
      });
      this.current = new LiveTab(tabId, watched, (stopped) => {
        this.browser.leaveEmbeddedTab(stopped.tabId);
        if (this.current === stopped) this.current = undefined;
      });
    }
    return await this.current.contents.ready();
  }

  async next(tabId: string): Promise<BrowserLiveUpdate | null> {
    return this.current?.tabId === tabId ? await this.current.next() : null;
  }

  async input(tabId: string, events: unknown): Promise<void> {
    for (const { accept } of inputSchema.parse(events)) if (this.current?.tabId === tabId) this.current.answer(accept);
  }

  dispose(): void {
    this.current?.stop();
  }
}
