import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { globalConfigDir } from "../../config/paths.js";
import { FileConfigStore } from "../../config/store.js";
import { providerDefinition } from "../../ai/provider.js";
import { permissionPresentation } from "../../permission/presentation.js";
import {
  activeRun, isTerminalRunEvent, pendingPermission, queuedMessageIds, runtimeIsBusy, type AgentHostEvent, type AgentRuntimeUpdate, type InteractiveRuntimeSnapshot
} from "../../runtime/agentEvents.js";
import { isTransientHostError } from "../../runtime/host/validation.js";
import { isSessionWriterConflictError } from "../../runtime/SessionLease.js";
import { sharedCookieJar } from "../../tools/web/cookieJar.js";
import { redactSecrets } from "../../utils/redaction.js";
import { readGitChanges } from "../../git/changes.js";
import { readPullRequest } from "../../git/pullRequest.js";
import type { ModelProvider } from "../../config/schema.js";
import { DesktopAgentManager } from "../electron/main/DesktopAgentManager.js";
import { DesktopProjectService } from "../electron/main/DesktopProjectService.js";
import { DesktopSettingsTransaction } from "../electron/main/DesktopSettingsTransaction.js";
import { DesktopStateStore } from "../electron/main/DesktopStateStore.js";
import { hasContextStatus, shouldRefreshPlan } from "../renderer/src/app/desktopState.js";
import { formatContextUsage, resolveSessionContextUsage } from "../renderer/src/usagePresentation.js";
import type { SessionContextUsage } from "../../session/metadata.js";
import { createSessionId, type SessionEvent } from "../../session/recorder.js";
import type {
  DesktopBootstrap, DesktopModelConfigurationInput, DesktopSkillCatalogEntry, DesktopSkillSettings, DesktopToolCatalogEntry, DesktopWorkspaceSnapshot
} from "../protocol.js";
import { buildSessionTimeline } from "../renderer/src/sessionTimeline.js";
import { composerCatalog } from "./composerCatalog.js";
import { DeliveryRunner } from "./delivery.js";
import { BridgeDesktopApi } from "./desktopApi.js";
import { BridgeDraftStore } from "./draftStore.js";
import { highlightCode } from "./highlight.js";
import type { BridgeEnvironment } from "./isolation.js";
import { findTool, timelineItemDetail, timelineItemImages, timelineItemOutput } from "./itemDetail.js";
import type { BridgeOutbox } from "./outbox.js";
import { permissionDecision } from "./permissionDecision.js";
import { isRemoteProject, RemoteClientWindows } from "./remoteClient.js";
import {
  bridgeOperations, bridgeProtocolVersion, type BridgeFailure, type BridgeInput, type BridgeOperation, type BridgeProviderInput, type BridgeViewWindow
} from "./protocol.js";
import { BridgeSessionView } from "./sessionView.js";
import { DesktopConfigStore } from "../electron/main/DesktopConfigStore.js";
import { DesktopUserDataStore } from "../electron/main/DesktopUserDataStore.js";
import { BridgeUserDataStore } from "./storage.js";
import type { BridgeAttachment, BridgeRunState } from "./timelineRows.js";
import { turnTrace } from "./turnTrace.js";
import { readSessionCatalogRecord } from "../../session/catalog.js";
import { BridgeWindowPort } from "./windowPort.js";
import { PRIVACY_PREVIEW_PRESETS, previewPrivacyMask } from "../renderer/src/components/settings/privacyPreview.js";
import { providerAliasFor, providerCatalog } from "../renderer/src/providerCatalog.js";

type Handlers = { [Operation in BridgeOperation]: (input: BridgeInput<Operation>) => Promise<unknown> };

/** 只读取已收到的会话记录，本机与远程会话走同一份处理。 */
const remoteRecordOperations = new Set<BridgeOperation>(["item.detail", "item.widget", "item.images", "item.output", "turn.text", "change.read"]);
const attachmentLimitBytes = 50 * 1024 * 1024;
const settledReloadDelayMs = 260;
const runtimeStartupWaitMs = 20_000;

export class BridgeOperationError extends Error {
  constructor(readonly code: BridgeFailure["code"], message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

/** 把界面需要的少量操作接到现有桌面服务。业务规则、幂等和持久化都留在被调用的一侧。 */
export class BridgeService {
  private readonly views = new Map<string, BridgeSessionView>();
  /** 每个窗口正在看的会话。两个窗口可以看同一个会话，都离开后才停止推送。 */
  private readonly viewed = new Map<BridgeViewWindow, string>();
  private readonly snapshots = new Map<string, InteractiveRuntimeSnapshot>();
  private readonly reloadTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly titles = new Map<string, string>();
  /** 最近一次请求的上下文用量，只随当前打开的会话保留。 */
  private readonly budgets = new Map<string, SessionContextUsage>();
  /** 界面最近读到的模型目录，用来换算上下文容量。 */
  private readonly models = new Map<string, DesktopWorkspaceSnapshot["models"]>();
  private readonly delivery: DeliveryRunner;
  private readonly remote: RemoteClientWindows;
  private viewCounter = 0;
  private closed = false;

  private constructor(
    private readonly environment: BridgeEnvironment,
    private readonly state: DesktopStateStore,
    private readonly projects: DesktopProjectService,
    private readonly agents: DesktopAgentManager,
    private readonly settings: DesktopSettingsTransaction,
    private readonly drafts: BridgeDraftStore,
    private readonly outbox: BridgeOutbox,
    private readonly desktop: BridgeDesktopApi,
    private readonly window: BridgeWindowPort,
    private readonly appearance: { dark: boolean },
    private readonly requestShutdown: () => void
  ) {
    this.remote = new RemoteClientWindows({ outbox, device: () => this.desktop.remoteDevice(), nextView: () => ++this.viewCounter });
    this.delivery = new DeliveryRunner({
      file: path.join(environment.desktopRoot, "auto-delivery.json"),
      directory: async (projectId, sessionId) => await this.checkout(projectId, sessionId),
      exists: async (projectId, sessionId) => await this.projects.hasSession(projectId, sessionId),
      busy: async (projectId, sessionId) => await this.agents.sessionBusy(projectId, sessionId),
      send: async (projectId, sessionId, text, messageId) => await this.desktop.imports.withRuntimeAdmission(async () => {
        await this.settings.assertRuntimeReady();
        return await this.agents.sendWhenIdle(projectId, sessionId, text, messageId);
      }),
      changed: (projectId, sessionId) => {
        this.outbox.publish(`delivery:${viewKey(projectId, sessionId)}`, () => ({ type: "delivery", projectId, sessionId, delivery: this.delivery.view(projectId, sessionId) ?? null }));
      },
      notify: (projectId, sessionId, title, body) => {
        this.outbox.send({ type: "desktop", method: "notify", payload: { projectId, sessionId, title, body } });
      },
      report: (error) => { this.report(error); }
    });
  }

  static async create(environment: BridgeEnvironment, outbox: BridgeOutbox, hostEntry: string, requestShutdown: () => void): Promise<BridgeService> {
    const storage = environment.shared ? new DesktopUserDataStore(environment.desktopRoot) : new BridgeUserDataStore(environment.desktopRoot);
    await storage.initialize();
    const state = new DesktopStateStore(path.join(environment.desktopRoot, "desktop-state.json"));
    const drafts = new BridgeDraftStore(path.join(environment.desktopRoot, "drafts.json"));
    await Promise.all([state.load(), drafts.load()]);
    const configRoot = globalConfigDir();
    const configStore = environment.shared ? new DesktopConfigStore(configRoot) : new FileConfigStore(configRoot, { globalDir: configRoot });
    const projects = new DesktopProjectService(state, storage, configStore);
    // 恢复设置时就可能收到事件，那时服务还没建好，直接忽略。
    const created: { service?: BridgeService } = {};
    const window = new BridgeWindowPort((message) => outbox.send(message));
    const userDataRoot = environment.shared ? path.dirname(path.dirname(environment.desktopRoot)) : path.dirname(environment.desktopRoot);
    let browser: import("../electron/main/DesktopBrowserService.js").DesktopBrowserService | undefined;
    let browserHost: (() => import("electron").BaseWindow) | undefined;
    let automation: import("../../tools/browser.js").BrowserAutomationEndpoint | undefined;
    if (environment.shared) {
      const { installHelperMenu } = await import("./helperMenu.js");
      installHelperMenu(() => { outbox.send({ type: "desktop", method: "quitRequested", payload: null }); });
      const { BrowserEnvironmentStore } = await import("../browserEnvironments.js");
      const { DesktopBrowserService } = await import("../electron/main/DesktopBrowserService.js");
      const profiles = new BrowserEnvironmentStore(path.join(userDataRoot, "browser-environments.json"));
      await profiles.load();
      browserHost = (await import("./browserLive.js")).createBrowserHost();
      browser = new DesktopBrowserService(
        async () => await sharedCookieJar((await configStore.load()).web.cookies, path.join(environment.desktopRoot, "cookies.json")),
        () => created.service?.agents.assertNoRunningTasks("任务运行期间不能修改浏览器环境。"), undefined, profiles,
        (payload) => outbox.publish(`desktop:browserState:${payload.projectId}`, () => ({ type: "desktop", method: "browserState", payload })), browserHost
      );
      const { guardWebPermissions } = await import("../electron/main/webPermissions.js");
      guardWebPermissions((contents) => browser!.viewer(contents));
      const { saveBrowserDownloads } = await import("./browserDownloads.js");
      saveBrowserDownloads((contents) => browser!.downloadPolicy(contents), (payload) => { outbox.send({ type: "desktop", method: "browserDownload", payload }); });
      await browser.initializeBrowserEnvironments();
      const socket = path.join(environment.desktopRoot, "browser-control.sock");
      // macOS 限制本地套接字路径长度。超长主目录仍可使用原生浏览器和其他桌面功能。Windows 用命名管道，没有这个限制。
      if (process.platform === "win32" || Buffer.byteLength(socket) < 104) automation = await browser.startAutomationServer(socket);
      else console.warn("[Browser] 数据目录路径过长，未开启 Agent 浏览器自动化。");
      await browser.startRelay().catch((error: unknown) => console.warn("[BrowserRelay]", redactSecrets(String(error))));
    }
    const agents = new DesktopAgentManager(state, projects, configStore,
      (projectId, update, meta) => { created.service?.receive(projectId, update, meta?.sessionId); },
      async (url) => { await window.request("shell.external", { url }); }, undefined, undefined, automation, hostEntry, environment.shared ? "attach" : "start");
    const settings = new DesktopSettingsTransaction(state, agents);
    await settings.recoverAtStartup();
    const appearance = { dark: false };
    const desktop = await BridgeDesktopApi.create({
      shared: environment.shared === true,
      desktopRoot: environment.desktopRoot, userDataRoot, browser, browserHost, automation, version: (createRequire(import.meta.url)("../../../package.json") as { version: string }).version, configStore, state, projects, agents, settings, port: window,
      // 导入服务保存的是实际数据目录。隔离档案的数据目录与用户打开的项目路径不同。
      importProjects: async () => new Map(await Promise.all(state.projects().map(async (project) => {
        const root = storage instanceof BridgeUserDataStore ? storage.projectRoot(project) : project.path;
        return [await fs.realpath(root).catch(() => root), project.id] as const;
      }))),
      systemDark: () => appearance.dark,
      emit: (method, payload) => {
        // 终端输出、截图、导航事件、远程窗口和导入增量必须逐条送达；其余只是“有变化”或最新快照，积压时合并。
        // 正在看的会话跟着来源更新了，重新读取内容。
        if (method === "applicationImportsChanged") {
          for (const { projectId, sessionIds } of (payload as { projects: Array<{ projectId: string; sessionIds: string[] }> }).projects) {
            for (const sessionId of sessionIds) created.service?.reload(projectId, sessionId);
          }
        }
        if (method === "terminalEvent" || method === "appshotsEvent" || method === "computerNavigate" || method === "applicationImportsChanged" || method === "remoteClientWindow") {
          try {
            outbox.send({ type: "desktop", method, payload });
          } catch (error) {
            console.error("[bridge]", redactSecrets(error instanceof Error ? error.message : String(error)));
          }
          return outbox.drained();
        }
        outbox.publish(`desktop:${method}`, () => ({ type: "desktop", method, payload }));
      }
    });
    created.service = new BridgeService(environment, state, projects, agents, settings, drafts, outbox, desktop, window, appearance, requestShutdown);
    await created.service.delivery.load();
    return created.service;
  }

  async handle(operation: string, params: unknown): Promise<unknown> {
    if (!Object.hasOwn(bridgeOperations, operation)) throw new BridgeOperationError("unknown_operation", `未知操作：${operation}`);
    const name = operation as BridgeOperation;
    const parsed = bridgeOperations[name].safeParse(params ?? undefined);
    if (!parsed.success) throw new BridgeOperationError("invalid_request", parsed.error.issues[0]?.message ?? "请求参数无效。");
    const invoke = () => (this.handlers[name] as (input: unknown) => Promise<unknown>)(parsed.data);
    // 另一台电脑上的会话不经过本机的项目和运行时。
    if (isRemoteProject(parsed.data) && !remoteRecordOperations.has(name)) return await this.remote.handle(name, parsed.data);
    // 这些原生操作绕过桌面 IPC，仍需和导入互斥，避免任务启动或保存配置时发生自动同步。
    switch (name) {
      case "send": case "run.retry": case "run.edit": case "run.resume": case "message.version":
      case "provider.save": case "provider.remove":
        try {
          return await this.desktop.imports.withRuntimeAdmission(invoke);
        } finally {
          // 会话加载失败或恢复后，提示要跟着变。
          const { projectId } = parsed.data as { projectId?: string };
          for (const view of this.views.values()) if (view.projectId === projectId && view.loaded) this.publishView(view);
        }
      default:
        return await invoke();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const timer of this.reloadTimers.values()) clearTimeout(timer);
    this.reloadTimers.clear();
    this.views.clear();
    await this.delivery.close();
    this.window.close();
    this.remote.close();
    await this.drafts.flush().catch(() => undefined);
    await this.desktop.close();
    await this.agents.closeAll();
  }

  private readonly handlers: Handlers = {
    "hello": async ({ protocol }) => {
      if (protocol !== bridgeProtocolVersion) {
        throw new BridgeOperationError("protocol_mismatch", `界面协议 ${String(protocol)} 与后台协议 ${String(bridgeProtocolVersion)} 不一致，请重新安装 Beta。`);
      }
      return { protocol: bridgeProtocolVersion, pid: process.pid, node: process.version, agentDir: this.environment.agentDir, keychainService: this.environment.keychainService };
    },
    "ping": async () => ({ now: Date.now(), running: this.agents.hasRunningTasks() }),
    "shutdown": async () => { this.requestShutdown(); return {}; },
    "window.closed": async () => { this.desktop.pauseComputer?.(); return {}; },
    "tasks.pause": async () => { await this.agents.pauseTasks(true); return {}; },
    "worktree.read": async ({ projectId, sessionId }) => ({ status: await this.agents.sessionWorktree(projectId, sessionId) }),
    "desktop": async ({ method, args }) => {
      const value = await this.desktop.invoke(method, args.map(desktopArgument));
      this.rememberModels(value);
      // 合并或清理工作树后会话回到项目目录，打开着的会话要重读它所在的位置。
      if (method === "runtimeMutation" && String(args[1]).startsWith("worktree.")) {
        for (const view of this.views.values()) if (view.projectId === args[0]) this.reload(view.projectId, view.sessionId);
      }
      return { value };
    },
    "window.reply": async ({ id, result, error }) => { this.window.settle(id, result, error); return {}; },
    "window.appearance": async ({ dark }) => { this.appearance.dark = dark; return {}; },
    "bootstrap": async () => {
      const value = await this.desktop.invoke("bootstrap", []) as DesktopBootstrap;
      this.rememberModels(value.workspace);
      return { ...value, drafts: this.drafts.all() };
    },
    "session.open": async ({ projectId, sessionId, paged, window }) => await this.openSession(projectId, sessionId, paged === true, window),
    "session.close": async ({ projectId, sessionId, window }) => {
      if (this.viewed.get(window) === viewKey(projectId, sessionId)) this.viewed.delete(window);
      this.closeUnviewed();
      return {};
    },
    "session.handoff": async ({ path: directory }) => ({ project: await this.projects.createProject(directory) }),
    "session.resync": async ({ projectId, sessionId }) => {
      const view = this.requireView(projectId, sessionId);
      view.requireReset();
      this.publishView(view);
      return {};
    },
    "session.earlier": async ({ projectId, sessionId, target }) => {
      const view = this.requireView(projectId, sessionId);
      await view.revealEarlier(target, async (before) => await this.projects.readEarlierHistory(this.projects.requireProject(projectId), sessionId, before));
      if (this.views.get(viewKey(projectId, sessionId)) !== view) return {};
      this.publishView(view);
      return {};
    },
    "activity.summary": async ({ projectId, sessionId, anchor }) => {
      this.requireView(projectId, sessionId);
      return await this.agents.activitySummary(projectId, sessionId, anchor);
    },
    "item.detail": async ({ projectId, sessionId, itemId, turn, task, attemptId }) => present(timelineItemDetail(this.records(projectId, sessionId).turnsOf(task, turn, attemptId), itemId)),
    "item.widget": async ({ projectId, sessionId, itemId, turn, task, attemptId, dark }) => {
      const tool = present(findTool(this.records(projectId, sessionId).turnsOf(task, turn, attemptId), itemId));
      return present(await (await import("./embeds.js")).widgetPreview(tool, dark));
    },
    "render.pattern": async ({ code, dark }) => (await import("./embeds.js")).patternPreview(code, dark),
    "item.images": async ({ projectId, sessionId, itemId, turn, task, attemptId }) => ({ images: present(timelineItemImages(this.records(projectId, sessionId).turnsOf(task, turn, attemptId), itemId)) }),
    "item.output": async ({ projectId, sessionId, itemId, turn, task, attemptId }) => ({ text: present(timelineItemOutput(this.records(projectId, sessionId).turnsOf(task, turn, attemptId), itemId)) }),
    "task.read": async ({ projectId, sessionId, taskRunId, attemptId, name, revision, summary }) => {
      const { transcript, tool } = this.requireView(projectId, sessionId).task(taskRunId, attemptId,
        async (id, options) => await this.agents.taskInspection(projectId, sessionId, id, options));
      const view = await transcript.read(tool, name, sessionId, summary);
      // 轮询大多没有变化，只回指纹，不重发整份记录。
      const current = createHash("sha1").update(JSON.stringify(view)).digest("hex");
      return current === revision ? { revision: current } : { revision: current, view };
    },
    "turn.text": async ({ projectId, sessionId, turn, side, format }) => ({ text: present(this.records(projectId, sessionId).text(turn, side, format)) }),
    "change.read": async ({ projectId, sessionId, path, revision, offset }) => this.records(projectId, sessionId).changes().read(path, revision, offset),
    "turn.trace": async ({ projectId, sessionId, turn }) => {
      const shown = present(this.requireView(projectId, sessionId).turn(turn));
      const stored = buildSessionTimeline(await this.desktop.invoke("readSessionTrace", [projectId, sessionId]) as SessionEvent[], [])
        .find((item) => shown.assistantMessageId ? item.assistantMessageId === shown.assistantMessageId : shown.userMessageId !== undefined && item.userMessageId === shown.userMessageId);
      if (!stored) throw new BridgeOperationError("failed", "此消息已切换版本或无法读取，请关闭后重新打开。");
      return turnTrace(stored);
    },
    "message.version": async ({ projectId, sessionId, messageId, direction }) => {
      const view = this.requireView(projectId, sessionId);
      await this.settings.assertRuntimeReady();
      if (view.rewriting || this.views.get(viewKey(projectId, sessionId)) !== view) {
        throw new BridgeOperationError("failed", "当前会话已切换或正在改写。");
      }
      // 版本切换会改变后续历史。只下发新的时间线帧，不把整份会话回传到窗口。
      await this.agents.switchMessageVersion(projectId, sessionId, messageId, direction);
      if (this.views.get(viewKey(projectId, sessionId)) === view) await this.load(view);
      return {};
    },
    "message.react": async ({ projectId, sessionId, messageId, emoji, remove }) => {
      const view = this.requireView(projectId, sessionId);
      view.setReactions(messageId, await this.agents.messageReact(projectId, sessionId, messageId, emoji, remove));
      this.publishView(view);
      return {};
    },
    "privacy.preview": async ({ text }) => ({ samples: PRIVACY_PREVIEW_PRESETS, tokens: previewPrivacyMask(text).tokens }),
    "render.diagram": async input => (await import("./diagram.js")).renderDiagram(input),
    "highlight": async ({ code, language, path: file }) => await highlightCode(code, language, file),
    "send": async ({ projectId, sessionId, text, attachments, messageId, delivery, expectedRunId, memory, capabilities, fastMode, isolated, window, promptContext }) => {
      if (delivery === "steer" && !expectedRunId) throw new BridgeOperationError("invalid_request", "插话需要指明目标回合。");
      await this.settings.assertRuntimeReady();
      try {
        const target = sessionId ?? (isolated ? await this.agents.worktreeDraft(projectId) : createSessionId());
        return await this.agents.sendPrompt(projectId, target, text, attachments, delivery, memory, messageId,
          promptContext, capabilities, fastMode, delivery === "steer" ? expectedRunId : undefined, window === "quick");
      } catch (error) {
        // 连接在提交途中断开时 Host 可能已经收下。先按事实核对，仍无法判断就如实告诉界面。
        if (!isTransientHostError(error)) throw error;
        const outcome = await this.verifySend(projectId, sessionId, messageId).catch(() => undefined);
        if (outcome?.state === "accepted") return { sessionId: outcome.sessionId, runId: outcome.runId ?? "", messageId };
        throw new BridgeOperationError("outcome_unknown", "与后台的连接中断，暂时无法确认这条消息是否送达。", { cause: error });
      }
    },
    "send.verify": async ({ projectId, sessionId, messageId }) => await this.verifySend(projectId, sessionId, messageId),
    "run.stop": async ({ projectId, sessionId, runId }) => {
      const current = activeRun(this.snapshots.get(viewKey(projectId, sessionId)));
      if (current && current.runId !== runId) throw new BridgeOperationError("failed", "这一轮已经结束，停止请求未发送。");
      await this.agents.cancelRun(projectId, runId);
      return {};
    },
    "run.resume": async ({ projectId, sessionId }) => {
      await this.settings.assertRuntimeReady();
      const receipt = await this.agents.resumeInterruptedTurn(projectId, sessionId, this.viewedOnlyByQuick(projectId, sessionId));
      if (!receipt) throw new BridgeOperationError("failed", "没有可以继续的任务。");
      return receipt;
    },
    "run.retry": async ({ projectId, sessionId, messageId, requestKey, fastMode }) => {
      await this.settings.assertRuntimeReady();
      return await this.rewrite(projectId, sessionId, messageId, "retry", undefined,
        async (source) => await this.agents.retryPrompt(projectId, sessionId, messageId, source.text, source.attachments, requestKey, this.viewedOnlyByQuick(projectId, sessionId), fastMode));
    },
    "run.edit": async ({ projectId, sessionId, messageId, text, attachments, requestKey, capabilities, fastMode }) => {
      await this.settings.assertRuntimeReady();
      return await this.rewrite(projectId, sessionId, messageId, "edit", text,
        async () => await this.agents.editPrompt(projectId, sessionId, messageId, text, attachments, requestKey, this.viewedOnlyByQuick(projectId, sessionId), capabilities, fastMode));
    },
    "permission.resolve": async ({ projectId, sessionId, requestId, ...decision }) => {
      const pending = pendingPermission(this.snapshots.get(viewKey(projectId, sessionId)));
      if (pending && pending.requestId !== requestId) throw new BridgeOperationError("failed", "这个授权请求已经处理过。");
      await this.agents.resolvePermission(projectId, requestId, permissionDecision(decision, pending?.request));
      return {};
    },
    "question.answer": async ({ projectId, sessionId, runId, toolCallId, response }) => {
      await this.agents.answerUserInput(projectId, sessionId, runId, toolCallId, response);
      return {};
    },
    "composer.catalog": async ({ projectId }) => {
      const [tools, catalog, settings] = await Promise.all([
        this.desktop.invoke("toolCatalog", [projectId]), this.desktop.invoke("skillCatalog", [projectId]), this.desktop.invoke("skillSettings", [projectId])
      ]) as [DesktopToolCatalogEntry[], { skills: DesktopSkillCatalogEntry[] }, DesktopSkillSettings];
      return composerCatalog(tools, catalog.skills, settings);
    },
    "git.changes": async ({ projectId, sessionId }) => ({ changes: await readGitChanges(await this.checkout(projectId, sessionId)) }),
    "git.pull": async ({ projectId, sessionId }) => await readPullRequest(await this.checkout(projectId, sessionId)),
    "delivery.read": async ({ projectId, sessionId }) => ({ delivery: this.delivery.view(projectId, sessionId) }),
    "delivery.start": async ({ projectId, sessionId, options }) => { await this.delivery.start(projectId, sessionId, options); return {}; },
    "delivery.update": async ({ projectId, sessionId, options }) => { await this.delivery.update(projectId, sessionId, options); return {}; },
    "delivery.stop": async ({ projectId, sessionId }) => { await this.delivery.stop(projectId, sessionId); return {}; },
    "attachment.add": async ({ projectId, path: source, name, consume }) => await this.addAttachment(projectId, source, name, consume === true),
    "attachment.thumbnail": async ({ projectId, path: source }) => ({
      image: await this.thumbnail(projectId, source)
    }),
    "draft.save": async ({ key, draft }) => { this.drafts.set(key, draft); return {}; },
    "remote.connect": async ({ window, link }) => { await this.remote.connect(window, link); return {}; },
    "remote.disconnect": async ({ window }) => { this.remote.disconnect(window); return {}; },
    "remote.request": async ({ window, input }) => await this.remote.window(window).request(input),
    "remote.screen": async ({ window, requests }) => { this.remote.window(window).screen(requests); return {}; },
    "remote.page": async () => ({ document: await (await import("./embeds.js")).remoteScreenDocument() }),
    "provider.list": async ({ projectId }) => {
      const workspace = await this.agents.workspaceSnapshot(projectId, false);
      this.rememberModels(workspace);
      return {
        presets: providerPresets,
        providers: workspace.connections.map(({ providerAlias, providerType, displayName, baseUrl, hasCredential, requiresApiKey, credentialSource }) => ({
          providerAlias, providerType, displayName, baseUrl, hasCredential, requiresApiKey, credentialSource,
          models: workspace.models.filter((model) => model.provider === providerAlias).map((model) => ({ alias: model.alias, model: model.model, label: model.displayName }))
        }))
      };
    },
    "provider.test": async ({ projectId, provider }) => {
      const { ok, message, latencyMs } = await this.agents.testModelConfiguration(projectId, modelConfiguration(provider));
      return { ok, message: redactSecrets(message), latencyMs };
    },
    "provider.save": async ({ projectId, provider }) => await this.saveProvider(projectId, provider),
    "provider.remove": async ({ projectId, providerAlias }) => {
      await this.waitForRuntimeStartup(projectId);
      const revisions = await this.settings.snapshot(projectId);
      return await this.commitModels(projectId, {
        expectedPreferenceRevision: revisions.preferenceRevision, expectedConfigRevision: revisions.configRevision,
        models: { upserts: [], removeAliases: [], removeProviderAliases: [providerAlias] }
      });
    }
  };

  private receive(projectId: string, update: AgentRuntimeUpdate, metaSessionId?: string): void {
    if (this.closed) return;
    const event = update.event;
    this.desktop.presence.observe(projectId, event);
    const sessionId = event?.sessionId ?? metaSessionId ?? update.snapshot.info.sessionId;
    if (event?.type === "recipe.ready" && event.sessionId) {
      this.outbox.send({ type: "desktop", method: "recipeReady", payload: { projectId, sessionId: event.sessionId, ...event.recipe } });
    } else if (event?.type === "skill_extraction.updated" && event.sessionId) {
      this.outbox.send({ type: "desktop", method: "skillExtraction", payload: { projectId, sessionId: event.sessionId, runId: event.runId, stage: event.stage, skillName: event.skillName, skillDescription: event.skillDescription, updated: event.updated } });
    }
    if (event?.type === "memory.extraction_failing") {
      this.outbox.send({ type: "desktop", method: "memoryExtractionFailing", payload: event.failure });
    }
    if (sessionId && isTerminalRunEvent(event)) {
      // 停止或失败的任务也要交还电脑控制，别的会话才能接着用。
      this.desktop.releaseComputer?.(sessionId);
      if (event.type === "run.completed") this.desktop.briefThread?.(sessionId);
    }
    if (event) this.notify(projectId, sessionId, event);
    if (event) this.delivery.receive(projectId, sessionId, event);
    const key = viewKey(projectId, sessionId);
    const before = this.snapshots.get(key);
    this.snapshots.set(key, update.snapshot);
    const view = this.views.get(key);
    if (view) {
      if (event) view.receive(event);
      if (shouldRefreshPlan(event)) {
        this.outbox.publish(`plan:${key}`, () => ({ type: "plan", projectId, sessionId }));
      }
      if (event && hasContextStatus(event)) this.budgets.set(key, event.context.budget);
      this.publishView(view);
    }
    if (!event ? update.snapshot.state.kind !== before?.state.kind : changesSidebar(event)) this.publishSidebar(projectId);
    const settled = event ? isTerminalRunEvent(event) || event.type === "compact.completed" || event.type === "compact.failed"
      : update.snapshot.state.kind === "idle" && before !== undefined && before.state.kind !== "idle";
    if (view && (settled || update.resync && update.snapshot.state.kind !== "idle")) this.scheduleReload(projectId, sessionId);
    if (event && isTerminalRunEvent(event) && !view) this.snapshots.delete(key);
  }

  /** 会话实际执行的检出目录。 */
  private async checkout(projectId: string, sessionId: string | undefined): Promise<string> {
    return (await this.projects.checkout(projectId, sessionId)).path;
  }

  /** 是否真的弹出由界面按窗口是否在前台决定。 */
  private notify(projectId: string, sessionId: string | undefined, event: AgentHostEvent): void {
    const send = (title: string, body: string): void => {
      if (!this.closed) this.outbox.send({ type: "desktop", method: "notify", payload: { projectId, sessionId, title, body } });
    };
    if (event.type === "permission.requested") {
      const body = `${permissionPresentation(event.request).title} · ${event.request.tool}`;
      // 项目里的事由界面按项目提醒，点开就能处理；这里再发一次就重复了。
      void this.isProjectWork(projectId, sessionId).then((work) => { if (!work) send("Biny 等待权限", body); });
    } else if ((event.type === "run.completed" || event.type === "run.blocked") && event.notification) {
      const body = event.notification;
      void Promise.all([this.desktop.personal.isQuiet(projectId), this.isProjectWork(projectId, sessionId)])
        .then((silent) => { if (!silent.includes(true)) send("Biny", body); });
    }
  }

  private async isProjectWork(projectId: string, sessionId: string | undefined): Promise<boolean> {
    if (!sessionId) return false;
    try {
      const root = await this.projects.dataRoot(this.projects.requireProject(projectId));
      return (await readSessionCatalogRecord(root, sessionId))?.background?.kind === "work";
    } catch {
      return false;
    }
  }

  private async openSession(projectId: string, sessionId: string, paged: boolean, window: BridgeViewWindow): Promise<unknown> {
    const key = viewKey(projectId, sessionId);
    if (window === "main" && this.state.activeProjectId() !== projectId) this.agents.activateProject(projectId);
    this.viewed.set(window, key);
    this.closeUnviewed();
    const shared = this.views.get(key);
    if (shared?.loaded && [...this.viewed].some(([other, viewed]) => other !== window && viewed === key)) {
      // 另一个窗口正看着同一个会话：沿用它的视图，只重发一次完整时间线。
      if (window === "main") await this.state.commitSelection(projectId, sessionId, "chat");
      shared.requireReset();
      this.publishView(shared);
      return { view: shared.view, title: shared.current?.session.title };
    }
    this.closeView(key);
    const view = new BridgeSessionView(projectId, sessionId, ++this.viewCounter, paged);
    this.views.set(key, view);
    try {
      if (window === "main" && (this.state.activeProjectId() !== projectId || this.state.selectedSessionId(projectId) !== sessionId ||
          this.state.activeView() !== "chat")) {
        await this.state.commitSelection(projectId, sessionId, "chat");
      }
      await this.load(view);
    } catch (error) {
      if (this.views.get(key) === view) this.closeView(key);
      throw error;
    }
    return { view: view.view, title: view.current?.session.title };
  }

  /** 读取期间若有回合结束，落盘可能晚于事件，重读一次拿到终态。 */
  private async load(view: BridgeSessionView): Promise<void> {
    const key = viewKey(view.projectId, view.sessionId);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      view.beginLoad();
      const before = this.snapshots.get(key);
      const [document, checkout] = await Promise.all([
        this.agents.openSession(view.projectId, view.sessionId),
        this.projects.checkout(view.projectId, view.sessionId).catch(() => undefined)
      ]).catch((error: unknown) => {
        view.abortLoad();
        throw error;
      });
      if (this.views.get(key) !== view) return;
      view.checkout = checkout?.path === checkout?.project.path ? undefined : checkout?.path;
      // 读取期间到达的状态更新。后台没有加载这个会话时，也不能留着以前的运行状态。
      if (this.snapshots.get(key) === before) {
        if (document.runtimeSnapshot) this.snapshots.set(key, document.runtimeSnapshot);
        else this.snapshots.delete(key);
      }
      this.titles.set(key, document.session.title);
      const complete = view.completeLoad(document);
      this.publishView(view);
      if (complete) return;
      await new Promise((resolve) => setTimeout(resolve, settledReloadDelayMs));
      if (this.views.get(key) !== view) return;
    }
  }

  private reload(projectId: string, sessionId: string): void {
    const view = this.views.get(viewKey(projectId, sessionId));
    if (!view) return;
    void this.load(view).catch((error: unknown) => { this.report(error); });
  }

  private scheduleReload(projectId: string, sessionId: string): void {
    const key = viewKey(projectId, sessionId);
    clearTimeout(this.reloadTimers.get(key));
    this.reloadTimers.set(key, setTimeout(() => {
      this.reloadTimers.delete(key);
      this.reload(projectId, sessionId);
      this.publishSidebar(projectId);
    }, settledReloadDelayMs));
  }

  /** 只有快速对话在看的会话继续执行时，不改变主窗口选中的会话。 */
  private viewedOnlyByQuick(projectId: string, sessionId: string): boolean {
    const key = viewKey(projectId, sessionId);
    return this.viewed.get("quick") === key && this.viewed.get("main") !== key;
  }

  private closeUnviewed(): void {
    const viewed = new Set(this.viewed.values());
    for (const key of [...this.views.keys()]) if (!viewed.has(key)) this.closeView(key);
  }

  private closeView(key: string): void {
    if (!this.views.delete(key)) return;
    clearTimeout(this.reloadTimers.get(key));
    this.reloadTimers.delete(key);
    this.titles.delete(key);
    this.budgets.delete(key);
    this.outbox.discard(`timeline:${key}`);
    this.outbox.discard(`session:${key}`);
    this.outbox.discard(`plan:${key}`);
  }

  /** 会话里可供查看的记录，来自本机或另一台电脑。 */
  private records(projectId: string, sessionId: string): Pick<BridgeSessionView, "turnsOf" | "text" | "changes"> {
    return isRemoteProject({ projectId }) ? this.remote.session(projectId, sessionId) : this.requireView(projectId, sessionId);
  }

  private requireView(projectId: string, sessionId: string): BridgeSessionView {
    const view = this.views.get(viewKey(projectId, sessionId));
    if (!view?.loaded) throw new BridgeOperationError("failed", "会话尚未打开。");
    return view;
  }

  private publishView(view: BridgeSessionView): void {
    const key = viewKey(view.projectId, view.sessionId);
    // 先给会话状态：正文里的文件和图片要按会话所在的目录解析。
    this.outbox.publish(`session:${key}`, () => view.loaded ? this.sessionState(view, key) : undefined);
    this.outbox.publish(`timeline:${key}`, () => {
      const readOnly = this.agents.sessionIssue(view.projectId, view.sessionId).writerConflict !== undefined;
      const recovery = view.current?.recovery;
      const resumable = recovery?.canContinue && !recovery.paused && !readOnly && !view.rewriting && !runtimeIsBusy(this.snapshots.get(key)) && !this.usesExternalAgent(view, key);
      return view.frame({ run: this.runState(key), readOnly, resume: resumable ? recovery.message : undefined }, queuedMessageIds(this.snapshots.get(key)));
    });
  }

  /** 先把画面改成进行中再提交；提交失败时恢复原样。 */
  private async rewrite<Receipt extends { runId: string; messageId: string }>(
    projectId: string, sessionId: string, messageId: string, mode: "retry" | "edit", user: string | undefined,
    submit: (source: { text: string; attachments: BridgeAttachment[] }) => Promise<Receipt>
  ): Promise<Receipt> {
    const view = this.requireView(projectId, sessionId);
    const source = view.beginRewrite(messageId, mode, user);
    if (!source) throw new BridgeOperationError("failed", "找不到要重新生成的消息。");
    this.publishView(view);
    let receipt: Receipt | undefined;
    try {
      receipt = await submit(source);
      return receipt;
    } finally {
      view.settleRewrite(receipt);
      if (this.views.get(viewKey(projectId, sessionId)) === view) this.publishView(view);
    }
  }

  private usesExternalAgent(view: BridgeSessionView, key: string): boolean {
    return this.snapshots.get(key)?.info.provider === "acp"
      || view.current?.events.some((event) => event.type === "message_metadata" && typeof event.metadata.acpProvider === "string") === true;
  }

  private rememberModels(value: unknown): void {
    const resolved = extractProjectModels(value);
    if (!resolved) return;
    this.models.set(resolved.projectId, resolved.models);
    // selectProject/设置保存常与 session.open 并发或滞后完成，拿到模型目录后重算当前会话的上下文容量。
    for (const [key, view] of this.views) {
      if (view.projectId === resolved.projectId && view.loaded) {
        this.outbox.publish(`session:${key}`, () => this.views.get(key) === view && view.loaded ? this.sessionState(view, key) : undefined);
      }
    }
  }

  private runState(key: string): BridgeRunState | undefined {
    const snapshot = this.snapshots.get(key);
    const run = activeRun(snapshot);
    return run && { runId: run.runId, messageId: run.messageId, permission: pendingPermission(snapshot) };
  }

  private sessionState(view: BridgeSessionView, key: string): unknown {
    const snapshot = this.snapshots.get(key);
    const run = activeRun(snapshot);
    const document = view.current;
    const { writerConflict, runtimeError } = this.agents.sessionIssue(view.projectId, view.sessionId);
    const next = {
      changes: view.changes().summaries,
      type: "session", projectId: view.projectId, sessionId: view.sessionId, view: view.view, title: this.titles.get(key),
      busy: run !== undefined || pendingPermission(snapshot) !== undefined, runId: run?.runId ?? pendingPermission(snapshot)?.runId, runStatus: run?.status,
      compacting: snapshot?.state.kind === "maintenance" && snapshot.state.operation === "compact",
      queued: snapshot?.queuedMessages?.filter((message) => !message.answered).map(({ messageId, content, attachmentCount }) => ({ messageId, text: content, attachments: attachmentCount })),
      processes: snapshot?.backgroundProcesses, resources: snapshot?.resourceReadiness?.state, resourceRevision: snapshot?.resourceReadiness?.revision,
      model: snapshot?.info.modelLabel,
      externalAgent: this.usesExternalAgent(view, key), rewriting: view.rewriting || undefined, reactions: view.reactions(), memories: view.memories(), limits: document?.limits,
      usage: formatContextUsage(resolveSessionContextUsage({
        sessionId: view.sessionId, document, runtimeInfo: snapshot?.info, models: this.models.get(view.projectId) ?? [], liveBudget: this.budgets.get(key)
      })),
      recovery: runtimeIsBusy(snapshot) ? undefined : document?.recovery,
      conflict: writerConflict,
      runtimeError: runtimeError && { ...runtimeError, message: redactSecrets(runtimeError.message) },
      checkout: view.checkout
    };
    return view.changedState(JSON.stringify(next)) ? next : undefined;
  }

  /** 只通知目录有变化，界面按已加载的范围自行重读。 */
  private publishSidebar(projectId: string): void {
    this.outbox.publish(`sidebar:${projectId}`, () => ({ type: "sidebar", projectId }));
  }

  private async verifySend(projectId: string, sessionId: string | undefined, messageId: string): Promise<{ state: "accepted" | "absent"; sessionId?: string; runId?: string }> {
    for (const [key, snapshot] of this.snapshots) {
      if (!key.startsWith(`${projectId}\0`)) continue;
      const run = activeRun(snapshot);
      if (run?.messageId === messageId || snapshot.queuedMessages?.some((message) => message.messageId === messageId)) {
        return { state: "accepted", sessionId: snapshot.info.sessionId, runId: run?.runId };
      }
    }
    // 新会话的回执丢失时不知道会话编号，从最近更新的会话里找这条消息。
    const candidates = sessionId === undefined
      ? (await this.agents.listSessionTreePage(projectId, { limit: 5 })).sessions.map((session) => session.id)
      : [sessionId];
    for (const candidate of candidates) {
      if (this.views.get(viewKey(projectId, candidate))?.hasUserMessage(messageId)
        || await this.projects.hasUserMessage(projectId, candidate, messageId)) return { state: "accepted", sessionId: candidate };
    }
    return { state: "absent" };
  }

  private async addAttachment(projectId: string, source: string, name: string | undefined, consume: boolean): Promise<unknown> {
    const project = this.projects.requireProject(projectId);
    if (!path.isAbsolute(source)) throw new BridgeOperationError("invalid_request", "附件需要绝对路径。");
    const stat = await fs.stat(source);
    if (!stat.isFile()) throw new BridgeOperationError("invalid_request", "只能添加文件，不能添加文件夹。");
    if (stat.size > attachmentLimitBytes) throw new BridgeOperationError("invalid_request", "附件不能超过 50 MB。");
    const bytes = await fs.readFile(source);
    const fileName = name ?? path.basename(source);
    const saved = await this.projects.saveAttachment(project, fileName, mimeTypeFor(fileName), bytes);
    if (consume) await fs.rm(source, { force: true });
    return saved;
  }

  private async thumbnail(projectId: string, source: string): Promise<string | undefined> {
    const file = this.projects.workspaceFile(this.projects.requireProject(projectId), source);
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > attachmentLimitBytes) return undefined;
    const { default: sharp } = await import("sharp");
    return (await sharp(file).rotate().resize(320, 320, { fit: "inside", withoutEnlargement: true }).png().toBuffer()).toString("base64");
  }

  private async saveProvider(projectId: string, provider: BridgeProviderInput): Promise<unknown> {
    await this.waitForRuntimeStartup(projectId);
    const revisions = await this.settings.snapshot(projectId);
    const { apiKey, ...configuration } = modelConfiguration(provider);
    const handle = apiKey === undefined ? undefined
      : this.agents.stageSettingsCredential(apiKey, { projectId, purpose: "model", providerAlias: provider.providerAlias }).handle;
    return await this.commitModels(projectId, {
      expectedPreferenceRevision: revisions.preferenceRevision, expectedConfigRevision: revisions.configRevision,
      models: { upserts: [{ ...configuration, apiKeyHandle: handle, makeDefault: true }], removeAliases: [] }
    });
  }

  /** 刚打开项目时 Host 处于启动维护状态，共享设置会被当作“任务运行中”拒绝。只等维护结束，不等真正的回合。 */
  private async waitForRuntimeStartup(projectId: string): Promise<void> {
    // Host 启动失败不妨碍保存设置：缺模型正是首次启动失败的常见原因。
    await this.agents.connectRuntime(projectId).catch(() => undefined);
    const deadline = Date.now() + runtimeStartupWaitMs;
    while (this.agents.hasRunningTasks() && Date.now() < deadline
      && ![...this.snapshots.values()].some((snapshot) => activeRun(snapshot))) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  private async commitModels(projectId: string, input: Parameters<DesktopSettingsTransaction["save"]>[1]): Promise<DesktopWorkspaceSnapshot> {
    const result = await this.settings.save(projectId, input);
    if (result.status !== "committed") {
      const message = "message" in result ? result.message : undefined;
      throw new BridgeOperationError("failed", redactSecrets(message ?? "设置已被其他窗口修改，请重新打开设置后再试。"));
    }
    // 缺模型时 Host 会启动失败并记住错误，配置就绪后重试一次，避免界面继续显示旧错误。
    const workspace = await this.agents.workspaceSnapshot(projectId, false);
    const next = workspace.runtimeError ? (await this.agents.retryRuntime(projectId)).workspace : workspace;
    this.rememberModels(next);
    return next;
  }

  report(error: unknown): void {
    console.error("[bridge]", redactSecrets(error instanceof Error ? error.message : String(error)));
  }
}

function present<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new BridgeOperationError("failed", "这条记录已不在当前会话中。");
  return value;
}

export function extractProjectModels(value: unknown): { projectId: string; models: DesktopWorkspaceSnapshot["models"] } | undefined {
  const candidate = value as {
    project?: { id?: string };
    models?: DesktopWorkspaceSnapshot["models"] | { configured?: DesktopWorkspaceSnapshot["models"] };
    workspace?: Partial<DesktopWorkspaceSnapshot>;
    snapshot?: { projectId?: string; models?: { configured?: DesktopWorkspaceSnapshot["models"] } };
  } | undefined;
  if (!candidate || typeof candidate !== "object") return undefined;
  if (candidate.workspace) return extractProjectModels(candidate.workspace);
  const projectId = candidate.project?.id ?? candidate.snapshot?.projectId;
  const models = Array.isArray(candidate.models)
    ? candidate.models
    : candidate.snapshot?.models?.configured;
  return projectId && models ? { projectId, models } : undefined;
}

export function bridgeFailure(error: unknown): BridgeFailure {
  const message = redactSecrets(error instanceof Error ? error.message : String(error));
  if (error instanceof BridgeOperationError) return { code: error.code, message };
  if (isSessionWriterConflictError(error)) return { code: "writer_conflict", message };
  // 本地引用的目标已经不在了，见 LocalReferenceUnavailableError。
  if (error instanceof Error && "code" in error && error.code === "not_found") return { code: "not_found", message };
  return { code: "failed", message };
}

/** JSON 没有 undefined，界面用 null 表示省略的参数；确实需要 null 和字节时用带 $ 的标记。递归处理嵌套对象以兼容 Go 的 nil 切片。 */
function desktopArgument(value: unknown): unknown {
  if (value === null) return undefined;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => (item === null ? null : desktopArgument(item)));
  if ("$null" in value) return null;
  if ("$bytes" in value) return new Uint8Array(Buffer.from(String(value.$bytes), "base64"));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const converted = desktopArgument(item);
    if (converted !== undefined) out[key] = converted;
  }
  return out;
}

function viewKey(projectId: string, sessionId: string): string {
  return `${projectId}\0${sessionId}`;
}

function changesSidebar(event: AgentHostEvent): boolean {
  return event.type === "message.user" || event.type === "run.started" || event.type === "permission.requested"
    || event.type === "permission.resolved" || event.type === "session.title" || isTerminalRunEvent(event);
}

/** 与现版设置页同一份目录。账号登录和 ACP 需要额外授权流程，首版不提供。 */
const providerPresets = providerCatalog.filter((item) => item.connectionMode === "api").map((item) => ({
  type: item.value, label: item.label, description: item.description, baseUrl: item.baseUrl, protocol: item.protocol,
  alias: item.baseUrl ? providerAliasFor(item, item.baseUrl) : "", requiresApiKey: item.requiresApiKey, model: item.models[0]?.id ?? ""
}));

function modelConfiguration(provider: BridgeProviderInput): DesktopModelConfigurationInput {
  const type = provider.providerType as ModelProvider;
  const definition = providerDefinition(type);
  return {
    alias: `${provider.providerAlias}/${provider.model}`.toLowerCase(), displayName: provider.displayName || provider.model,
    providerAlias: provider.providerAlias, providerType: type, protocol: provider.protocol, model: provider.model, baseUrl: provider.baseUrl,
    apiKey: provider.apiKey?.trim() || undefined,
    requiresApiKey: definition.requiresApiKey && !(type === "openai-compatible" && !provider.apiKey), supportsTools: true
  };
}

const mimeTypes: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".pdf": "application/pdf", ".json": "application/json", ".md": "text/markdown", ".txt": "text/plain", ".csv": "text/csv", ".html": "text/html"
};

function mimeTypeFor(name: string): string {
  return mimeTypes[path.extname(name).toLowerCase()] ?? "application/octet-stream";
}
