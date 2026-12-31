import { promises as fs } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
import { assertFetchableUrl, type HostnameResolver } from "../../../tools/web/addressPolicy.js";
import { promisify } from "node:util";
import { BrowserWindow, WebContentsView, clipboard, session, type NativeImage, type WebContents, type Cookie, type CookiesSetDetails } from "electron";
import { desktopIpc, type DesktopCookieJarStatus, type DesktopBrowserSnapshot, type DesktopBrowserTab, type DesktopBrowserAction, type DesktopBrowserBounds } from "../../protocol.js";
import type { BrowserAutomationEndpoint, BrowserDomSnapshot } from "../../../tools/browser.js";
import { BrowserRelay } from "../../../browser/BrowserRelay.js";
import type { AskUser, PageViewer } from "./webPermissions.js";
import { pageOperation as browserPageOperation, paintedExpression } from "../../../browser-extension/page.js";
import { browserRelayFile } from "../../../browser/relayClient.js";
import { relayBinarySchema, relaySchemas } from "../../../browser/relayProtocol.js";
import { browserLocatorActionSchema, browserLocatorReadSchema } from "../../../browser/locatorSchema.js";
import { browserCuaSchema, browserDomActionSchema, browserDomSnapshotSchema, type BrowserCuaArgs } from "../../../browser/cuaSchema.js";
import { browserEditingCommands, describeBrowserKey, isBrowserClipboardChord, parseBrowserChord, type BrowserModifier } from "../../../browser/keyInput.js";
import { browserDialogAutoReplySchema } from "../../../browser/dialogSchema.js";
import { browserClipboardReadSchema, browserClipboardWriteSchema, maxBrowserClipboardImageBytes, maxBrowserClipboardReadCharacters } from "../../../browser/clipboardSchema.js";
import { browserCdpSchema } from "../../../browser/cdpSchema.js";
import { browserReadSchema } from "../../../browser/readSchema.js";
import { pageUnchanged, readPageMark, settlePage } from "./browserActionReceipt.js";
import { loadUntilDomReady } from "./browserPageRead.js";
import { googleWorkspaceExportFormats, googleWorkspaceExportUrl } from "../../../browser/googleWorkspaceExport.js";
import { extractReadableHtml } from "../../../tools/web/html.js";
import { prepareBrowserExtension, refreshBrowserExtension, writeExtensionCredentials } from "../../../browser/extensionAssets.js";
import { redactSecrets } from "../../../utils/redaction.js";
import type { RelayStatus } from "../../../browser/relayProtocol.js";
import {
  parseCookieJar,
  serializeCookieJar,
  summarizeCookieJar,
  writeCookieJar,
  type StoredCookie
} from "../../../tools/web/cookieJar.js";
import { listBrowserProfiles, readBrowserProfileCookies, readBrowserProfileHistory } from "./browserProfileCookies.js";
import { browserProfileHistorySchema } from "../../../browser/profileHistorySchema.js";
import { ToolOutcomeUnknownError } from "../../../tools/types.js";
import { localIpcEndpoint, removeLocalIpcEndpoint, secureLocalIpcEndpoint } from "../../../utils/localIpc.js";
import { BrowserEnvironmentStore, browserPartitionForEnvironment, type BrowserEnvironmentInput } from "../../browserEnvironments.js";

const execFileAsync = promisify(execFile);

/** 单独为一次读取准备的分区。collect 把新的登录状态带回原分区，dispose 在网页都关闭后调用。 */
interface IsolatedPartition { partition: string; collect(): Promise<void>; dispose(): Promise<void> }

async function fitJpeg(image: Buffer, size: { width: number; height?: number }, quality: number): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  return await sharp(image).resize({ ...size, fit: size.height ? "fill" : "inside" }).flatten({ background: "#ffffff" }).jpeg({ quality }).toBuffer();
}

const browserPartition = "persist:biny-browser";
const xiaohongshuPartition = "persist:biny-xiaohongshu";
const homeUrl = "https://www.google.com";
const syncDebounceMs = 800;
/** Agent 停下这么久后，没有显示出来的网页恢复隐藏。 */
const operatedIdleMs = 30_000;

class BrowserInputNotDispatchedError extends Error {}

const browserActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("new"), url: z.string().url().refine(isHttpUrl).optional(), environmentId: z.string().min(1).max(64).optional() }).strict(),
  z.object({ type: z.literal("navigate"), tabId: z.string().min(1).max(240), url: z.string().url().refine(isHttpUrl) }).strict(),
  z.object({ type: z.enum(["close", "select", "back", "forward", "reload", "stop", "float"]), tabId: z.string().min(1).max(240) }).strict()
]);

interface EmbeddedTab { view: WebContentsView; state: DesktopBrowserTab; navigation: number; inspection: number; agentSessionId?: string; popup?: BrowserWindow; dialog?: PageDialog; dismissedDialog?: PageDialog; acting?: { opened?: string }; leave?: true | (() => void) }
/** 还没有回答的网页弹窗。 */
interface PageDialog { type: string; message: string; answer(accept: boolean, text?: string): void }
/** 在面板里看着一个标签的一方。 */
interface TabViewer { release(): void; confirm: AskUser; dialogOpened(): void }
interface EmbeddedProject { revision: number; tabs: Map<string, EmbeddedTab>; activeId?: string }
type BrowserActionTarget = (contents: WebContents) => void;
interface BrowserDomSnapshotTarget { tag: string; role?: string; name: string; selector: string; href?: string; box: { x: number; y: number; width: number; height: number } }
interface BrowserDomSnapshotReferences { id: string; url: string; elements: Map<string, BrowserDomSnapshotTarget> }
interface BrowserDialogWatcher { close(): void; dialog?: Record<string, unknown>; autoReply?: { behavior: "accept" | "dismiss"; text?: string }; autoReplyPending?: boolean; autoReplyError?: string }

export class DesktopBrowserService {
  private desktopCommand?: (args: Record<string, unknown>) => Promise<unknown>;

  attachDesktopCommands(handler: (args: Record<string, unknown>) => Promise<unknown>): void { this.desktopCommand = handler; }
  private previewActivity?: (source: { id: string; label: string; projectId?: string; sessionId?: string; capture: () => Promise<import("../../../computer/protocol.js").ComputerImage> }) => void;
  attachPreviewActivity(listener: typeof this.previewActivity): void { this.previewActivity = listener; }
  private computerUse?: (method: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  attachComputerUse(handler: (method: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>): void { this.computerUse = handler; }
  private relay?: BrowserRelay;
  private relayStarting?: Promise<void>;
  private relayChanging = false;

  async startRelay(): Promise<void> {
    if (this.relay) return;
    if (!this.relayStarting) this.relayStarting = (async () => {
      const relay = new BrowserRelay(browserRelayFile(), { onCredentials: writeExtensionCredentials });
      // 扩展文件换不成时照常连接，旧扩展还能用。
      relay.extensionVersion = await refreshBrowserExtension().catch((error: unknown) => { console.warn("[BrowserRelay]", redactSecrets(String(error))); return undefined; });
      await relay.start();
      this.relay = relay;
      relay.attachActivity(target => {
        this.previewActivity?.({ id: `relay:${target.browserId}:${target.tabId}`, label: target.browserName, sessionId: target.sessionId,
          capture: async () => {
            const response = await relay.glance(target.browserId, target.tabId);
            const image = await fitJpeg(Buffer.from(response.data, "base64"), { width: 1024 }, 50);
            if (image.byteLength > 1048576) throw new Error("browser_preview_budget_exceeded");
            return { mimeType: "image/jpeg", dataBase64: image.toString("base64") };
          }
        });
      });
    })().finally(() => { this.relayStarting = undefined; });
    await this.relayStarting;
  }

  relayStatus(): RelayStatus { return this.relay?.status() ?? { running: false, connected: false, browsers: [] }; }

  /** 把扩展放进目录，连同它自己连接需要的端口和凭据。 */
  async installRelay(): Promise<{ extensionPath: string }> {
    return await this.changeRelay(async () => await this.putExtension());
  }

  private async putExtension(renew = false): Promise<{ extensionPath: string }> {
    await this.startRelay();
    const extensionPath = await prepareBrowserExtension();
    this.relay!.extensionVersion = await refreshBrowserExtension();
    await this.relay!.connect(renew);
    return { extensionPath };
  }

  /** 恢复连接并复制配对地址，给不能从目录里读到凭据的扩展用。 */
  async setupRelay(regenerate = false): Promise<{ extensionPath: string }> {
    return await this.changeRelay(async () => {
      const installed = await this.putExtension(regenerate);
      clipboard.writeText(this.relay!.pairingUrl());
      return installed;
    });
  }

  async disconnectRelay(): Promise<void> { await this.changeRelay(async () => { await this.relay?.disconnect(); }); }

  private async changeRelay<T>(action: () => Promise<T>): Promise<T> {
    if (this.relayChanging) throw new Error("浏览器配对操作正在进行，请等待完成后再试。");
    this.relayChanging = true;
    try { return await action(); } finally { this.relayChanging = false; }
  }
  private window: BrowserWindow | undefined;
  private watched: { tab: EmbeddedTab; viewer: TabViewer } | undefined;
  private desktopWindow: BrowserWindow | undefined;
  private readonly embeddedProjects = new Map<string, EmbeddedProject>();
  private readonly environmentWindows = new Map<string, BrowserWindow>();
  private readonly environmentSaveTails = new Map<string, Promise<unknown>>();
  private readonly proxyReady = new Map<string, Promise<void>>();
  private readonly deletingBrowserEnvironments = new Set<string>();
  private automationContents: WebContents | undefined;
  private readonly domSnapshots = new WeakMap<WebContents, BrowserDomSnapshotReferences>();
  private readonly domSnapshotInvalidators = new WeakMap<WebContents, (...args: unknown[]) => void>();
  private shownBrowser: { projectId: string; tabId: string } | undefined;
  private readonly guardedPages = new Map<number, { allowPrivateNetwork: boolean; reject(error: Error): void }>();
  private readonly guardedPartitions = new Set<string>();
  private automationServer: net.Server | undefined;
  private automationCredentials: BrowserAutomationEndpoint | undefined;
  /** 每个会话自己排队。没有会话的操作会动到共用的页面，要等所有会话停下，之后的操作也等它。 */
  private readonly automationTails = new Map<string, Promise<void>>();
  private automationBarrier: Promise<void> = Promise.resolve();
  private readonly dialogWatchers = new Map<number, BrowserDialogWatcher>();
  /** Agent 刚操作过的网页，停下一会儿后移除。 */
  private readonly operated = new Map<WebContents, NodeJS.Timeout>();
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private syncTail = Promise.resolve();
  private cookieListenerAttached = false;
  private browserSessionManaged = false;

  constructor(
    /** 登录状态共享给命令行的文件。没有开启共享时返回 undefined，登录 Cookie 只留在浏览器自己的加密存储里。 */
    private readonly getJarPath: () => Promise<string | undefined>,
    private readonly assertCookieMutationAllowed: () => void = () => undefined,
    private readonly resolveWebHostname?: HostnameResolver,
    private readonly browserEnvironments = new BrowserEnvironmentStore(),
    // MyGo 没有 Electron 主窗口。标签由本服务持有，平时在后台运行，由面板或浮窗显示。
    private readonly detachedState?: (snapshot: DesktopBrowserSnapshot) => void,
    /** 系统网页引擎不能逐个拦截请求，由它为读取网页准备一个先检查地址的分区。没有时在 Electron 的请求拦截里检查。 */
    private readonly isolatePartition?: (partition: string, check: (url: URL) => Promise<void>) => Promise<IsolatedPartition>
  ) {}

  browserEnvironmentSnapshot() { return this.browserEnvironments.list(); }

  async initializeBrowserEnvironments(): Promise<void> {
    await Promise.all(this.browserEnvironments.list().filter((environment) => environment.id !== "default")
      .map((environment) => this.prepareBrowserEnvironment(environment.id)));
  }

  async createBrowserEnvironment(input: BrowserEnvironmentInput) {
    this.assertCookieMutationAllowed();
    const id = randomUUID();
    return await this.queueBrowserEnvironmentSave(id, async () => {
      const environment = await this.browserEnvironments.create(input, id);
      try { await this.applyBrowserEnvironmentProxy(id); }
      catch (error) { await this.browserEnvironments.delete(id); throw error; }
      return environment;
    });
  }

  async updateBrowserEnvironment(id: string, input: BrowserEnvironmentInput) {
    this.assertCookieMutationAllowed();
    return await this.queueBrowserEnvironmentSave(id, async () => {
      const previous = this.browserEnvironments.get(id);
      if (!previous || id === "default") throw new Error("浏览器环境不存在或不可修改。");
      const updated = await this.browserEnvironments.update(id, input);
      this.proxyReady.delete(id);
      try { await this.applyBrowserEnvironmentProxy(id); }
      catch (error) {
        await this.browserEnvironments.update(id, { name: previous.name, proxy: previous.proxy });
        this.proxyReady.delete(id);
        await this.applyBrowserEnvironmentProxy(id).catch(() => undefined);
        throw error;
      }
      return updated;
    });
  }

  private async queueBrowserEnvironmentSave<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const pending = this.environmentSaveTails.get(id) ?? Promise.resolve();
    const update = pending.catch(() => undefined).then(async () => {
      this.assertCookieMutationAllowed();
      return await operation();
    });
    this.environmentSaveTails.set(id, update);
    try { return await update; }
    finally {
      if (this.environmentSaveTails.get(id) === update) this.environmentSaveTails.delete(id);
    }
  }

  async deleteBrowserEnvironment(id: string): Promise<void> {
    this.assertCookieMutationAllowed();
    if (id === "default" || !this.browserEnvironments.get(id)) throw new Error("默认环境不可删除或浏览器环境不存在。");
    if (this.deletingBrowserEnvironments.has(id)) throw new Error("浏览器环境正在删除。");
    this.deletingBrowserEnvironments.add(id);
    try {
      const partition = browserPartitionForEnvironment(id);
      for (const [projectId, group] of this.embeddedProjects) {
        for (const [tabId, tab] of group.tabs) {
          if (tab.state.environmentId !== id) continue;
          tab.popup?.close();
          group.tabs.delete(tabId);
          if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
          this.tabHost()?.contentView.removeChildView(tab.view);
          if (group.activeId === tabId) group.activeId = group.tabs.keys().next().value;
          if (this.shownBrowser?.tabId === tabId) this.shownBrowser = undefined;
          if (this.automationContents === tab.view.webContents) this.automationContents = undefined;
        }
        this.emitBrowserState(projectId);
      }
      const window = this.environmentWindows.get(id);
      if (window && !window.isDestroyed()) window.destroy();
      this.environmentWindows.delete(id);
      const environmentSession = session.fromPartition(partition);
      const getAllWindows = (BrowserWindow as unknown as { getAllWindows?: () => BrowserWindow[] }).getAllWindows;
      for (const candidate of getAllWindows?.() ?? []) {
        if (candidate.webContents.session === environmentSession && !candidate.isDestroyed()) candidate.destroy();
      }
      await environmentSession.clearStorageData();
      await environmentSession.clearAuthCache();
      await environmentSession.clearCache();
      await this.browserEnvironments.delete(id);
      this.proxyReady.delete(id);
    } finally {
      this.deletingBrowserEnvironments.delete(id);
    }
  }

  async clearBrowserEnvironment(id: string): Promise<void> {
    this.assertCookieMutationAllowed();
    if (id === "default" || !this.browserEnvironments.get(id)) throw new Error("默认环境不可清空或浏览器环境不存在。");
    const partition = browserPartitionForEnvironment(id);
    const environmentSession = session.fromPartition(partition);
    await environmentSession.clearStorageData();
    await environmentSession.clearAuthCache();
    await environmentSession.clearCache();
  }

  async importBrowserEnvironmentCookies(sourceId: string, targetId: string): Promise<{ imported: number; failed: number }> {
    this.assertCookieMutationAllowed();
    if (sourceId === targetId) throw new Error("源环境和目标环境不能相同。");
    if (!this.browserEnvironments.get(sourceId) || !this.browserEnvironments.get(targetId)) throw new Error("浏览器环境不存在。");
    await this.prepareBrowserEnvironment(sourceId);
    await this.prepareBrowserEnvironment(targetId);
    const source = session.fromPartition(browserPartitionForEnvironment(sourceId));
    const target = session.fromPartition(browserPartitionForEnvironment(targetId));
    const cookies = await source.cookies.get({});
    for (const cookie of await target.cookies.get({})) {
      await target.cookies.remove(toCookiesSetDetails(toStoredCookie(cookie)).url, cookie.name);
    }
    // 目标环境的旧 Cookie 已经清掉，单条被拒绝时继续写其余的，避免留下残缺的登录状态。
    let imported = 0;
    for (const cookie of cookies) {
      try { await target.cookies.set(toCookiesSetDetails(toStoredCookie(cookie))); imported++; } catch { /* 数量在结果里说明 */ }
    }
    return { imported, failed: cookies.length - imported };
  }

  private requireBrowserEnvironment(id: string) {
    const environment = this.browserEnvironments.get(id);
    if (!environment) throw new Error("浏览器环境不存在。");
    if (this.deletingBrowserEnvironments.has(environment.id)) throw new Error("浏览器环境正在删除。");
    return environment;
  }

  async prepareBrowserEnvironment(id: string): Promise<void> {
    this.requireBrowserEnvironment(id);
    if (id === "default") return;
    let pending = this.proxyReady.get(id);
    if (!pending) {
      pending = this.applyBrowserEnvironmentProxy(id);
      this.proxyReady.set(id, pending);
      void pending.catch(() => { if (this.proxyReady.get(id) === pending) this.proxyReady.delete(id); });
    }
    await pending;
    this.requireBrowserEnvironment(id);
  }

  private async applyBrowserEnvironmentProxy(id: string): Promise<void> {
    const environment = this.browserEnvironments.get(id);
    if (!environment || id === "default") throw new Error("浏览器环境不存在或不能更改默认代理。");
    const environmentSession = session.fromPartition(browserPartitionForEnvironment(id));
    await environmentSession.setProxy({
      mode: environment.proxy.mode,
      proxyRules: environment.proxy.proxyRules,
      proxyBypassRules: environment.proxy.proxyBypassRules
    });
    await environmentSession.closeAllConnections();
  }

  attachDesktopWindow(host: BrowserWindow): void {
    if (this.desktopWindow === host) return;
    this.desktopWindow = host;
    host.once("closed", () => {
      for (const group of this.embeddedProjects.values()) for (const tab of group.tabs.values()) {
        tab.popup?.close();
        if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
      }
      this.embeddedProjects.clear(); this.shownBrowser = undefined;
      if (this.desktopWindow === host) this.desktopWindow = undefined;
    });
  }

  browserSnapshot(projectId: string): DesktopBrowserSnapshot {
    const group = this.embeddedProjects.get(projectId);
    return { projectId, revision: group?.revision ?? 0, activeId: group?.activeId, tabs: [...(group?.tabs.values() ?? [])].map((tab) => ({ ...tab.state })) };
  }

  async applyBrowserAction(projectId: string, input: unknown): Promise<DesktopBrowserSnapshot> {
    const action = browserActionSchema.parse(input);
    if (action.type === "new") {
      const snapshot = this.browserSnapshot(projectId);
      const active = snapshot.tabs.find(tab => tab.id === snapshot.activeId);
      await this.prepareBrowserEnvironment(action.environmentId ?? active?.environmentId ?? "default");
    }
    return this.browserAction(projectId, action);
  }

  browserAction(projectId: string, action: DesktopBrowserAction, partition?: string, background = false, isolated?: string): DesktopBrowserSnapshot {
    const host = this.desktopWindow;
    if (!this.detachedState && (!host || host.isDestroyed())) throw new Error("浏览器主窗口不可用。");
    if ((action.type === "new" || action.type === "navigate") && action.url !== undefined && !isHttpUrl(action.url)) throw new Error("浏览器仅支持 HTTP 和 HTTPS 地址。");
    let group = this.embeddedProjects.get(projectId);
    if (!group) { group = { revision: 0, tabs: new Map() }; this.embeddedProjects.set(projectId, group); }
    if (action.type === "new") {
      if (group.tabs.size >= 20) throw new Error("最多打开 20 个浏览器标签，请先关闭部分标签。");
      const current = group.activeId ? group.tabs.get(group.activeId) : undefined;
      const environmentId = action.environmentId ?? current?.state.environmentId ?? "default";
      const environment = this.requireBrowserEnvironment(environmentId);
      const targetPartition = partition ?? browserPartitionForEnvironment(environmentId);
      const managedEnvironmentPartition = targetPartition === browserPartitionForEnvironment(environmentId);
      if (!background) this.hideEmbeddedBrowser();
      if (targetPartition === browserPartition) this.attachCookieListener();
      const view = new WebContentsView({ webPreferences: { partition: isolated ?? targetPartition, contextIsolation: true, nodeIntegration: false, sandbox: true } });
      view.setBounds({ x: 0, y: 0, width: 1180, height: 820 });
      this.parkView(view);
      const id = randomUUID();
      const tab: EmbeddedTab = { view, navigation: 0, inspection: 0, state: {
        id, title: "新标签页", url: "", environmentId: managedEnvironmentPartition ? environment.id : undefined,
        environmentName: managedEnvironmentPartition ? environment.name : "小红书",
        environmentColor: managedEnvironmentPartition ? environment.color : "#f49bbc",
        loading: false, canGoBack: false, canGoForward: false
      } };
      group.tabs.set(id, tab);
      if (!background) group.activeId = id;
      const contents = view.webContents;
      this.automationContents = contents;
      const update = (): void => {
        if (contents.isDestroyed() || !group?.tabs.has(id)) return;
        const url = contents.getURL();
        tab.state = { ...tab.state, url: url === "about:blank" ? "" : url || tab.state.url, title: contents.getTitle() || "新标签页", loading: contents.isLoading(), canGoBack: contents.navigationHistory.canGoBack(), canGoForward: contents.navigationHistory.canGoForward() };
        this.emitBrowserState(projectId);
      };
      contents.on("did-start-loading", update); contents.on("did-stop-loading", update);
      contents.on("did-navigate", update); contents.on("did-navigate-in-page", update); contents.on("page-title-updated", update);
      contents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (!mainFrame) return;
        tab.leave = undefined;
        if (inPlace) return;
        tab.inspection++;
        tab.state.selection = undefined;
        tab.state.inspecting = false;
        tab.state.inspectionError = undefined;
        this.emitBrowserState(projectId);
      });
      contents.debugger.on("message", (_event, method, params, sessionId) => {
        if (method !== "Overlay.inspectNodeRequested" || !tab.state.inspecting) return;
        const inspection = tab.inspection;
        void this.captureInspectedElement(projectId, tab, params.backendNodeId, sessionId).catch((error: unknown) => {
          if (tab.inspection !== inspection) return;
          tab.state.inspecting = false; tab.state.inspectionError = String(error); this.emitBrowserState(projectId);
        });
      });
      contents.debugger.on("detach", () => { tab.inspection++; tab.state.inspecting = false; this.emitBrowserState(projectId); });
      this.receiveDialogs(tab);
      contents.on("will-prevent-unload", (event) => {
        const { leave } = tab;
        tab.leave = undefined;
        if (leave === true) event.preventDefault();
        else if (leave) void this.confirmLeaving(tab, leave);
      });
      const restrict = (event: Electron.Event, url: string): void => { if (!isHttpUrl(url) && url !== "about:blank") event.preventDefault(); };
      contents.on("will-navigate", restrict); contents.on("will-redirect", restrict);
      contents.on("did-fail-load", (_event, code, description, _url, mainFrame) => {
        if (!mainFrame || code === -3) return;
        tab.state = { ...tab.state, error: description, loading: false };
        if (this.shownBrowser?.tabId === id) this.hideEmbeddedBrowser();
        this.emitBrowserState(projectId);
      });
      contents.on("render-process-gone", () => { tab.state = { ...tab.state, error: "网页进程已退出，请重新加载。", loading: false }; this.emitBrowserState(projectId); });
      contents.setWindowOpenHandler(({ url }) => {
        // Agent 点了要开新标签的链接，就在它自己的标签里打开，不抢用户面前的标签，也能后退回来。
        if (isHttpUrl(url) && tab.acting) tab.acting.opened ??= url;
        else if (isHttpUrl(url) && (this.shownBrowser?.tabId === id || this.watched?.tab === tab)) {
          try { this.browserAction(projectId, { type: "new", url, environmentId }); }
          catch (error) { tab.state.error = String(error); this.emitBrowserState(projectId); }
        }
        return { action: "deny" };
      });
      if (action.url) this.navigateEmbedded(projectId, tab, action.url);
    } else {
      const tab = group.tabs.get(action.tabId);
      if (!tab) throw new Error("浏览器标签不存在或不属于此项目。");
      const contents = tab.view.webContents;
      if (["navigate", "reload", "back", "forward"].includes(action.type)) {
        tab.dialog?.answer(false);
        tab.leave ??= () => { this.browserAction(projectId, action); };
      }
      if (action.type === "close") {
        tab.popup?.close();
        group.tabs.delete(action.tabId); this.tabHost()?.contentView.removeChildView(tab.view); contents.close();
        if (group.activeId === action.tabId) group.activeId = group.tabs.keys().next().value;
        if (this.shownBrowser?.tabId === action.tabId) this.shownBrowser = undefined;
        if (this.automationContents === contents) {
          const active = group.activeId ? group.tabs.get(group.activeId) : undefined;
          this.automationContents = active?.view.webContents;
        }
      } else if (action.type === "select") {
        tab.agentSessionId = undefined;
        this.hideEmbeddedBrowser(); group.activeId = action.tabId;
        this.automationContents = contents;
      } else if (action.type === "float") {
        if (tab.popup) tab.popup.close();
        else {
          if (!tab.state.url) throw new Error("请先打开网页。");
          this.hideEmbeddedBrowser();
          if (this.watched?.tab === tab) this.watched.viewer.release();
          this.tabHost()?.contentView.removeChildView(tab.view);
          const popup = new BrowserWindow({ width: 960, height: 680, minWidth: 320, minHeight: 240, title: tab.state.title, alwaysOnTop: true, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
          tab.popup = popup; tab.state.floating = true;
          popup.contentView.addChildView(tab.view);
          const resize = (): void => { const bounds = popup.getContentBounds(); tab.view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height }); };
          popup.on("resize", resize);
          popup.once("close", () => {
            popup.contentView.removeChildView(tab.view); tab.popup = undefined; tab.state.floating = false;
            if (!contents.isDestroyed()) this.parkView(tab.view);
            this.emitBrowserState(projectId);
          });
          resize(); tab.view.setVisible(true); popup.show();
        }
      } else if (action.type === "navigate") { tab.agentSessionId = undefined; this.automationContents = contents; this.navigateEmbedded(projectId, tab, action.url); }
      else if (action.type === "reload") { tab.state.error = undefined; contents.reload(); }
      else if (action.type === "stop") contents.stop();
      else if (action.type === "back" && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
      else if (action.type === "forward" && contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
    }
    this.emitBrowserState(projectId);
    return this.browserSnapshot(projectId);
  }

  async inspectEmbeddedPage(projectId: string, tabId: string, enabled: boolean): Promise<void> {
    const tab = this.embeddedProjects.get(projectId)?.tabs.get(tabId);
    if (!tab || !isHttpUrl(tab.state.url)) throw new Error("浏览器标签不可用。");
    const inspection = ++tab.inspection;
    const current = (): boolean => tab.inspection === inspection && this.embeddedProjects.get(projectId)?.tabs.get(tabId) === tab && !tab.view.webContents.isDestroyed();
    const debug = tab.view.webContents.debugger;
    if (!debug.isAttached()) debug.attach("1.3");
    await debug.sendCommand("DOM.enable");
    if (!current()) return;
    await debug.sendCommand("Overlay.enable");
    if (!current()) return;
    await debug.sendCommand("Overlay.setInspectMode", { mode: enabled ? "searchForNode" : "none", highlightConfig: { showInfo: true, contentColor: { r: 80, g: 160, b: 240, a: 0.25 }, borderColor: { r: 80, g: 160, b: 240, a: 0.8 } } });
    if (!current()) return;
    tab.state.inspecting = enabled; tab.state.inspectionError = undefined; this.emitBrowserState(projectId);
  }

  private async captureInspectedElement(projectId: string, tab: EmbeddedTab, backendNodeId: number, sessionId?: string): Promise<void> {
    const inspection = tab.inspection;
    const contents = tab.view.webContents; const url = contents.getURL();
    const remote = await contents.debugger.sendCommand("DOM.resolveNode", { backendNodeId }, sessionId);
    try {
      const result = await contents.debugger.sendCommand("Runtime.callFunctionOn", { objectId: remote.object.objectId, returnByValue: true, functionDeclaration: `function() {
        const parts = []; for (let node = this; node && node.nodeType === 1; node = node.parentElement) {
          if (node.id) { parts.unshift('#' + CSS.escape(node.id)); break; }
          const siblings = [...(node.parentNode?.children || [])].filter(child => child.tagName === node.tagName);
          parts.unshift(node.tagName.toLowerCase() + (siblings.length > 1 ? ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')' : ''));
        }
        return { tag: this.tagName?.toLowerCase() || '', selector: parts.join(' > ').slice(0, 2000), text: (this.innerText || this.textContent || '').slice(0, 2500) };
      }` }, sessionId);
      if (tab.inspection !== inspection || contents.isDestroyed() || contents.getURL() !== url || !this.embeddedProjects.get(projectId)?.tabs.has(tab.state.id)) return;
      if (result.exceptionDetails || !result.result?.value) throw new Error("无法读取选中元素，请重试。");
      tab.state.selection = result.result.value;
    } finally {
      await contents.debugger.sendCommand("Runtime.releaseObject", { objectId: remote.object.objectId }, sessionId);
      if (tab.inspection === inspection && !contents.isDestroyed()) {
        await contents.debugger.sendCommand("Overlay.setInspectMode", { mode: "none" });
        if (tab.inspection === inspection) { tab.state.inspecting = false; this.emitBrowserState(projectId); }
      }
    }
  }

  async captureEmbeddedPNG(projectId: string, tabId: string): Promise<string> {
    const tab = this.embeddedProjects.get(projectId)?.tabs.get(tabId);
    if (!tab || !isHttpUrl(tab.state.url)) throw new Error("浏览器标签不可用。");
    const contents = tab.view.webContents;
    const url = tab.state.url;
    const navigation = tab.navigation;
    const data = await this.capturePNG(contents);
    if (contents.isDestroyed() || contents.getURL() !== url || tab.navigation !== navigation || this.embeddedProjects.get(projectId)?.tabs.get(tabId) !== tab) {
      throw new Error("页面已导航，请重新截图。");
    }
    if (!data.length || data.length > 10 * 1024 * 1024) throw new Error("截图为空或超过 10 MiB，请缩小浏览器窗口重试。");
    return data.toString("base64");
  }

  async captureEmbeddedPage(projectId: string, tabId: string, selection = false): Promise<string> {
    const tab = this.embeddedProjects.get(projectId)?.tabs.get(tabId);
    if (!tab || !isHttpUrl(tab.state.url)) throw new Error("浏览器标签不可用。");
    const url = tab.state.url;
    if (selection) {
      if (!tab.state.selection) throw new Error("请先选取页面元素。");
      return `${tab.state.title}\n${url}\n\n元素：${tab.state.selection.selector}\n${tab.state.selection.text}`.slice(0, 4000);
    }
    const page = await tab.view.webContents.executeJavaScript("({url:location.href,title:document.title.slice(0,300),text:(document.body?.innerText||'').slice(0,3500)})");
    if (tab.view.webContents.isDestroyed() || tab.view.webContents.getURL() !== url || page.url !== url) throw new Error("页面已导航，请重新附加。");
    return `${String(page.title)}\n${url}\n\n${String(page.text)}`.slice(0, 4000);
  }

  /** 标签没有移到浮窗时所在的窗口。 */
  private tabHost(): BrowserWindow | undefined {
    return this.desktopWindow?.isDestroyed() ? undefined : this.desktopWindow;
  }

  private parkView(view: WebContentsView): void {
    view.setVisible(false);
    this.tabHost()?.contentView.addChildView(view);
  }

  showEmbeddedBrowser(projectId: string, tabId: string, bounds?: DesktopBrowserBounds): void {
    if (!bounds) {
      if (this.shownBrowser?.projectId === projectId && this.shownBrowser.tabId === tabId) this.hideEmbeddedBrowser();
      return;
    }
    const host = this.desktopWindow;
    const group = this.embeddedProjects.get(projectId);
    const tab = group?.tabs.get(tabId);
    if (!host || host.isDestroyed() || !tab || tab.popup || group?.activeId !== tabId || !tab.state.url || tab.state.error) return;
    if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) throw new Error("浏览器区域尺寸无效。");
    const available = host.getContentBounds();
    const scale = host.webContents.getZoomFactor();
    const x = Math.max(0, Math.min(available.width, Math.round(bounds.x * scale)));
    const y = Math.max(0, Math.min(available.height, Math.round(bounds.y * scale)));
    const width = Math.max(0, Math.min(available.width - x, Math.round(bounds.width * scale)));
    const height = Math.max(0, Math.min(available.height - y, Math.round(bounds.height * scale)));
    if (width === 0 || height === 0) {
      if (this.shownBrowser?.projectId === projectId && this.shownBrowser.tabId === tabId) this.hideEmbeddedBrowser();
      return;
    }
    if (this.shownBrowser?.tabId !== tabId) this.hideEmbeddedBrowser();
    tab.view.setBounds({ x, y, width, height }); tab.view.setVisible(true);
    this.shownBrowser = { projectId, tabId };
  }

  /**
   * MyGo 面板自己绘制网页画面，让标签所在的看不见的窗口跟着面板移动。用户正看着它，网页可以打开新标签，也可以经 confirm 询问用户，弹窗由 dialogOpened 通知。
   * 移到浮窗前调用 release 停止绘制。
   */
  watchEmbeddedTab(projectId: string, tabId: string, viewer: TabViewer): Readonly<Pick<EmbeddedTab, "view" | "dialog">> {
    const tab = this.embeddedProjects.get(projectId)?.tabs.get(tabId);
    if (!tab || tab.popup || !tab.state.url || tab.view.webContents.isDestroyed()) throw new Error("浏览器标签不可用。");
    this.watched = { tab, viewer };
    void this.syncRunning(tab.view.webContents).catch(() => undefined);
    return tab;
  }

  leaveEmbeddedTab(tabId: string): void {
    const tab = this.watched?.tab;
    if (tab?.state.id !== tabId) return;
    this.watched = undefined;
    this.settleDialog(tab);
    void this.syncRunning(tab.view.webContents).catch(() => undefined);
  }

  /**
   * 没有显示在窗口里的网页处于隐藏状态：点击会被丢掉，移动和滚动一直等不到画面。
   * 用户在面板里查看或 Agent 正在操作时让它照常运行，其余时间恢复隐藏，后台网页不会一直占用处理器。
   */
  private async syncRunning(contents: WebContents, signal?: AbortSignal): Promise<void> {
    if (contents.isDestroyed()) return;
    const enabled = this.operated.has(contents) || this.watched?.tab.view.webContents === contents;
    if (enabled || contents.debugger.isAttached()) await this.sendDebuggerCommand("Emulation.setFocusEmulationEnabled", { enabled }, signal, contents);
  }

  private markOperated(contents: WebContents): void {
    clearTimeout(this.operated.get(contents));
    this.operated.set(contents, setTimeout(() => {
      this.operated.delete(contents);
      void this.syncRunning(contents).catch(() => undefined);
    }, operatedIdleMs).unref());
  }

  /** Agent 操作网页前调用。停在弹窗上的网页画不出新画面，直接返回；网页正在跳转等原因造成的失败由后面的操作报告。 */
  private async prepareOperation(contents: WebContents, signal?: AbortSignal): Promise<void> {
    this.markOperated(contents);
    if (this.tabOf(contents)?.dialog) return;
    try {
      await this.syncRunning(contents, signal);
      await this.evaluate(paintedExpression, signal, contents);
    } catch { signal?.throwIfAborted(); }
  }

  private receiveDialogs(tab: EmbeddedTab): void {
    const contents = tab.view.webContents;
    const events = contents as unknown as NodeJS.EventEmitter;
    const system = events.listeners("-run-dialog");
    events.removeAllListeners("-run-dialog");
    events.on("-run-dialog", (info: { dialogType: string; messageText: string }, callback: (accept: boolean, text: string) => void) => {
      // 自动回答经调试协议发出，比这里更早，弹窗已经关上了，不再显示。
      const automatic = this.dialogWatchers.get(contents.id)?.autoReply;
      if (automatic) { callback(automatic.behavior === "accept", automatic.text ?? ""); return; }
      const dialog: PageDialog = { type: info.dialogType, message: info.messageText.slice(0, 4_000), answer: (accept, text = "") => {
        if (tab.dialog !== dialog) return;
        tab.dialog = undefined;
        if (!contents.isDestroyed()) callback(accept, text);
      } };
      tab.dialog = dialog;
      if (this.watched?.tab === tab) this.watched.viewer.dialogOpened();
      else if (!this.detachedState || tab.popup) for (const listener of system) listener(info, dialog.answer);
      else this.settleDialog(tab);
    });
    events.on("-cancel-dialogs", () => { tab.dialog?.answer(false); });
    // Agent 经调试协议回答时不会再经过 answer。
    contents.debugger.on("message", (_event, method) => { if (method === "Page.javascriptDialogClosed") tab.dialog = undefined; });
  }

  /** 网页要求离开前确认，Electron 默认直接取消离开。询问用户，同意后再离开一次。 */
  private async confirmLeaving(tab: EmbeddedTab, leave: () => void): Promise<void> {
    const viewer = this.viewer(tab.view.webContents);
    if (!viewer) return;
    const { askViewer } = await import("./webPermissions.js");
    if (!await askViewer(viewer, "离开此网页？你所做的更改可能不会保存。", "取消", "离开").catch(() => false) || tab.view.webContents.isDestroyed()) return;
    tab.leave = true;
    leave();
  }

  /** Agent 离开自己的网页，不等弹窗，也不询问是否离开。 */
  private leavePage(tab: EmbeddedTab | undefined): void {
    if (!tab) return;
    tab.dialog?.answer(false);
    tab.leave = true;
  }

  /** 没有挂在窗口上的系统弹窗会挡住整个进程，不能显示。没有人在看、Agent 也没在等时按取消回答，网页才能继续运行。 */
  private settleDialog(tab: EmbeddedTab): void {
    const { dialog } = tab;
    if (!dialog || !this.detachedState || tab.popup || this.watched?.tab === tab || this.dialogWatchers.has(tab.view.webContents.id)) return;
    tab.dismissedDialog = dialog;
    dialog.answer(false);
  }

  /** 用户正在看这个项目的网页。 */
  private showing(projectId: string): boolean {
    const tabId = this.shownBrowser?.tabId ?? this.watched?.tab.state.id;
    return tabId !== undefined && this.embeddedProjects.get(projectId)?.tabs.has(tabId) === true;
  }

  private tabOf(contents: WebContents): EmbeddedTab | undefined {
    return [...this.embeddedProjects.values()].flatMap((group) => [...group.tabs.values()]).find((tab) => tab.view.webContents === contents);
  }

  /** 网页下载文件时怎么办：有窗口的弹保存面板，用户在看或自己打开的标签直接保存，Agent 在后台打开的网页不能往用户的磁盘写文件。 */
  downloadPolicy(contents: WebContents): "ask" | "save" | "deny" {
    const viewer = this.viewer(contents);
    if (viewer && typeof viewer !== "function") return "ask";
    const tab = this.tabOf(contents);
    return viewer || tab && !tab.agentSessionId ? "save" : "deny";
  }

  /** 正在看这个网页的一方，网页申请权限时由它询问用户。 */
  viewer(contents: WebContents): PageViewer {
    const tab = this.tabOf(contents);
    if (tab && this.watched?.tab === tab) return this.watched.viewer.confirm;
    const window = !tab ? BrowserWindow.fromWebContents(contents) : tab.popup ?? (this.shownBrowser?.tabId === tab.state.id ? this.desktopWindow : undefined);
    return window && !window.isDestroyed() && window.isVisible() ? window : undefined;
  }

  private hideEmbeddedBrowser(): void {
    const shown = this.shownBrowser;
    const tab = shown && this.embeddedProjects.get(shown.projectId)?.tabs.get(shown.tabId);
    if (tab && !tab.popup && !tab.view.webContents.isDestroyed()) tab.view.setVisible(false);
    this.shownBrowser = undefined;
  }

  private navigateEmbedded(projectId: string, tab: EmbeddedTab, url: string): void {
    const navigation = ++tab.navigation;
    tab.state = { ...tab.state, url, error: undefined, loading: true };
    this.automationContents = tab.view.webContents;
    if (tab.state.environmentId === "default") this.browserSessionManaged = true;
    void tab.view.webContents.loadURL(url).catch((error: unknown) => {
      if (navigation !== tab.navigation || tab.view.webContents.isDestroyed() || String(error).includes("ERR_ABORTED")) return;
      tab.state = { ...tab.state, error: String(error), loading: false }; this.emitBrowserState(projectId);
    });
  }

  private emitBrowserState(projectId: string): void {
    const group = this.embeddedProjects.get(projectId);
    if (group) group.revision++;
    this.detachedState?.(this.browserSnapshot(projectId));
    if (this.desktopWindow && !this.desktopWindow.isDestroyed()) this.desktopWindow.webContents.send(desktopIpc.browserState, this.browserSnapshot(projectId));
  }

  async startAutomationServer(endpoint: string): Promise<BrowserAutomationEndpoint> {
    if (this.automationCredentials) return this.automationCredentials;
    endpoint = localIpcEndpoint(endpoint);
    await removeLocalIpcEndpoint(endpoint);
    const credentials = { endpoint, token: randomBytes(32).toString("hex") };
    let ready = false;
    const server = net.createServer((socket) => {
      if (!ready) { socket.destroy(); return; }
      this.handleAutomationConnection(socket, credentials.token);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = (): void => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(endpoint);
      });
      await secureLocalIpcEndpoint(endpoint);
      ready = true;
      this.automationServer = server;
      this.automationCredentials = credentials;
      return credentials;
    } catch (error) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await removeLocalIpcEndpoint(endpoint);
      throw error;
    }
  }

  async open(url?: string, requiredEnvironment?: "default"): Promise<void> {
    await this.openPage(url, requiredEnvironment);
  }

  private async openPage(url?: string, requiredEnvironment?: "default", waitForDom = false, signal?: AbortSignal): Promise<WebContents> {
    const target = url ?? homeUrl;
    if (!isHttpUrl(target)) throw new Error("Browser navigation only supports HTTP and HTTPS URLs.");
    const shown = this.shownBrowser;
    const embedded = shown && this.embeddedProjects.get(shown.projectId)?.tabs.get(shown.tabId);
    if (embedded && !embedded.view.webContents.isDestroyed() && (!requiredEnvironment || embedded.state.environmentId === requiredEnvironment)) {
      this.automationContents = embedded.view.webContents;
      if (waitForDom) await loadUntilDomReady(embedded.view.webContents, target, signal, () => this.evaluate("document.readyState", signal, embedded.view.webContents));
      else await embedded.view.webContents.loadURL(target);
      this.browserSessionManaged = true;
      return embedded.view.webContents;
    }
    this.attachCookieListener();
    if (this.window && !this.window.isDestroyed()) {
      const window = this.window;
      window.show();
      window.focus();
      this.automationContents = window.webContents;
      if (waitForDom) await loadUntilDomReady(window.webContents, target, signal, () => this.evaluate("document.readyState", signal, window.webContents));
      else await window.loadURL(target);
      this.browserSessionManaged = true;
      return window.webContents;
    }
    const window = new BrowserWindow({
      width: 1180,
      height: 820,
      minWidth: 480,
      minHeight: 400,
      title: "Biny 浏览器",
      show: false,
      webPreferences: {
        partition: browserPartition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    this.window = window;
    this.automationContents = window.webContents;
    window.webContents.setWindowOpenHandler(({ url: requested }) => {
      if (!isHttpUrl(requested)) return { action: "deny" };
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 620,
          height: 760,
          webPreferences: { partition: browserPartition, contextIsolation: true, nodeIntegration: false, sandbox: true }
        }
      };
    });
    window.on("closed", () => {
      this.window = undefined;
      if (this.browserSessionManaged) void this.syncToJar().catch(() => undefined);
    });
    window.once("ready-to-show", () => window.show());
    if (waitForDom) await loadUntilDomReady(window.webContents, target, signal, () => this.evaluate("document.readyState", signal, window.webContents));
    else await window.loadURL(target);
    this.browserSessionManaged = true;
    return window.webContents;
  }

  async exportXiaohongshuCookies(): Promise<DesktopCookieJarStatus> {
    this.assertCookieMutationAllowed();
    const cookies = (await session.fromPartition(xiaohongshuPartition).cookies.get({})).filter((cookie) => isXiaohongshuDomain(cookie.domain));
    if (!cookies.length) throw new Error("没有可导出的小红书 Cookie，请先登录。");
    clipboard.writeText(serializeCookieJar(cookies.map(toStoredCookie)));
    return await this.xiaohongshuCookieStatus();
  }

  async importXiaohongshuCookies(): Promise<DesktopCookieJarStatus> {
    this.assertCookieMutationAllowed();
    const text = await Promise.resolve(clipboard.readText());
    if (Buffer.byteLength(text) > 1024 * 1024) throw new Error("Cookie 内容超过 1 MB。");
    const cookies = parseCookieJar(text);
    if (!cookies.length || cookies.some((cookie) => !isXiaohongshuDomain(cookie.domain))) throw new Error("请提供仅包含小红书域名的 Cookie-Editor JSON。");
    const store = session.fromPartition(xiaohongshuPartition).cookies;
    let imported = 0;
    try { for (const cookie of cookies) { await store.set(toCookiesSetDetails(cookie)); imported++; } }
    catch { throw new Error(`已导入 ${imported} 个小红书 Cookie，后续写入失败，请检查登录状态。`); }
    return await this.xiaohongshuCookieStatus();
  }

  async clearXiaohongshuCookies(): Promise<DesktopCookieJarStatus> {
    this.assertCookieMutationAllowed();
    const store = session.fromPartition(xiaohongshuPartition).cookies;
    for (const cookie of await store.get({})) {
      if (isXiaohongshuDomain(cookie.domain)) await store.remove(toCookiesSetDetails(toStoredCookie(cookie)).url, cookie.name);
    }
    return await this.xiaohongshuCookieStatus();
  }

  async xiaohongshuCookieStatus(): Promise<DesktopCookieJarStatus> {
    const cookies = (await session.fromPartition(xiaohongshuPartition).cookies.get({})).filter((cookie) => isXiaohongshuDomain(cookie.domain));
    return summarizeCookieJar(cookies.map(toStoredCookie));
  }

  async openSettings(url: string, purpose: "google" | "xiaohongshu" | "webfetch"): Promise<void> {
    if (!isHttpUrl(url)) throw new Error("浏览器仅支持 HTTP 和 HTTPS 地址。");
    const partition = purpose === "xiaohongshu" ? xiaohongshuPartition : browserPartition;
    const bounds = (BrowserWindow.getFocusedWindow() ?? this.desktopWindow)?.getBounds();
    const title = purpose === "xiaohongshu" ? "小红书" : purpose === "google" ? "Google 搜索设置" : "WebFetch 浏览器";
    const window = new BrowserWindow({
      width: bounds?.width ?? 1280,
      height: bounds?.height ?? 800,
      x: bounds?.x,
      y: bounds?.y,
      show: true,
      title,
      webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    window.webContents.setWindowOpenHandler(({ url: target }) => isHttpUrl(target) ? { action: "allow", overrideBrowserWindowOptions: { webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true } } } : { action: "deny" });
    try { await window.loadURL(url); } catch (error) { window.destroy(); throw error; }
  }

  async listProfiles(): Promise<Array<{ id: string; appName: string; profileName: string; userName?: string }>> {
    if (process.platform !== "darwin") return [];
    return (await listBrowserProfiles()).map(({ id, appName, profileName, userName }) => ({ id, appName, profileName, userName }));
  }

  async importProfile(profileId: string): Promise<{ imported: number; failed: number; appName: string }> {
    if (process.platform !== "darwin") throw new Error("浏览器配置导入目前仅支持 macOS。");
    const profile = (await listBrowserProfiles()).find((item) => item.id === profileId);
    if (!profile) throw new Error("浏览器配置已不存在，请刷新列表。");
    let secret: string | undefined;
    for (const args of [
      ["find-generic-password", "-w", "-s", profile.keychainService, "-a", profile.keychainAccount],
      ["find-generic-password", "-w", "-s", profile.keychainService]
    ]) {
      try { secret = (await execFileAsync("security", args, { timeout: 15_000, maxBuffer: 4_096, windowsHide: true })).stdout.trim(); }
      catch {}
      if (secret) break;
    }
    if (!secret) throw new Error(`无法读取 ${profile.appName} 的钥匙串凭据，请在 macOS 提示中授权后重试。`);
    const { cookies, failed: failedToDecrypt } = await readBrowserProfileCookies(profile, secret);
    if (!cookies.length) throw new Error("该配置没有可导入的 Cookie，或 Cookie 无法解密。");
    this.assertCookieMutationAllowed();
    const browserSession = session.fromPartition(browserPartition);
    let imported = 0;
    let failed = failedToDecrypt;
    for (const cookie of cookies) {
      try { await browserSession.cookies.set(toCookiesSetDetails(cookie)); imported++; }
      catch { failed++; }
    }
    if (!imported) throw new Error("Cookie 导入失败，未改变浏览器登录态。");
    this.browserSessionManaged = true;
    try { await this.syncToJar(); }
    catch { throw new Error(`已有 ${imported} 个 Cookie 写入浏览器，但同步到共享存储失败；请检查 Cookie 状态后决定是否重试。`); }
    return { imported, failed, appName: profile.appName };
  }

  async status(): Promise<DesktopCookieJarStatus> {
    const cookies = await this.readSessionCookies();
    const jar = await this.getJarPath();
    const updatedAt = jar && await fs.stat(jar).then(({ mtime }) => mtime.toISOString(), () => undefined);
    const summary = summarizeCookieJar(cookies, updatedAt);
    return { total: summary.total, domains: summary.domains.slice(0, 8), updatedAt: summary.updatedAt };
  }

  async dispose(): Promise<void> {
    for (const watcher of this.dialogWatchers.values()) watcher.close();
    await this.relayStarting?.catch(() => undefined);
    await this.relay?.close();
    this.relay = undefined;
    await this.stopAutomationServer();
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = undefined;
    if (this.browserSessionManaged) await this.syncToJar().catch(() => undefined);
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = undefined;
    for (const window of this.environmentWindows.values()) if (!window.isDestroyed()) window.destroy();
    this.environmentWindows.clear(); this.automationContents = undefined;
    this.hideEmbeddedBrowser();
    for (const group of this.embeddedProjects.values()) for (const tab of group.tabs.values()) {
      tab.popup?.close();
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    }
    this.embeddedProjects.clear();
  }

  private async stopAutomationServer(): Promise<void> {
    const server = this.automationServer;
    this.automationServer = undefined;
    this.automationCredentials = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private handleAutomationConnection(socket: net.Socket, token: string): void {
    socket.on("error", () => socket.destroy());
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer, "utf8") > 12 * 1024 * 1024) {
        socket.destroy(new Error("Browser automation request is too large."));
        return;
      }
      while (true) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        void this.handleAutomationRequest(line, token, socket);
      }
    });
  }

  private async handleAutomationRequest(line: string, token: string, socket: net.Socket): Promise<void> {
    let id = "unknown";
    try {
      const request = asRecord(JSON.parse(line));
      id = readString(request.id, "id");
      if (request.token !== token) throw new Error("Browser automation authentication failed.");
      const method = readString(request.method, "method");
      const args = asRecord(request.args);
      const controller = new AbortController();
      const abort = (): void => controller.abort();
      socket.once("close", abort);
      let result: unknown;
      const previewTarget: { contents?: WebContents } = {};
      try {
        result = method === "desktop_command" && this.desktopCommand ? await this.desktopCommand(args)
          : method === "dialog" ? await this.controlDialog(args, controller.signal)
            : method === "dialog_auto" ? await this.controlDialogAutoReply(args, controller.signal)
          : method.startsWith("computer_") && this.computerUse ? await this.computerUse(method, args, controller.signal) : await this.enqueueAutomation(this.automationOwner(args), () => {
          controller.signal.throwIfAborted();
          if (method === "web_read") return this.readWebPage(args, controller.signal);
          const { observe, ...actionArgs } = args;
          const execute = () => this.executeAutomation(method, actionArgs, controller.signal, contents => { previewTarget.contents = contents; });
          return observe === true ? this.observeAction(actionArgs, controller.signal, execute) : execute();
        });
        if (["navigate", "click", "fill", "press", "upload"].includes(method) && this.previewActivity && previewTarget.contents) {
          try {
            const contents = previewTarget.contents;
            if (contents.isDestroyed()) throw new Error("browser_preview_closed");
            const sessionId = typeof args.sessionId === "string" ? args.sessionId : undefined;
            let projectId = typeof args.projectId === "string" ? args.projectId : undefined;
            if (projectId === undefined && sessionId === undefined) {
              for (const [id, group] of this.embeddedProjects) {
                if ([...group.tabs.values()].some(tab => tab.view.webContents === contents)) { projectId = id; break; }
              }
            }
            this.previewActivity({ id: `browser:${contents.id}`, label: contents.getTitle() || "浏览器", projectId, sessionId,
              capture: async () => { if (contents.isDestroyed()) throw new Error("browser_preview_closed"); const image = await fitJpeg((await this.capturePage(contents)).toPNG(), { width: 1024 }, 50); if (image.byteLength > 1048576) throw new Error("browser_preview_budget_exceeded"); return { mimeType: "image/jpeg", dataBase64: image.toString("base64") }; }
            });
          } catch (error) { console.error("Browser preview notification failed after completed action", error instanceof Error ? error.name : "Error"); }
        }
      } finally { socket.off("close", abort); }
      if (!socket.destroyed) socket.write(`${JSON.stringify({ id, ok: true, result })}\n`);
    } catch (error) {
      if (!socket.destroyed) socket.write(`${JSON.stringify({ id, ok: false, error: error instanceof Error ? error.message : String(error), outcomeUnknown: error instanceof ToolOutcomeUnknownError, inputNotDispatched: error instanceof BrowserInputNotDispatchedError || undefined })}\n`);
    }
  }

  private enqueueAutomation<TResult>(owner: string | undefined, operation: () => Promise<TResult>): Promise<TResult> {
    const before = owner === undefined ? Promise.all([this.automationBarrier, ...this.automationTails.values()]) : this.automationTails.get(owner) ?? this.automationBarrier;
    const run = before.then(operation);
    const tail = run.then(() => undefined, () => undefined);
    if (owner === undefined) {
      this.automationBarrier = tail;
      this.automationTails.clear();
    } else {
      this.automationTails.set(owner, tail);
      void tail.then(() => { if (this.automationTails.get(owner) === tail) this.automationTails.delete(owner); });
    }
    return run;
  }

  /** 会话有自己的标签时按会话排队，一个慢网页不会挡住别的会话。 */
  private automationOwner(args: Record<string, unknown>): string | undefined {
    const embedded = this.detachedState || (this.desktopWindow && !this.desktopWindow.isDestroyed());
    return embedded && typeof args.projectId === "string" && typeof args.sessionId === "string" ? `${args.projectId}:${args.sessionId}` : undefined;
  }

  /** 做完操作后等网页停下，把有没有效果和操作后的页面一起交给 Agent。操作已经生效，后面读取失败不算操作失败。 */
  private async observeAction(args: Record<string, unknown>, signal: AbortSignal, action: () => Promise<unknown>): Promise<unknown> {
    const contents = await this.ensureAutomationContents(args);
    const mark = () => readPageMark(expression => this.evaluate(expression, signal, contents));
    const tab = this.tabOf(contents);
    const before = tab?.dialog ? undefined : await mark();
    const acting: { opened?: string } = {};
    if (tab) tab.acting = acting;
    try {
      const result = asRecord(await action());
      if (tab?.dialog || contents.isDestroyed()) return result;
      try {
        const page = { stopped: () => contents.isDestroyed() || tab?.dialog !== undefined, loading: () => contents.isLoading(), mark };
        let after = await settlePage(page, signal);
        if (acting.opened) {
          this.leavePage(tab);
          await loadUntilDomReady(contents, acting.opened, signal, () => this.evaluate("document.readyState", signal, contents));
          after = await settlePage(page, signal);
        }
        if (page.stopped()) return { ...result, ...(contents.isDestroyed() ? {} : await this.pageState(contents)) };
        const { url, title, ...observed } = await this.readDom(8_000, signal, contents, { compact: true });
        return {
          ...result, url, title,
          ...(acting.opened ? { openedInSameTab: acting.opened } : pageUnchanged(before, after) ? { effect: "none" } : {}),
          ...(after?.field === undefined ? {} : { focusedValue: after.field }),
          ...observed
        };
      } catch (error) {
        return { ...result, observationError: error instanceof Error ? error.message : String(error) };
      }
    } finally { if (tab?.acting === acting) tab.acting = undefined; }
  }

  private async readWebPage(args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const target = new URL(readString(args.url, "url"));
    const allowPrivateNetwork = args.allowPrivateNetwork === true;
    const timeoutMs = readNumber(args.timeoutMs, 15_000, 60_000);
    const maxBytes = Math.min(readNumber(args.maxBytes, 524_288, 20 * 1024 * 1024), 524_288);
    const controller = new AbortController();
    const abort = (): void => controller.abort(new Error("网页读取已取消。"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    const timer = setTimeout(() => controller.abort(new Error("网页读取超时，请重试。")), timeoutMs);
    let window: BrowserWindow | undefined;
    let contents: WebContents | undefined;
    let isolated: IsolatedPartition | undefined;
    let projectId: string | undefined;
    let tabId: string | undefined;
    let completed = false;
    const interrupted = new Promise<never>((_resolve, reject) => {
      if (controller.signal.aborted) reject(controller.signal.reason);
      else controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    });
    try {
      await Promise.race([assertFetchableUrl(target, { allowPrivateNetwork, resolveHostname: this.resolveWebHostname }), interrupted]);
      controller.signal.throwIfAborted();
      const requestedEnvironment = typeof args.environment === "string" ? this.browserEnvironments.get(args.environment) : undefined;
      if (typeof args.environment === "string" && !requestedEnvironment) throw new Error("指定的浏览器环境不存在。");
      const environmentId = requestedEnvironment?.id ?? "default";
      const xiaohongshu = args.engine === "xiaohongshu" && !requestedEnvironment;
      const partition = xiaohongshu ? xiaohongshuPartition : browserPartitionForEnvironment(environmentId);
      if (!xiaohongshu) {
        await Promise.race([this.prepareBrowserEnvironment(environmentId), interrupted]);
        this.requireBrowserEnvironment(environmentId);
      }
      controller.signal.throwIfAborted();
      // 网页要去的地址被拒绝时，用拒绝的原因结束读取，而不是笼统的加载失败。
      const heading = { host: target.host };
      if (this.isolatePartition) {
        // 用户允许访问内网时没有要挡的地址，直接用原来的分区。
        if (!allowPrivateNetwork) isolated = await Promise.race([this.isolatePartition(partition, async (url) => {
          try { await assertFetchableUrl(url, { allowPrivateNetwork, resolveHostname: this.resolveWebHostname }); }
          catch (error) {
            if (url.host === heading.host || url.hostname === heading.host) controller.abort(error instanceof Error ? error : new Error("网页地址不可访问。"));
            throw error;
          }
        }), interrupted]);
      } else this.guardWebPartition(partition);
      const visible = args.visible === true && typeof args.projectId === "string" && this.showing(args.projectId);
      if (visible) {
        projectId = args.projectId as string;
        const state = this.browserAction(projectId, { type: "new", environmentId }, partition, false, isolated?.partition);
        tabId = state.activeId!;
        const tab = this.embeddedProjects.get(projectId)!.tabs.get(tabId)!;
        tab.state.url = target.href;
        contents = tab.view.webContents;
        this.emitBrowserState(projectId);
      } else {
        window = new BrowserWindow({ show: false, webPreferences: { partition: isolated?.partition ?? partition, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, disableDialogs: true } });
        contents = window.webContents;
      }
      const page = contents;
      let status = 200;
      let redirects = 0;
      const maxRedirects = args.maxRedirects === 0 ? 0 : readNumber(args.maxRedirects, 5, 20);
      page.on("did-navigate", (_event, _url, code: number) => { if (typeof code === "number") status = code; });
      page.on("did-start-navigation", (_event, url, _inPlace, mainFrame) => { if (mainFrame && URL.canParse(url)) heading.host = new URL(url).host; });
      page.on("will-redirect", (_event, url) => { if (URL.canParse(url)) heading.host = new URL(url).host; });
      page.on("will-redirect", (event) => { if (++redirects > maxRedirects) { event.preventDefault(); controller.abort(new Error("网页跳转次数超过限制。")); } });
      page.once("destroyed", () => { this.guardedPages.delete(page.id); controller.abort(new Error("网页已关闭。")); });
      page.setWindowOpenHandler(() => ({ action: "deny" }));
      this.guardedPages.set(page.id, { allowPrivateNetwork, reject: (error) => controller.abort(error) });
      const work = async (): Promise<unknown> => {
        if (args.engine === "browser") {
          await loadUntilDomReady(page, target.href, controller.signal, () => this.evaluate("document.readyState", controller.signal, page));
          const maxCharacters = readNumber(args.maxCharacters, 16_000, 40_000);
          let previousText: string | undefined;
          for (;;) {
            controller.signal.throwIfAborted();
            const snapshot = await this.evaluate(`(() => {
              const root = document.querySelector('main, [role="main"]') || document.body;
              const text = (root?.innerText || '').trim();
              const ready = !!text && !/^(loading|please wait|加载中|正在加载|请稍候)[.\\s…!。]*$/i.test(text);
              const dates = [...document.querySelectorAll('time[datetime], relative-time[datetime]')].slice(0, 20).map(node => ({ datetime: node.getAttribute('datetime').slice(0, 120), context: (node.parentElement?.innerText || '').trim().slice(0, 200) }));
              return { ready, text: text.slice(0, ${maxCharacters}), dates, truncated: text.length > ${maxCharacters}, url: location.href, title: document.title.slice(0, 4096) };
            })()`, controller.signal, page) as { ready: boolean; text: string; dates: Array<{ datetime: string; context: string }>; truncated: boolean; url: string; title: string };
            if (snapshot.ready && snapshot.text === previousText) {
              await assertFetchableUrl(new URL(snapshot.url), { allowPrivateNetwork, resolveHostname: this.resolveWebHostname });
              if (status >= 400) throw new Error(`网页返回 HTTP ${status}。`);
              return { url: snapshot.url, title: snapshot.title, text: snapshot.text, dates: snapshot.dates, truncated: snapshot.truncated };
            }
            previousText = snapshot.ready ? snapshot.text : undefined;
            await delay(200, undefined, { signal: controller.signal });
          }
        }
        await page.loadURL(target.href);
        type WebReadPollResult = { ready: false } | { ready: true; html: string; body: string; finalUrl: string; title: string; contentType: string; truncatedAtByteLimit: boolean; googleChallenge?: boolean };
        let result: WebReadPollResult;
        do {
          controller.signal.throwIfAborted();
          result = await page.executeJavaScript(`(() => {
            const engine = ${JSON.stringify(args.engine ?? null)};
            const emptyOrChallenge = /没有找到|暂无搜索结果|did not match any documents|unusual traffic|登录后查看/i.test(document.body?.innerText || "");
            const ready = emptyOrChallenge || (engine === "google" ? !!document.querySelector('a h3, #captcha-form, form[action*="consent"]') : engine === "xiaohongshu" ? !!document.querySelector('section.note-item, .login-container, .login-modal') : true);
            if (!ready) return { ready: false };
            const googleChallenge = engine === "google" && ready ? !!document.querySelector('#captcha-form, form[action*="consent"]') : undefined;
            const encoder = new TextEncoder();
            const content = document.documentElement.cloneNode(true);
            content.querySelectorAll('script, style, noscript, template, svg, img, link, meta').forEach(node => node.remove());
            const htmlBytes = encoder.encode(content.outerHTML);
            const textBytes = encoder.encode(document.body?.innerText || '');
            const decoder = new TextDecoder();
            return { html: decoder.decode(htmlBytes.subarray(0, ${maxBytes})), body: decoder.decode(textBytes.subarray(0, ${maxBytes})), finalUrl: location.href, title: document.title, contentType: document.contentType, ready: true, truncatedAtByteLimit: ((document.contentType === 'text/html' || document.contentType === 'application/xhtml+xml') ? htmlBytes : textBytes).length > ${maxBytes}, ...(googleChallenge === undefined ? {} : { googleChallenge }) };
          })()`) as WebReadPollResult;
          if (!result.ready) await delay(200, undefined, { signal: controller.signal });
        } while (!result.ready);
        await assertFetchableUrl(new URL(result.finalUrl), { allowPrivateNetwork, resolveHostname: this.resolveWebHostname });
        if (status >= 400) throw new Error(`网页返回 HTTP ${status}。`);
        const body = result.contentType === "text/html" || result.contentType === "application/xhtml+xml" ? result.html : result.body;
        return { ...result, body, status, truncatedAtByteLimit: result.truncatedAtByteLimit === true };
      };
      const result = await Promise.race([work(), interrupted]);
      completed = true;
      return result;
    } finally {
      clearTimeout(timer); signal.removeEventListener("abort", abort);
      if (contents) {
        if (window || !completed) this.guardedPages.delete(contents.id);
        if (!contents.isDestroyed()) contents.stop();
      }
      await isolated?.collect().catch(() => undefined);
      if (window && !window.isDestroyed()) window.destroy();
      if (!completed && projectId && tabId && this.embeddedProjects.get(projectId)?.tabs.has(tabId)) this.browserAction(projectId, { type: "close", tabId });
      // 留给用户看的标签还在用这个分区。
      if (window || !completed) await isolated?.dispose().catch(() => undefined);
    }
  }

  private guardWebPartition(partition: string): void {
    if (this.guardedPartitions.has(partition)) return;
    this.guardedPartitions.add(partition);
    session.fromPartition(partition).webRequest.onBeforeRequest((details, callback) => {
      const policy = details.webContentsId === undefined ? undefined : this.guardedPages.get(details.webContentsId);
      if (!policy || !/^https?:/i.test(details.url)) { callback({ cancel: Boolean(policy && !/^(https?:|data:|blob:)/i.test(details.url)) }); return; }
      void assertFetchableUrl(new URL(details.url), { allowPrivateNetwork: policy.allowPrivateNetwork, resolveHostname: this.resolveWebHostname }).then(
        () => callback({ cancel: false }),
        (error: unknown) => { callback({ cancel: true }); if (details.resourceType === "mainFrame") policy.reject(error instanceof Error ? error : new Error("网页地址不可访问。")); }
      );
    });
  }

  private async executeAutomation(method: string, args: Record<string, unknown>, signal?: AbortSignal, onAction?: BrowserActionTarget): Promise<unknown> {
    if (method === "read_pages") {
      const parsed = browserReadSchema.parse({ urls: args.urls, environment: args.environment, maxCharacters: args.maxCharacters });
      const group = typeof args.projectId === "string" ? this.embeddedProjects.get(args.projectId) : undefined;
      const owned = typeof args.sessionId === "string" ? [...(group?.tabs.values() ?? [])].find(tab => tab.agentSessionId === args.sessionId) : undefined;
      const environment = parsed.environment ?? owned?.state.environmentId ?? group?.tabs.get(group.activeId ?? "")?.state.environmentId ?? "default";
      const readSignal = signal ?? new AbortController().signal;
      const pages = await Promise.all(parsed.urls.map(async url => {
        try {
          return await this.readWebPage({ url, environment, maxCharacters: parsed.maxCharacters, engine: "browser" }, readSignal) as { url: string; title: string; text: string; dates: Array<{ datetime: string; context: string }>; truncated: boolean };
        } catch (error) {
          return { url, error: error instanceof Error ? error.message : String(error) };
        }
      }));
      readSignal.throwIfAborted();
      if (pages.every(page => "error" in page)) throw new Error(pages.map(page => `${page.url}: ${page.error}`).join("\n"));
      return { pages };
    }
    if (method === "list_environments") return this.browserEnvironments.list().map(({ id, name, color }) => ({ id, name, color }));
    if (method === "list_profiles") return (await this.listProfiles()).map(({ id, appName, profileName }) => ({ id, appName, profileName }));
    if (method === "profile_history") {
      const parsed = browserProfileHistorySchema.parse({ profileId: args.profileId, query: args.query, limit: args.limit });
      if (process.platform !== "darwin") throw new Error("本机浏览器历史查询目前仅支持 macOS。");
      const profile = (await listBrowserProfiles()).find(candidate => candidate.id === parsed.profileId);
      if (!profile) throw new Error("浏览器配置已不存在，请重新列出配置后再试。");
      return await readBrowserProfileHistory(profile, parsed.query, parsed.limit);
    }
    if (method === "status") {
      const contents = this.automationContents;
      return { running: true, page: contents && !contents.isDestroyed() ? { url: contents.getURL(), title: contents.getTitle() } : null };
    }
    if (method === "clipboard") {
      if (args.action === "read") {
        const { includeImage } = browserClipboardReadSchema.parse({ includeImage: args.includeImage });
        // Biny 的界面进程异步返回剪贴板内容，Electron 直接返回，两种都要能用。
        const text = await Promise.resolve(clipboard.readText());
        const result = { text: text.slice(0, maxBrowserClipboardReadCharacters), truncated: text.length > maxBrowserClipboardReadCharacters };
        if (!includeImage) return result;
        const image = await Promise.resolve(clipboard.readImage());
        if (image.isEmpty()) return { ...result, hasImage: false };
        const { width, height } = image.getSize();
        if (width * height > 32_000_000) return { ...result, hasImage: true, imageStatus: "too_large" };
        const scale = Math.min(1, 1280 / width, 1600 / height);
        const png = image.toPNG();
        let data = await fitJpeg(png, { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }, 65);
        if (data.length > maxBrowserClipboardImageBytes) {
          const smallScale = Math.min(scale, 960 / width, 1200 / height);
          data = await fitJpeg(png, { width: Math.max(1, Math.round(width * smallScale)), height: Math.max(1, Math.round(height * smallScale)) }, 45);
        }
        if (data.length > maxBrowserClipboardImageBytes) return { ...result, hasImage: true, imageStatus: "too_large" };
        return { ...result, hasImage: true, imageStatus: "available", imageData: data.toString("base64") };
      }
      if (args.action !== "write") throw new Error("Unknown clipboard action.");
      const { text } = browserClipboardWriteSchema.parse({ text: args.text });
      clipboard.writeText(text);
      return { written: true };
    }
    if (method === "navigate") {
      const url = readString(args.url, "url");
      const observe = args.readDom === true;
      if (!isHttpUrl(url)) throw new Error("Browser navigation only supports HTTP and HTTPS URLs.");
      const requestedEnvironment = typeof args.environment === "string" ? args.environment : undefined;
      const selectedProject = [...this.embeddedProjects].find(([, group]) => [...group.tabs.values()].some(tab => tab.view.webContents === this.automationContents));
      const projectId = typeof args.projectId === "string" ? args.projectId : selectedProject?.[0];
      const active = projectId ? this.embeddedProjects.get(projectId)?.tabs.get(this.embeddedProjects.get(projectId)?.activeId ?? "") : undefined;
      const environment = requestedEnvironment
        ? this.browserEnvironments.get(requestedEnvironment)
        : active?.state.environmentId ? this.browserEnvironments.get(active.state.environmentId) : this.browserEnvironments.get("default");
      if (!environment) throw new Error("指定的浏览器环境不存在。");
      await this.prepareBrowserEnvironment(environment.id);
      signal?.throwIfAborted();
      let contents: WebContents;
      if (projectId && (this.detachedState || (this.desktopWindow && !this.desktopWindow.isDestroyed()))) {
        const sessionId = typeof args.sessionId === "string" ? args.sessionId : undefined;
        let tab = sessionId
          ? [...(this.embeddedProjects.get(projectId)?.tabs.values() ?? [])].find(candidate => candidate.agentSessionId === sessionId && candidate.state.environmentId === environment.id)
          : active?.state.environmentId === environment.id ? active : undefined;
        if (!tab) {
          // 用户正在看自己的网页时，在后面开标签，不把它换掉。
          const background = args.show !== true && sessionId !== undefined && active !== undefined && !active.agentSessionId && active.state.url !== "" && this.showing(projectId);
          this.browserAction(projectId, { type: "new", environmentId: environment.id }, undefined, background);
          tab = [...this.embeddedProjects.get(projectId)!.tabs.values()].at(-1);
        }
        if (!tab || tab.view.webContents.isDestroyed()) throw new Error("浏览器标签不可用。");
        if (sessionId) {
          for (const previous of this.embeddedProjects.get(projectId)!.tabs.values()) {
            if (previous.agentSessionId === sessionId) previous.agentSessionId = undefined;
          }
          tab.agentSessionId = sessionId;
        }
        const group = this.embeddedProjects.get(projectId)!;
        if (args.show === true && group.activeId !== tab.state.id) {
          this.hideEmbeddedBrowser();
          group.activeId = tab.state.id;
          this.emitBrowserState(projectId);
        }
        contents = tab.view.webContents;
        this.automationContents = contents;
        this.leavePage(tab);
        // 新标签还没有渲染进程，命令要等开始加载才返回，这里不等。
        this.markOperated(contents);
        void this.syncRunning(contents).catch(() => undefined);
        if (observe) await loadUntilDomReady(contents, url, signal, () => this.evaluate("document.readyState", signal, contents));
        else await contents.loadURL(url);
        this.browserSessionManaged ||= environment.id === "default";
      } else if (environment.id === "default") {
        contents = await this.openPage(url, requestedEnvironment ? "default" : undefined, observe, signal);
      } else {
        contents = await this.openInEnvironmentWindow(url, environment.id, observe, signal);
      }
      onAction?.(contents);
      if (!observe) return await this.pageState(contents);
      const navigation = { url: contents.getURL(), title: contents.getTitle() };
      try {
        return await this.readDom(12_000, signal, contents, { waitForContent: true, compact: true });
      } catch (error) {
        signal?.throwIfAborted();
        return { ...navigation, observationError: error instanceof Error ? error.message : String(error) };
      }
    }
    if (method === "screenshot") return await this.screenshot(args, signal);
    if (method === "float") {
      const projectId = readString(args.projectId, "projectId");
      const sessionId = readString(args.sessionId, "sessionId");
      const action = z.enum(["show", "hide"]).parse(args.action);
      const tab = [...(this.embeddedProjects.get(projectId)?.tabs.values() ?? [])].find(candidate => candidate.agentSessionId === sessionId);
      if (!tab || tab.view.webContents.isDestroyed()) throw new Error("Browser floating page is closed or no longer owned by this session.");
      if (action === "show") {
        if (tab.popup) { tab.popup.show(); tab.popup.focus(); }
        else this.browserAction(projectId, { type: "float", tabId: tab.state.id });
      } else if (tab.popup) tab.popup.close();
      return { floating: tab.popup !== undefined, title: tab.state.title, url: tab.state.url };
    }
    const contents = await this.ensureAutomationContents(args);
    if (["back", "forward", "reload", "close", "scroll", "locator_action", "select_option", "set_checked", "viewport", "evaluate", "cdp", "cdp_agent", "click", "fill", "press", "upload", "cua"].includes(method)) {
      this.domSnapshots.delete(contents);
    }
    if (!["close", "back", "forward", "reload", "history"].includes(method)) await this.prepareOperation(contents, signal);
    if (method === "evaluate") return await this.evaluate(readString(args.code, "code"), signal, contents);
    if (method === "cdp") return await this.sendDebuggerCommand(readString(args.method, "method"), z.record(z.string(), z.unknown()).parse(args.params), signal, contents);
    if (method === "cdp_agent") {
      const command = browserCdpSchema.parse({ method: args.method, params: args.params });
      return await this.sendDebuggerCommand(command.method, command.params ?? {}, signal, contents);
    }
    if (method === "close") {
      const projectId = readString(args.projectId, "projectId");
      const sessionId = readString(args.sessionId, "sessionId");
      const tab = [...(this.embeddedProjects.get(projectId)?.tabs.values() ?? [])].find(candidate => candidate.agentSessionId === sessionId && candidate.view.webContents === contents);
      if (!tab) throw new Error("Browser action page is no longer owned by this session.");
      this.browserAction(projectId, { type: "close", tabId: tab.state.id });
      return { closed: true };
    }
    if (method === "viewport") {
      if (args.action === "reset") {
        await this.sendDebuggerCommand("Emulation.setTouchEmulationEnabled", { enabled: false }, signal, contents);
        await this.sendDebuggerCommand("Emulation.clearDeviceMetricsOverride", {}, signal, contents);
        return { reset: true };
      }
      const size = z.object({ width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192), mobile: z.boolean() }).parse(args);
      await this.sendDebuggerCommand("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 1 }, signal, contents);
      await this.sendDebuggerCommand("Emulation.setTouchEmulationEnabled", { enabled: size.mobile, ...(size.mobile ? { maxTouchPoints: 1 } : {}) }, signal, contents);
      return size;
    }
    if (method === "upload") {
      const files = relaySchemas.upload.shape.files.parse(args.files);
      const selector = readString(args.selector, "selector");
      return await this.pageOperation("upload", { selector, files }, signal, contents, onAction);
    }
    if (method === "download") return await this.downloadFile(relaySchemas.download.shape.url.parse(args.url), signal, contents);
    if (method === "download_media") {
      const media = asRecord(await this.pageOperation("media_source", { selector: readString(args.selector, "selector") }, signal, contents));
      if (typeof media.url === "string") return await this.downloadFile(relaySchemas.download.shape.url.parse(media.url), signal, contents);
      const result = relayBinarySchema.parse(media);
      const data = Buffer.from(result.data, "base64");
      if (data.length > 8 * 1024 * 1024) throw new Error("媒体文件超过 8 MiB 限制。");
      return { data: data.toString("base64"), mimeType: result.mimeType };
    }
    if (method === "export") {
      const format = z.enum(["pdf", "html", "mhtml", "md"]).parse(args.format);
      let data: Buffer;
      if (format === "pdf") data = await contents.printToPDF({});
      else if (format === "mhtml") data = Buffer.from((await this.sendDebuggerCommand("Page.captureSnapshot", { format: "mhtml" }, signal, contents) as { data: string }).data);
      else {
        const html = String(await this.evaluate("document.documentElement.outerHTML", signal, contents));
        data = Buffer.from(format === "md" ? (await extractReadableHtml(html, contents.getURL())).text : html);
      }
      if (data.length > 8 * 1024 * 1024) throw new Error("浏览器导出超过 8 MiB 限制。");
      const mimeTypes = { pdf: "application/pdf", html: "text/html", mhtml: "multipart/related", md: "text/markdown" };
      return { data: data.toString("base64"), mimeType: mimeTypes[format] };
    }
    if (method === "export_gsuite") {
      const format = z.enum(googleWorkspaceExportFormats).parse(args.format);
      const { url, kind } = googleWorkspaceExportUrl(contents.getURL(), format);
      const result = await this.downloadFile(url, signal, contents) as { mimeType: string; data: string };
      if (result.mimeType.toLowerCase().split(";")[0] === "text/html" && format !== "html") throw new Error("Google Workspace 返回了 HTML 页面；请确认文档已登录且有导出权限。");
      if (kind === "spreadsheets" && ["csv", "tsv"].includes(format) && !new URL(contents.getURL()).searchParams.has("gid") && !new URL(contents.getURL()).hash.includes("gid=")) {
        return result;
      }
      return result;
    }
    if (method === "back" || method === "forward" || method === "reload") {
      const history = contents.navigationHistory;
      if (method === "back" && !history.canGoBack() || method === "forward" && !history.canGoForward()) return await this.pageState(contents);
      signal?.throwIfAborted();
      this.leavePage(this.tabOf(contents));
      await new Promise<void>((resolve, reject) => {
        const cleanup = (): void => {
          contents.off("did-stop-loading", stopped);
          contents.off("did-fail-load", failed);
          signal?.removeEventListener("abort", aborted);
        };
        const stopped = (): void => { cleanup(); resolve(); };
        const failed = (_event: unknown, code: number, description: string, _url: string, mainFrame: boolean): void => {
          if (!mainFrame || code === -3) return;
          cleanup(); reject(new Error(description));
        };
        const aborted = (): void => { cleanup(); reject(signal?.reason); };
        contents.on("did-stop-loading", stopped);
        contents.on("did-fail-load", failed);
        signal?.addEventListener("abort", aborted, { once: true });
        try {
          if (method === "reload") contents.reload();
          else if (method === "back") history.goBack();
          else history.goForward();
        } catch (error) { cleanup(); reject(error); }
      });
      return await this.pageState(contents);
    }
    if (method === "history") return contents.navigationHistory.getAllEntries();
    if (method === "scroll") {
      const delta = z.object({ x: z.number().finite().min(-10_000).max(10_000), y: z.number().finite().min(-10_000).max(10_000) }).parse(args);
      return await this.pageOperation("scroll", delta, signal, contents);
    }
    if (method === "locator_read") {
      const parsed = browserLocatorReadSchema.parse({ steps: args.steps, action: args.action });
      return await this.pageOperation("locator_read", parsed, signal, contents);
    }
    if (method === "locator_action") {
      const parsed = browserLocatorActionSchema.parse({ steps: args.steps, action: args.action });
      const target = asRecord(await this.pageOperation("locator_target", { steps: parsed.steps }, signal, contents));
      const selector = readString(target.selector, "selector");
      const action = parsed.action;
      if (action.m === "click" || action.m === "dblclick") return await this.click(selector, signal, onAction, contents, action.m === "dblclick" ? 2 : 1);
      if (action.m === "fill") return await this.fill(selector, action.value, signal, onAction, contents);
      if (action.m === "type") return await this.type(selector, action.value, signal, onAction, contents);
      if (action.m === "press") return await this.press(selector, action.key, signal, contents, onAction);
      if (action.m === "check" || action.m === "uncheck") return await this.pageOperation("set_checked", { selector, checked: action.m === "check" }, signal, contents, onAction);
      if (action.m === "selectOption") return await this.pageOperation("select_option", { selector, values: action.values }, signal, contents, onAction);
      throw new Error("Unsupported browser locator action.");
    }
    if (method === "dom_snapshot") {
      browserDomSnapshotSchema.parse({});
      const parsed = z.object({
        url: z.string(), title: z.string(),
        elements: z.array(z.object({
          tag: z.string(), role: z.string().optional(), name: z.string(), selector: z.string().min(1).max(2_000),
          box: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().positive(), height: z.number().finite().positive() }).strict()
        }).strict()).max(200)
      }).strict().parse(await this.pageOperation("dom_snapshot", {}, signal, contents));
      return { ...this.rememberDomSnapshot(contents, parsed.url, parsed.elements), url: parsed.url, title: parsed.title };
    }
    if (method === "dom_action") {
      const parsed = browserDomActionSchema.parse({ snapshotId: args.snapshotId, ref: args.ref, action: args.action });
      const snapshot = this.domSnapshots.get(contents);
      if (!snapshot || snapshot.id !== parsed.snapshotId || snapshot.url !== contents.getURL()) throw new Error("DOM 引用已失效，请重新获取页面快照。");
      const target = snapshot.elements.get(parsed.ref);
      if (!target) throw new Error("DOM 引用不存在，请重新获取页面快照。");
      await this.pageOperation("dom_target", { selector: target.selector, expected: target }, signal, contents);
      this.domSnapshots.delete(contents);
      if (parsed.action.m === "click") return await this.click(target.selector, signal, onAction, contents);
      if (parsed.action.m === "type") return await this.type(target.selector, parsed.action.text, signal, onAction, contents);
      return await this.press(target.selector, parsed.action.key, signal, contents, onAction);
    }
    if (method === "cua") {
      const parsed = browserCuaSchema.parse(args.action);
      return await this.performCoordinateAction(parsed, signal, onAction, contents);
    }
    if (method === "select_option" || method === "set_checked") {
      const pageArgs = { ...args };
      delete pageArgs.projectId;
      delete pageArgs.sessionId;
      const action = method === "select_option"
        ? z.object({ selector: z.string().trim().min(1).max(2_000), values: z.array(z.string().max(1_000)).min(1).max(100) }).strict().parse(pageArgs)
        : z.object({ selector: z.string().trim().min(1).max(2_000), checked: z.boolean() }).strict().parse(pageArgs);
      await this.pageOperation("reveal", { selector: action.selector }, signal, contents);
      await this.pageOperation("wait", { selector: action.selector, state: "visible", timeoutMs: 8_000 }, signal, contents);
      return await this.pageOperation(method, action, signal, contents, onAction);
    }
    if (method === "read_dom") return await this.readDom(readNumber(args.maxCharacters, 24_000, 100_000), signal, contents, { compact: args.compact === true });
    if (method === "wait") return await this.waitForPage(args, signal, contents);
    if (method === "click") return await this.click(readString(args.selector, "selector"), signal, onAction, contents);
    if (method === "fill") return await this.fill(readString(args.selector, "selector"), readString(args.value, "value"), signal, onAction, contents);
    if (method === "press") return await this.press(args.selector === undefined ? undefined : readString(args.selector, "selector"), readString(args.key, "key"), signal, contents, onAction);
    throw new Error(`Unsupported browser automation method: ${method}`);
  }

  private async screenshot(args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const fullPage = z.boolean().optional().parse(args.fullPage) ?? false;
    const projectId = z.string().optional().parse(args.projectId);
    const group = projectId === undefined ? undefined : this.embeddedProjects.get(projectId);
    const sessionId = z.string().optional().parse(args.sessionId);
    const sessionTab = sessionId ? [...(group?.tabs.values() ?? [])].find(tab => tab.agentSessionId === sessionId) : undefined;
    if (projectId !== undefined && sessionId && (!sessionTab || sessionTab.view.webContents.isDestroyed())) throw new Error("Browser screenshot page is closed or no longer owned by this session.");
    const active = sessionTab?.view.webContents ?? group?.tabs.get(group.activeId ?? "")?.view.webContents;
    if (projectId !== undefined && !active) throw new Error("当前项目未打开浏览器页面。");
    const owner = await this.ensureContents(active);
    signal?.throwIfAborted();
    await this.prepareOperation(owner, signal);
    let data: Buffer;
    if (fullPage) {
      const metrics = asRecord(await this.sendDebuggerCommand("Page.getLayoutMetrics", {}, signal, owner));
      signal?.throwIfAborted();
      const size = z.object({ width: z.number().positive().finite(), height: z.number().positive().finite() }).parse(metrics.cssContentSize);
      if (size.width * size.height > 32_000_000 || size.width > 8192 || size.height > 16_000) throw new Error("页面过大，请分段截图。");
      data = await this.drawPNG(owner, signal, { captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.width, height: size.height, scale: 1 } });
    } else data = await this.capturePNG(owner, signal);
    signal?.throwIfAborted();
    if (owner.isDestroyed()) throw new Error("Browser screenshot page is closed.");
    if (data.length > 8 * 1024 * 1024) throw new Error("浏览器截图超过 8 MiB 限制，请缩小范围。");
    return { mimeType: "image/png", data: data.toString("base64"), url: owner.getURL(), title: owner.getTitle() };
  }

  /** 网页现在的样子。弹窗打开时网页停住，没法重绘也不会再变，取现成的画面。 */
  private async capturePNG(contents: WebContents, signal?: AbortSignal): Promise<Buffer> {
    return this.tabOf(contents)?.dialog ? (await this.capturePage(contents, signal)).toPNG() : await this.drawPNG(contents, signal);
  }

  /** 现成的画面，网页刚变化时可能还是上一帧，适合持续刷新的预览。没有显示在任何窗口里的网页没有现成的画面，只能让它画一帧。 */
  private async capturePage(contents: WebContents, signal?: AbortSignal): Promise<Pick<NativeImage, "toPNG">> {
    try { return await contents.capturePage(); }
    catch {
      const image = await this.drawPNG(contents, signal);
      return { toPNG: () => image };
    }
  }

  /** 由调试协议重绘一帧再截。 */
  private async drawPNG(contents: WebContents, signal?: AbortSignal, area: Record<string, unknown> = {}): Promise<Buffer> {
    const { data } = z.object({ data: z.string() }).parse(await this.sendDebuggerCommand("Page.captureScreenshot", { format: "png", ...area }, signal, contents));
    return Buffer.from(data, "base64");
  }

  private async ensureContents(owner?: WebContents): Promise<WebContents> {
    if (owner) {
      if (owner.isDestroyed()) throw new Error("Browser action page is closed.");
      return owner;
    }
    if (this.automationContents && !this.automationContents.isDestroyed()) return this.automationContents;
    const shown = this.shownBrowser;
    const embedded = shown && this.embeddedProjects.get(shown.projectId)?.tabs.get(shown.tabId);
    if (embedded && !embedded.view.webContents.isDestroyed()) return embedded.view.webContents;
    if (this.window && !this.window.isDestroyed()) return this.window.webContents;
    const environmentWindow = [...this.environmentWindows.values()].find((window) => !window.isDestroyed());
    if (environmentWindow) return environmentWindow.webContents;
    throw new Error("Biny 内置浏览器未打开页面。读取日常浏览器请使用 ChromeRelayListTabs；不会自动打开首页。");
  }

  private async downloadFile(url: string, signal?: AbortSignal, contents?: WebContents): Promise<unknown> {
    const page = contents ?? await this.ensureContents();
    const response = await page.session.fetch(url, { credentials: "include", signal });
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      if (!response.ok) throw new Error(`Download returned HTTP ${String(response.status)}.`);
      if (reader) while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 8 * 1024 * 1024) throw new Error("浏览器文件超过 8 MiB 限制。");
        chunks.push(value);
      }
      return { data: Buffer.concat(chunks, total).toString("base64"), mimeType: response.headers.get("content-type") ?? "application/octet-stream" };
    } finally {
      if (reader) await reader.cancel().finally(() => reader.releaseLock());
    }
  }

  private async controlDialog(args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const action = z.enum(["watch", "get", "accept", "dismiss", "stop"]).parse(args.action);
    const contents = await this.ensureAutomationContents(args);
    let watcher = this.dialogWatchers.get(contents.id);
    if (action === "watch") watcher = await this.ensureDialogWatcher(contents, signal);
    if (action === "stop") { watcher?.close(); watcher = undefined; }
    if (action === "accept" || action === "dismiss") {
      this.domSnapshots.delete(contents);
      await this.sendDebuggerCommand("Page.handleJavaScriptDialog", { accept: action === "accept", promptText: z.string().optional().parse(args.text) }, signal, contents);
      if (watcher) watcher.dialog = undefined;
    }
    return { watching: watcher !== undefined, dialog: watcher?.dialog ?? null, autoReply: watcher?.autoReply?.behavior ?? null, autoReplyError: watcher?.autoReplyError };
  }

  private async controlDialogAutoReply(args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const parsed = browserDialogAutoReplySchema.parse(args.action === "stop"
      ? { action: "stop" }
      : { action: args.action, behavior: args.behavior, text: args.text });
    if (parsed.action === "stop") return await this.controlDialog({ ...args, action: "stop" }, signal);
    const contents = await this.ensureAutomationContents(args);
    signal?.throwIfAborted();
    const watcher = await this.ensureDialogWatcher(contents, signal, { behavior: parsed.behavior, text: parsed.text });
    return { watching: true, dialog: watcher.dialog ?? null, autoReply: watcher.autoReply?.behavior ?? null, autoReplyError: watcher.autoReplyError };
  }

  private async ensureDialogWatcher(
    contents: WebContents,
    signal?: AbortSignal,
    autoReply?: { behavior: "accept" | "dismiss"; text?: string }
  ): Promise<BrowserDialogWatcher> {
    const watcher = this.dialogWatchers.get(contents.id);
    if (watcher) {
      if (autoReply) {
        watcher.autoReply = autoReply;
        watcher.autoReplyError = undefined;
      }
      return watcher;
    }
    const current: BrowserDialogWatcher = { close: () => {} };
    const onMessage = (_event: unknown, method: string, params: unknown): void => {
      const active = this.dialogWatchers.get(contents.id);
      if (active !== current) return;
      if (method === "Page.javascriptDialogOpening") {
        current.dialog = asRecord(params);
        if (current.autoReply && !current.autoReplyPending) {
          const behavior = current.autoReply;
          current.autoReplyPending = true;
          current.autoReplyError = undefined;
          this.domSnapshots.delete(contents);
          void this.sendDebuggerCommand("Page.handleJavaScriptDialog", { accept: behavior.behavior === "accept", promptText: behavior.text }, undefined, contents).then(
            () => {
              if (this.dialogWatchers.get(contents.id) !== current) return;
              current.dialog = undefined;
              current.autoReplyPending = false;
            },
            () => {
              if (this.dialogWatchers.get(contents.id) !== current) return;
              current.autoReply = undefined;
              current.autoReplyPending = false;
              current.autoReplyError = "自动处理浏览器对话框失败。";
            }
          );
        }
      } else if (method === "Page.javascriptDialogClosed") current.dialog = undefined;
    };
    const onNavigation = (_event: unknown, _url: string, _inPlace: boolean, isMainFrame: boolean): void => {
      if (isMainFrame && this.dialogWatchers.get(contents.id) === current) {
        current.autoReply = undefined;
        current.autoReplyError = undefined;
      }
    };
    const close = (): void => {
      contents.debugger.off("message", onMessage);
      contents.off("did-start-navigation", onNavigation);
      contents.off("destroyed", close);
      this.dialogWatchers.delete(contents.id);
      const tab = this.tabOf(contents);
      if (tab) this.settleDialog(tab);
    };
    Object.assign(current, { close, autoReply });
    this.dialogWatchers.set(contents.id, current);
    contents.debugger.on("message", onMessage);
    contents.on("did-start-navigation", onNavigation);
    contents.once("destroyed", close);
    try { await this.sendDebuggerCommand("Page.enable", {}, signal, contents); }
    catch (error) { close(); throw error; }
    return current;
  }

  private async openInEnvironmentWindow(url: string, environmentId: string, waitForDom = false, signal?: AbortSignal): Promise<WebContents> {
    this.requireBrowserEnvironment(environmentId);
    const partition = browserPartitionForEnvironment(environmentId);
    let window = this.environmentWindows.get(environmentId);
    if (!window || window.isDestroyed()) {
      window = new BrowserWindow({ width: 1180, height: 820, minWidth: 480, minHeight: 400, title: "Biny 浏览器", show: false,
        webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true } });
      this.environmentWindows.set(environmentId, window);
      window.webContents.setWindowOpenHandler(({ url: requested }) => isHttpUrl(requested)
        ? { action: "allow", overrideBrowserWindowOptions: { width: 620, height: 760, webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true } } }
        : { action: "deny" });
      window.once("ready-to-show", () => window?.show());
      window.once("closed", () => { if (this.environmentWindows.get(environmentId) === window) this.environmentWindows.delete(environmentId); });
    } else {
      window.show(); window.focus();
    }
    this.automationContents = window.webContents;
    if (waitForDom) await loadUntilDomReady(window.webContents, url, signal, () => this.evaluate("document.readyState", signal, window.webContents));
    else await window.loadURL(url);
    return window.webContents;
  }

  private async pageState(contents?: WebContents): Promise<{ url: string; title: string; dialog?: { state: "open" | "dismissed"; type: string; message: string } }> {
    const owner = contents ?? await this.ensureContents();
    const tab = this.tabOf(owner);
    if (tab?.dialog) return { url: owner.getURL(), title: owner.getTitle(), dialog: { state: "open", type: tab.dialog.type, message: tab.dialog.message } };
    const result = await this.evaluate("({ url: location.href, title: document.title })", undefined, owner);
    const state = asRecord(result);
    const page = { url: readString(state.url, "url"), title: typeof state.title === "string" ? state.title : "" };
    const dismissed = tab?.dismissedDialog;
    if (!dismissed) return page;
    tab.dismissedDialog = undefined;
    return { ...page, dialog: { state: "dismissed", type: dismissed.type, message: dismissed.message } };
  }

  private rememberDomSnapshot(contents: WebContents, url: string, targets: BrowserDomSnapshotTarget[]) {
    const snapshotId = randomUUID();
    const elements = new Map<string, BrowserDomSnapshotTarget>();
    const refs = targets.map((target, index) => {
      const ref = `e${index + 1}`;
      elements.set(ref, target);
      const { selector: _selector, ...element } = target;
      return { ref, ...element };
    });
    this.domSnapshots.set(contents, { id: snapshotId, url, elements });
    this.watchDomSnapshotNavigation(contents);
    return { snapshotId, elements: refs };
  }

  private async readDom(maxCharacters: number, signal?: AbortSignal, contents?: WebContents, options: { waitForContent?: boolean; compact?: boolean } = {}) {
    const owner = contents ?? await this.ensureContents();
    const deadline = Date.now() + (options.waitForContent ? 8_000 : 0);
    for (;;) {
      const snapshot = await this.pageOperation("read", { maxCharacters, includeBounds: options.compact }, signal, owner) as Omit<BrowserDomSnapshot, "snapshotId" | "interactive"> & { interactive: BrowserDomSnapshotTarget[] };
      if (!options.waitForContent || snapshot.text.trim() || snapshot.interactive.length || Date.now() >= deadline) {
        if (!options.compact) return snapshot;
        const { snapshotId, elements } = this.rememberDomSnapshot(owner, snapshot.url, snapshot.interactive);
        return { ...snapshot, snapshotId, interactive: elements.map(({ ref, tag, role, name, href }) => ({ ref, role: role || tag, name, href })) } satisfies BrowserDomSnapshot;
      }
      await delay(200, undefined, { signal });
    }
  }

  private async click(selector: string, signal?: AbortSignal, onAction?: BrowserActionTarget, contents?: WebContents, clickCount = 1): Promise<unknown> {
    const owner = contents ?? await this.ensureContents();
    await this.pageOperation("reveal", { selector }, signal, owner);
    await this.pageOperation("wait", { selector, state: "visible", timeoutMs: 8_000 }, signal, owner);
    const point = z.object({ x: z.number().finite(), y: z.number().finite() }).parse(await this.pageOperation("click", { selector }, signal, owner));
    signal?.throwIfAborted();
    await this.sendDebuggerCommand("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount, ...point }, signal, owner);
    try {
      await this.sendDebuggerCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount, ...point }, undefined, owner, onAction);
    } catch (error) {
      await this.sendDebuggerCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount, ...point }, undefined, owner).catch(() => undefined);
      throw error;
    }
    return await this.pageState(owner);
  }

  private async fill(selector: string, value: string, signal?: AbortSignal, onAction?: BrowserActionTarget, contents?: WebContents): Promise<unknown> {
    const owner = contents ?? await this.ensureContents();
    await this.pageOperation("reveal", { selector }, signal, owner);
    await this.pageOperation("wait", { selector, state: "visible", timeoutMs: 8_000 }, signal, owner);
    await this.pageOperation("fill", { selector }, signal, owner);
    await this.sendDebuggerCommand("Input.insertText", { text: value }, signal, owner, onAction);
    return await this.pageState(owner);
  }

  private async type(selector: string, value: string, signal?: AbortSignal, onAction?: BrowserActionTarget, contents?: WebContents): Promise<unknown> {
    const owner = contents ?? await this.ensureContents();
    await this.pageOperation("reveal", { selector }, signal, owner);
    await this.pageOperation("wait", { selector, state: "visible", timeoutMs: 8_000 }, signal, owner);
    await this.pageOperation("type", { selector }, signal, owner);
    await this.sendDebuggerCommand("Input.insertText", { text: value }, signal, owner, onAction);
    return await this.pageState(owner);
  }

  private async press(selector: string | undefined, key: string, signal?: AbortSignal, contents?: WebContents, onAction?: BrowserActionTarget): Promise<unknown> {
    const owner = contents ?? await this.ensureContents();
    if (selector) {
      await this.pageOperation("reveal", { selector }, signal, owner);
      await this.pageOperation("wait", { selector, state: "visible", timeoutMs: 8_000 }, signal, owner);
      await this.pageOperation("press", { selector }, signal, owner);
    }
    await this.sendKey(key, [], signal, owner, onAction);
    return await this.pageState(owner);
  }

  private async sendKey(chord: string, held: readonly BrowserModifier[], signal: AbortSignal | undefined, contents: WebContents, onAction?: BrowserActionTarget): Promise<void> {
    const { key, modifiers } = parseBrowserChord(chord, held);
    // 读写系统剪贴板各有单独的审批，不能借网页绕过去。
    if (isBrowserClipboardChord(key, modifiers)) throw new BrowserInputNotDispatchedError("不能用快捷键读写系统剪贴板。输入文字请直接填写，确实需要剪贴板时使用 BrowserClipboardRead 或 BrowserClipboardWrite。");
    const { text, ...identity } = describeBrowserKey(key);
    const release = { type: "keyUp", ...identity, modifiers };
    // 除 Shift 外，按住修饰键时不输入文字。
    await this.sendDebuggerCommand("Input.dispatchKeyEvent", { ...release, type: "keyDown", text: modifiers === 0 || modifiers === 8 ? text : undefined, commands: browserEditingCommands(key, modifiers) }, signal, contents);
    try {
      await this.sendDebuggerCommand("Input.dispatchKeyEvent", release, undefined, contents, onAction);
    } catch (error) {
      await this.sendDebuggerCommand("Input.dispatchKeyEvent", release, undefined, contents).catch(() => undefined);
      throw error;
    }
  }

  private async waitForPage(args: Record<string, unknown>, signal?: AbortSignal, contents?: WebContents): Promise<unknown> {
    const parsed = z.object({ selector: z.string().trim().min(1).max(2_000).optional(), state: z.enum(["visible", "hidden", "attached", "domcontentloaded", "load"]).default("visible"), timeoutMs: z.number().int().min(0).max(8_000).default(5_000) }).strict().parse({ selector: args.selector, state: args.state, timeoutMs: args.timeoutMs });
    if (!parsed.selector && !["domcontentloaded", "load"].includes(parsed.state)) throw new Error("等待元素状态时必须提供 selector。");
    return await this.pageOperation("wait", parsed, signal, contents);
  }

  private async pageOperation(operation: string, args: Record<string, unknown>, signal?: AbortSignal, contents?: WebContents, onAction?: BrowserActionTarget): Promise<unknown> {
    try {
      return await this.evaluate(`(${browserPageOperation.toString()})(${JSON.stringify(operation)},${JSON.stringify(args)})`, signal, contents, onAction);
    } catch (error) {
      if (["reveal", "wait", "click", "fill", "type", "press", "locator_target", "dom_target"].includes(operation)) {
        throw new BrowserInputNotDispatchedError(error instanceof Error ? error.message : String(error), { cause: error });
      }
      throw error;
    }
  }

  private watchDomSnapshotNavigation(contents: WebContents): void {
    if (this.domSnapshotInvalidators.has(contents)) return;
    const invalidate = (_event: unknown, _url: unknown, _inPlace: unknown, isMainFrame: unknown): void => {
      if (isMainFrame !== true) return;
      this.domSnapshots.delete(contents);
      contents.off("did-start-navigation", invalidate);
      this.domSnapshotInvalidators.delete(contents);
    };
    this.domSnapshotInvalidators.set(contents, invalidate);
    contents.on("did-start-navigation", invalidate);
    contents.once("destroyed", () => {
      contents.off("did-start-navigation", invalidate);
      this.domSnapshotInvalidators.delete(contents);
      this.domSnapshots.delete(contents);
    });
  }

  private async performCoordinateAction(action: BrowserCuaArgs, signal: AbortSignal | undefined, onAction: BrowserActionTarget | undefined, contents: WebContents): Promise<unknown> {
    if ("x" in action) {
      const viewport = z.object({ width: z.number().finite().positive(), height: z.number().finite().positive() }).parse(await this.evaluate("({ width: innerWidth, height: innerHeight })", signal, contents));
      if (action.x >= viewport.width || action.y >= viewport.height) throw new Error("坐标超出当前浏览器视口。");
    }
    if (action.action === "click" || action.action === "doubleClick") {
      const clickCount = action.action === "doubleClick" ? 2 : 1;
      await this.sendDebuggerCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: action.x, y: action.y, buttons: 0 }, signal, contents);
      await this.sendDebuggerCommand("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount, x: action.x, y: action.y }, signal, contents);
      try {
        await this.sendDebuggerCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount, x: action.x, y: action.y }, undefined, contents, onAction);
      } catch (error) {
        await this.sendDebuggerCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount, x: action.x, y: action.y }, undefined, contents).catch(() => undefined);
        throw error;
      }
      return await this.pageState(contents);
    }
    if (action.action === "move") {
      await this.sendDebuggerCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: action.x, y: action.y, buttons: 0 }, signal, contents, onAction);
      return await this.pageState(contents);
    }
    if (action.action === "scroll") {
      await this.sendDebuggerCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x: action.x, y: action.y, deltaX: action.deltaX, deltaY: action.deltaY }, signal, contents, onAction);
      return await this.pageState(contents);
    }
    if (action.action === "type") {
      await this.sendDebuggerCommand("Input.insertText", { text: action.text }, signal, contents, onAction);
      return await this.pageState(contents);
    }
    await this.sendKey(action.key, action.modifiers, signal, contents, onAction);
    return await this.pageState(contents);
  }

  private async ensureAutomationContents(args: Record<string, unknown>): Promise<WebContents> {
    const projectId = typeof args.projectId === "string" ? args.projectId : undefined;
    const sessionId = typeof args.sessionId === "string" ? args.sessionId : undefined;
    if (projectId && sessionId) {
      const tab = [...(this.embeddedProjects.get(projectId)?.tabs.values() ?? [])].find(candidate => candidate.agentSessionId === sessionId);
      if (!tab || tab.view.webContents.isDestroyed()) throw new Error("Browser action page is closed or no longer owned by this session.");
      return tab.view.webContents;
    }
    return await this.ensureContents();
  }

  private async evaluate(expression: string, signal?: AbortSignal, contents?: WebContents, onAction?: BrowserActionTarget): Promise<unknown> {
    const result = asRecord(await this.sendDebuggerCommand("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, signal, contents, onAction));
    const exception = asRecord(result.exceptionDetails);
    if (Object.keys(exception).length) throw new Error(typeof exception.text === "string" ? exception.text : "Browser page evaluation failed.");
    const remote = asRecord(result.result);
    return remote.value;
  }

  private async sendDebuggerCommand(method: string, params: Record<string, unknown>, signal?: AbortSignal, owner?: WebContents, onAction?: BrowserActionTarget): Promise<unknown> {
    const contents = await this.ensureContents(owner);
    signal?.throwIfAborted();
    if (contents.isDestroyed()) throw new Error("Browser action page is closed.");
    const debuggerSession = contents.debugger;
    if (!debuggerSession.isAttached()) debuggerSession.attach("1.3");
    signal?.throwIfAborted();
    if (this.tabOf(contents)?.dialog && !/^(?:Input\.|Emulation\.setFocusEmulationEnabled$|Page\.(?:enable|handleJavaScriptDialog)$)/u.test(method)) throw new Error("网页正停在弹窗上，回答弹窗后才能继续。");
    const command = debuggerSession.sendCommand(method, params);
    const result = await (method.startsWith("Input.") ? this.untilDialog(contents, command) : command);
    onAction?.(contents);
    return result;
  }

  /** 弹窗打开后网页停住，输入命令要等弹窗关闭才返回。输入已经送到了，所以弹窗一出现就不再等，调用方才能去回答它。 */
  private async untilDialog(contents: WebContents, command: Promise<unknown>): Promise<unknown> {
    if (this.dialogWatchers.get(contents.id)?.autoReply) return await command;
    const finished = new AbortController();
    const opened = this.tabOf(contents)?.dialog ? undefined : once(contents as unknown as NodeJS.EventEmitter, "-run-dialog", { signal: finished.signal });
    try { return await Promise.race([command, opened]); }
    finally { finished.abort(); }
  }

  private async readSessionCookies(): Promise<StoredCookie[]> {
    const cookies = await session.fromPartition(browserPartition).cookies.get({});
    return cookies.map(toStoredCookie);
  }

  private attachCookieListener(): void {
    if (this.cookieListenerAttached) return;
    this.cookieListenerAttached = true;
    session.fromPartition(browserPartition).cookies.on("changed", () => {
      this.browserSessionManaged = true;
      this.scheduleSyncToJar();
    });
  }

  private scheduleSyncToJar(): void {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = undefined;
      void this.syncToJar().catch(() => undefined);
    }, syncDebounceMs);
  }

  private async syncToJar(): Promise<void> {
    const run = this.syncTail.then(async () => {
      try {
        this.assertCookieMutationAllowed();
      } catch {
        this.scheduleSyncToJar();
        return;
      }
      const jar = await this.getJarPath();
      if (jar) await writeCookieJar(jar, await this.readSessionCookies());
    });
    this.syncTail = run.catch(() => undefined);
    await run;
  }
}

function toStoredCookie(cookie: Cookie): StoredCookie {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain ?? "",
    path: cookie.path ?? "/",
    secure: cookie.secure ?? false,
    httpOnly: cookie.httpOnly ?? false,
    sameSite: toStoredSameSite(cookie.sameSite),
    expirationDate: cookie.expirationDate,
    hostOnly: cookie.hostOnly,
    session: cookie.session ?? cookie.expirationDate === undefined
  };
}

function toCookiesSetDetails(cookie: StoredCookie): CookiesSetDetails {
  const host = cookie.domain.replace(/^\./, "");
  return {
    url: `${cookie.secure ? "https" : "http"}://${host}${cookie.path}`,
    name: cookie.name,
    value: cookie.value,
    domain: cookie.hostOnly ? undefined : cookie.domain,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    expirationDate: cookie.expirationDate,
    sameSite: toElectronSameSite(cookie.sameSite)
  };
}

function toStoredSameSite(value: Cookie["sameSite"]): StoredCookie["sameSite"] {
  if (value === "no_restriction") return "no_restriction";
  if (value === "lax") return "lax";
  if (value === "strict") return "strict";
  return "unspecified";
}

function toElectronSameSite(value: StoredCookie["sameSite"]): CookiesSetDetails["sameSite"] {
  if (value === "no_restriction") return "no_restriction";
  if (value === "lax") return "lax";
  if (value === "strict") return "strict";
  return "unspecified";
}

function isHttpUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function readString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Browser automation requires ${name}.`);
  return value;
}

function readNumber(value: unknown, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`Browser automation ${String(value)} is outside the supported range.`);
  }
  return value;
}

function isXiaohongshuDomain(domain: string | undefined): boolean {
  const host = domain?.replace(/^\./, "").toLowerCase() ?? "";
  return host === "xiaohongshu.com" || host.endsWith(".xiaohongshu.com");
}
