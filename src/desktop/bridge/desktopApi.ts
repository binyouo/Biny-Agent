import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { createActivityMemoryPipeline, matchActivityProject } from "../../activity/memoryPipeline.js";
import { focusedWindowProbePath, getActivityPermissions, inputMonitorPath, isolatedCapture } from "./activity.js";
import { computerDesktopEndpoint } from "../../computer/desktopActivity.js";
import { globalAgentDir } from "../../config/paths.js";
import type { FileConfigStore } from "../../config/store.js";
import type { ApplicationImportSnapshot } from "../../imports/types.js";
import { ApplicationImportService } from "../../imports/service.js";
import { LocalEmbeddingManager } from "../../llm/embedding/LocalEmbeddingRuntime.js";
import { RemoteAccess } from "../../remote/access.js";
import { RemoteHostService } from "../../remoteHosts/service.js";
import { createRemoteHostStore, createSshExecutor, readRemoteWorkspaceBinding } from "../../remoteHosts/workspace.js";
import type { BrowserAutomationEndpoint } from "../../tools/browser.js";
import { redactSecrets } from "../../utils/redaction.js";
import { AppearancePreviewCoordinator } from "../appearanceCoordinator.js";
import { ActivityRecorderService } from "../electron/main/ActivityRecorderService.js";
import type { DesktopAgentManager } from "../electron/main/DesktopAgentManager.js";
import { DesktopApplicationImports } from "../electron/main/DesktopApplicationImports.js";
import { DesktopCommandService } from "../electron/main/DesktopCommandService.js";
import { DesktopMcpService } from "../electron/main/DesktopMcpService.js";
import { DesktopPersonalOverview } from "../electron/main/DesktopPersonalOverview.js";
import { DesktopPersonalService, personalAssistantTitle } from "../electron/main/DesktopPersonalService.js";
import { DesktopPreviewService } from "../electron/main/DesktopPreviewService.js";
import { DesktopRemoteClientService } from "../electron/main/DesktopRemoteClientService.js";
import { describePermission } from "./activityRows.js";
import { pairingCode } from "./pairingCode.js";
import { PersonalPresenceService } from "./personalPresence.js";
import { projectPreferencesSchema } from "../../runtime/projectPreferences.js";
import { ProjectHandoffInbox, writeHandoffProjects } from "../../runtime/projectHandoff.js";
import { DesktopProjectWork } from "../electron/main/DesktopProjectWork.js";
import { readProjectMain } from "../../runtime/projectMain.js";
import { DesktopRemoteStore } from "../electron/main/DesktopRemoteStore.js";
import { electronSafeStorageCipher } from "../electron/main/DesktopSafeStorageCredentialStore.js";
import type { DesktopProjectService } from "../electron/main/DesktopProjectService.js";
import type { DesktopSettingsTransaction } from "../electron/main/DesktopSettingsTransaction.js";
import { DesktopSkillService } from "../electron/main/DesktopSkillService.js";
import type { DesktopStateStore } from "../electron/main/DesktopStateStore.js";
import { DesktopTerminalManager } from "../electron/main/DesktopTerminalManager.js";
import { DesktopThreadBriefService } from "../electron/main/DesktopThreadBriefService.js";
import { attachmentSchema, registerDesktopIpc } from "../electron/main/ipc.js";
import { StaticPreviewServer } from "../electron/main/StaticPreviewServer.js";
import type { DesktopBootstrap } from "../protocol.js";
import { windowCaptureOptionsSchema } from "../windowCaptureOptions.js";
import type { RemoteDeviceInfo, RemoteHostProvider } from "../../remote/api.js";
import { bridgeDesktopIpc as desktopIpc, type NativeNotification } from "./nativeIpc.js";
import { createBridgeShell, type BridgeWindowPort, type DesktopHandler } from "./windowPort.js";

export type DesktopMethod = keyof typeof desktopIpc;
type RegisterContext = Parameters<typeof registerDesktopIpc>[0];

interface BridgeDesktopOptions {
  shared: boolean;
  desktopRoot: string;
  userDataRoot: string;
  browser?: RegisterContext["browser"];
  /** 共享浏览器的标签平时所在的窗口，与 browser 一起提供。 */
  browserHost?: () => import("electron").BaseWindow;
  /** 命令行和 Agent 连接桌面应用的本地通道。 */
  automation?: BrowserAutomationEndpoint;
  version: string;
  configStore: FileConfigStore;
  state: DesktopStateStore;
  projects: DesktopProjectService;
  agents: DesktopAgentManager;
  settings: DesktopSettingsTransaction;
  port: BridgeWindowPort;
  importProjects(): Promise<Map<string, string>>;
  systemDark(): boolean;
  /** 推送与 Electron 版同名的桌面事件。 */
  /** 返回承诺表示界面还没读完，能停下来的来源应等它完成。 */
  emit(method: DesktopMethod | NativeNotification, payload: unknown): void | Promise<void>;
}

/**
 * 桌面接口的完整实现。处理函数与 Electron 版是同一份，这里只负责装配服务；
 * 需要独立窗口或浏览器内核的服务尚未接入时，相应调用明确报错，不返回假数据。
 */
export class BridgeDesktopApi {
  releaseComputer?: (sessionId: string) => void;
  /** 主窗口关闭后没有界面可以看着电脑控制，先暂停，用户在设置里继续。 */
  pauseComputer?: () => void;
  /** 会话完成一轮后在后台更新它的简报，项目建议由此产生。 */
  briefThread?: (sessionId: string) => void;
  /** 本机连接其他电脑时使用的设备身份。 */
  remoteDevice!: () => RemoteDeviceInfo;
  private readonly disposers: Array<() => Promise<void> | void> = [];

  private constructor(
    private readonly handlers: ReadonlyMap<string, DesktopHandler>,
    readonly personal: DesktopPersonalService,
    readonly presence: PersonalPresenceService,
    readonly imports: DesktopApplicationImports,
    private readonly importProjects: BridgeDesktopOptions["importProjects"],
    private readonly activityReady: Promise<void>
  ) {}

  static async create(options: BridgeDesktopOptions): Promise<BridgeDesktopApi> {
    const { configStore, state, projects, agents, settings, desktopRoot, emit } = options;
    const { userDataRoot } = options;
    const remoteHosts = new RemoteHostService({ store: createRemoteHostStore(), ssh: createSshExecutor(), projectCount: async (hostId) => {
      const bindings = await Promise.all(state.projects().map((project) => readRemoteWorkspaceBinding(project.path).catch(() => undefined)));
      return bindings.filter((binding) => binding?.hostId === hostId).length;
    } });
    const personal = new DesktopPersonalService(projects, path.join(userDataRoot, "personal"), path.join(desktopRoot, "personal-assistant.json"), {
      list: async (projectId) => await agents.listAutomations(projectId),
      create: async (projectId, input) => await agents.runtimeMutation(projectId, "automation.create", { ...input }),
      update: async (projectId, automationId, input) => await agents.runtimeMutation(projectId, "automation.update", { ...input, automationId }),
      pause: async (projectId, automationId) => await agents.runtimeMutation(projectId, "automation.pause", { automationId }),
      resume: async (projectId, automationId) => await agents.runtimeMutation(projectId, "automation.resume", { automationId })
    });
    const personalOverview = new DesktopPersonalOverview({
      workspaces: async () => await personal.workspaces(),
      pastWorkspaces: () => personal.pastWorkspaces(),
      checkInProject: () => personal.checkInProject(),
      project: (projectId) => projects.requireProject(projectId),
      automations: async (projectId) => await agents.projectAutomations(projectId),
      pendingPermissions: (projectId) => agents.pendingPermissions(projectId),
      mutate: async (projectId, operation, payload) => await agents.runtimeMutation(projectId, operation, payload),
      stopRun: async (projectId, runId) => await agents.personalRunStop(projectId, runId),
      resolvePermission: async (projectId, requestId, result) => { await agents.resolvePermission(projectId, requestId, result); },
      setCheckIn: async (enabled, remove) => await personal.setCheckIn(enabled, remove)
    });
    const presence = new PersonalPresenceService({
      main: async () => await personal.current(),
      overview: async () => await personalOverview.overview(),
      running: (projectId, sessionId) => agents.isSessionRunning(projectId, sessionId),
      companion: async () => (await configStore.load()).chat.companionEnabled
    });
    const appearance = new AppearancePreviewCoordinator({
      read: () => ({ themePreference: state.themePreference(), fontPreference: state.fontPreference() }),
      publish: (snapshot) => emit("appearanceChanged", snapshot)
    });
    // 识别前台应用会读取屏幕上的文字，隔离档案不采集真实内容。
    const quickChatContext = options.shared
      ? new (await import("../electron/main/QuickChatContextService.js")).QuickChatContextService({
        probePath: focusedWindowProbePath, onContext: (context) => emit("quickChatContext", context)
      })
      : { cachedContext: () => ({}), recapture: async () => ({}), traverseApp: async () => ({}) } as unknown as RegisterContext["quickChatContext"];
    const threadBriefs = new DesktopThreadBriefService({
      configStore, state, projects,
      onChange: () => emit("threadBriefChanged", {}),
      chooseProjectDirectory: async (suggestion) => {
        const result = await options.port.request("dialog.save", {
          title: "选择项目保存位置", buttonLabel: "选择", message: "选择项目保存位置。确认创建前不会创建目录。",
          defaultPath: suggestion.name.replace(/[/\\:*?"<>|]/gu, "-").replace(/^\.+/u, "") || "project"
        }) as { canceled: boolean; filePath?: string };
        return result.canceled ? undefined : result.filePath;
      }
    });
    await threadBriefs.initialize();
    const terminals = new DesktopTerminalManager((event) => emit("terminalEvent", event));
    const staticPreview = new StaticPreviewServer();
    const embeddings = new LocalEmbeddingManager(path.join(globalAgentDir(), "models", "embeddings"));
    const getEmbeddingRuntime = async () => await embeddings.createRuntime("multilingual-e5-small").catch(() => undefined);
    const memoryPipeline = await createActivityMemoryPipeline({
      workspaceRoot: await projects.globalDataRoot(),
      resolveWorkspace: async (projectName) => {
        const project = matchActivityProject(projectName, state.projects());
        return project && await projects.dataRoot(project);
      },
      skipUnknownWorkspace: true,
      indexEntry: async (entry) => await agents.indexActivityMemoryEntry(entry),
      findSimilarEntries: async (query, search) => await agents.findMemorySimilarEntries(query, search)
    });
    const capture = options.shared ? await import("../electron/main/activityCapture.js") : undefined;
    const activity = new ActivityRecorderService({
      configStore, inputMonitorPath,
      ...capture ? {
        captureDesktopScreen: capture.captureActivityDesktopScreen,
        encodeFrame: capture.encodeActivityFrame,
        recompressSnapshot: capture.recompressActivitySnapshot
      } : isolatedCapture,
      writeMemories: memoryPipeline.writeMemories,
      getEmbeddingRuntime,
      emit: (snapshot) => emit("activityEvent", snapshot)
    });
    // 要先核对已有截图，记录多时较慢，不挡着界面启动。只有读写 Computer History 的接口才等它。
    const activityReady = activity.initialize().catch((error: unknown) => console.warn("[Activity]", redactSecrets(String(error))));
    const remoteStore = new DesktopRemoteStore(desktopRoot, options.shared
      ? electronSafeStorageCipher
      : async () => ({ isAvailable: () => false, encrypt: () => { throw new Error("系统加密存储不可用。"); }, decrypt: () => { throw new Error("系统加密存储不可用。"); } }));
    await remoteStore.load();
    if (remoteStore.loadError) console.warn(`[RemoteAccess] ${remoteStore.loadError}`);
    const remoteProvider: RemoteHostProvider = {
      appVersion: options.version,
      list: async () => (await projects.remoteWorkspaces()).filter((workspace) => workspace.path !== personal.workspacePath),
      personal: async () => ({ ...await personal.main(), title: personalAssistantTitle }),
      newPersonal: async () => await personal.newMain(),
      pastPersonal: async () => await personal.pastMains(),
      listHidden: async () => (await projects.remoteWorkspaces()).filter((workspace) => workspace.path === personal.workspacePath),
      attach: (projectId) => agents.attachRemoteClient(projectId),
      resident: () => agents.residentProjectIds(),
      pinSession: async (projectId, sessionId, pinned) => { await agents.pinSession(projectId, sessionId, pinned); },
      renameSession: async (projectId, sessionId, title) => { await agents.renameSession(projectId, sessionId, title); },
      archiveSession: async (projectId, sessionId, archived) => { await agents.archiveSession(projectId, sessionId, archived); },
      deleteSession: async (projectId, sessionId) => {
        const result = await agents.deleteSessions([{ projectId, sessionId }]);
        if (result.failures.length > 0) throw new Error(result.failures[0]!.error);
      },
      thumbnail: async (bytes, maxSide) => await (await import("../electron/main/remoteThumbnails.js")).renderRemoteThumbnail(bytes, maxSide),
      // 手机主页的「今日」「例行任务」与桌面同一份汇总和操作。
      personalPages: {
        subscribe: (listener) => personal.subscribe(listener),
        overview: async () => await personalOverview.overview(),
        act: async (action) => await personalOverview.act(action),
        preferences: async ({ add, remove }) => add !== undefined ? await personalOverview.addPreference(add)
          : remove !== undefined ? await personalOverview.removePreference(remove) : await personalOverview.preferences(),
        rules: async () => {
          const { reportResults, checkIn, permissions } = await personal.settings();
          return { reportResults, proactive: checkIn, permissions };
        },
        settings: async (patch) => {
          const next = patch.quietHours === undefined && patch.receiptEmoji === undefined ? await personal.settings() : await personal.updateSettings(patch);
          return { quietHours: next.quietHours, receiptEmoji: next.receiptEmoji };
        }
      }
    };
    const remoteAccess: RemoteAccess = new RemoteAccess(remoteProvider, () => emit("remoteAccessChanged", undefined), { saved: remoteStore.host(), save: remoteStore.persistent ? (state) => remoteStore.saveHost(state) : undefined, lan: {} });
    const remoteClient = options.shared ? new DesktopRemoteClientService(remoteStore,
      () => ({ name: remoteAccess.status().hostName, app: `Biny MyGo ${options.version}` }),
      // 窗口由原生界面绘制，这里只告诉它要连接哪台电脑。启动时发出的通知会等界面就绪后再处理。
      (link) => { emit("remoteClientWindow", { link }); }
    ) : undefined;
    if (remoteClient) void remoteClient.openOnLaunch().catch((error: unknown) => console.error("[RemoteClient]", redactSecrets(String(error))));
    if (options.shared) {
      // 与原版相同：只在用户打开过对应开关时连接个人助手 Host，问候和例行检查才会按时执行。失败不影响启动。
      const report = (what: string) => (error: unknown): void => console.warn(`[biny] ${what}：`, redactSecrets(error instanceof Error ? error.message : String(error)));
      void personal.syncCheckIn().catch(report("主动问候同步失败"));
      void (async () => {
        if (!(await configStore.load()).heartbeat.enabled || !await personal.hasMain()) return;
        await agents.connectRuntime((await personal.main()).projectId);
      })().catch(report("个人助手例行检查连接失败"));
    }
    let draftOpen = false;
    const imports = new DesktopApplicationImports(new ApplicationImportService({ configStore }), async () => {
      if (draftOpen) throw new Error("请先保存或取消其他设置更改，再导入内容。");
      await settings.assertRuntimeReady();
      agents.assertNoRunningTasks("任务运行期间不能导入内容。");
    }, async () => { await agents.refreshMcpRuntimes(); });
    const mcp = new DesktopMcpService(configStore, projects, agents, globalThis.fetch);
    const preview = new DesktopPreviewService(projects, terminals, staticPreview);
    const handlers = new Map<string, DesktopHandler>();
    const host = createBridgeShell(options.port, handlers, options.systemDark);
    handlers.set(desktopIpc.remotePairingQRCode, async (_event, expected: unknown) => await pairingCode(() => remoteAccess.status(), expected));
    // 界面第一次读取后才开始监听和推送。
    let watchingPresence = false;
    handlers.set(desktopIpc.personalPresence, async () => {
      if (!watchingPresence) {
        watchingPresence = true;
        presence.subscribe((next) => emit("personalPresenceChanged", next));
      }
      return await presence.current();
    });
    handlers.set(desktopIpc.personalPresenceSeen, async () => { presence.acknowledge(); });
    const projectWork = new DesktopProjectWork({
      list: () => state.projects().filter((project) => project.path !== personal.workspacePath),
      dataRoot: async (projectId) => await projects.dataRoot(projects.requireProject(projectId)),
      deleteSession: async (projectId, sessionId) => { await projects.deleteSession(projects.requireProject(projectId), sessionId); }
    }, {
      connected: (projectId) => agents.residentProjectIds().includes(projectId),
      connect: async (projectId) => { await agents.connectRuntime(projectId); },
      message: async (projectId, workId, text, attachments) => await agents.projectWorkMessage(projectId, workId, text, attachments),
      act: async (projectId, action, workId) => await agents.projectWorkAction(projectId, action, workId),
      approval: (projectId, sessionId) => {
        const pending = agents.pendingPermissions(projectId).find((entry) => entry.sessionId === sessionId);
        return pending && describePermission(pending.requestId, pending.request);
      },
      models: async (projectId) => await agents.projectModels(projectId)
    });
    // 要在界面读取会话列表之前整理好。
    await projectWork.migrate();
    const projectNameSchema = z.string().trim().min(1).max(120);
    const projectIdOf = (value: unknown): string => projects.requireProject(z.string().min(1).parse(value)).id;
    const workIdOf = (value: unknown): string => z.string().regex(/^work-[a-f0-9]{8}$/u).parse(value);
    handlers.set(desktopIpc.projectMain, async (_event, projectId, fresh) => await projectWork.main(projectIdOf(projectId), fresh === true));
    handlers.set(desktopIpc.projectMainCreate, async (_event, projectId, name) => await projectWork.create(projectIdOf(projectId), projectNameSchema.parse(name)));
    handlers.set(desktopIpc.projectMainUpdate, async (_event, projectId, change) => {
      await projectWork.update(projectIdOf(projectId), z.object({ name: projectNameSchema.optional(), pinned: z.boolean().optional() }).strict().parse(change));
    });
    handlers.set(desktopIpc.projectMainRemove, async (_event, projectId) => { await projectWork.remove(projectIdOf(projectId)); });
    handlers.set(desktopIpc.projectWork, async (_event, projectId) => await projectWork.work(projectIdOf(projectId)));
    // 侧栏每次读概况时顺带更新主对话能看到的项目列表。只列新建过的；读不到数据目录的这次不列。
    const publishProjects = async (): Promise<void> => {
      const listed = await Promise.all(state.projects().filter((project) => !project.missing && project.path !== personal.workspacePath).map(async (project) =>
        await projects.dataRoot(project).then(async (dataRoot) => {
          const main = await readProjectMain(dataRoot);
          return main && { id: project.id, name: main.name ?? project.name, path: project.path, dataRoot };
        }).catch(() => undefined)));
      await writeHandoffProjects(listed.filter((project) => project !== undefined));
    };
    const handoffs = new ProjectHandoffInbox(async (projectId, message, id) => {
      const { sessionId } = await projectWork.main(projectIdOf(projectId));
      await agents.sendPrompt(projectId, sessionId, message, [], undefined, undefined, id, undefined, undefined, undefined, undefined, true);
      return sessionId;
    });
    const warnHandoff = (error: unknown): void => console.warn("[biny] 个人助手转交项目不可用：", redactSecrets(error instanceof Error ? error.message : String(error)));
    void Promise.all([publishProjects(), handoffs.start()]).catch(warnHandoff);
    handlers.set(desktopIpc.projectWorkOverview, async () => {
      void publishProjects().catch(warnHandoff);
      return await projectWork.overview();
    });
    handlers.set(desktopIpc.projectWorkMessage, async (_event, projectId, workId, text, attachments) => {
      await projectWork.message(projectIdOf(projectId), workIdOf(workId), z.string().max(8_000).parse(text), z.array(attachmentSchema).max(20).parse(attachments ?? []));
    });
    handlers.set(desktopIpc.projectWorkAct, async (_event, projectId, workId, action) => {
      await projectWork.act(projectIdOf(projectId), z.enum(["stop", "accept", "merge", "handle"]).parse(action), workIdOf(workId));
    });
    handlers.set(desktopIpc.projectPreferences, async (_event, projectId) => await projectWork.preferences(projectIdOf(projectId)));
    handlers.set(desktopIpc.projectPreferencesSave, async (_event, projectId, preferences) => {
      await projectWork.savePreferences(projectIdOf(projectId), projectPreferencesSchema.parse(preferences));
    });
    registerDesktopIpc({
      host,
      remoteAccess, personal, personalOverview, remoteHosts, appearance, threadBriefs, configStore, state, projects, agents, settings, activity, terminals, staticPreview,
      applicationImports: imports,
      preview,
      skills: new DesktopSkillService(state, configStore, globalThis.fetch),
      mcp,
      getActivityPermissions,
      // 适配器只有一个受信任的界面进程，等价于原版的主窗口。
      nativeWindowEvent: browserEvent,
      browser: options.browser ?? pending<RegisterContext["browser"]>("内置浏览器"),
      remoteClient: remoteClient ?? pending<RegisterContext["remoteClient"]>("远程连接窗口需要共享模式，隔离模式"),
      quickChatContext,
      getWindow: () => undefined,
      ensureQuickChatWindow: () => pending<ReturnType<RegisterContext["ensureQuickChatWindow"]>>("快速对话窗口由原生界面控制，这个接口"),
      getQuickChatWindow: () => undefined,
      toggleQuickChat: async () => { throw new Error("快速对话窗口由原生界面控制。"); },
      bootstrap: async () => await bootstrap(options, personal, appearance),
      updateSettingsDraftState: (draft) => { draftOpen = draft.dirty; },
      resolveSettingsCloseRequest: () => true
    });
    imports.start(async (effects) => {
      const ids = effects.sessions.length ? await options.importProjects() : new Map<string, string>();
      emit("applicationImportsChanged", {
        projects: effects.sessions.flatMap(({ workspaceRoot, sessionIds }) => {
          const projectId = ids.get(workspaceRoot);
          return projectId ? [{ projectId, sessionIds }] : [];
        }),
        settingsChanged: effects.settingsImported,
        mcpChanged: effects.mcpImported
      });
    });
    const api = new BridgeDesktopApi(handlers, personal, presence, imports, options.importProjects, activityReady);
    api.remoteDevice = () => {
      if (!remoteClient) throw new Error("远程连接窗口需要共享模式。");
      return remoteClient.device();
    };
    api.briefThread = (sessionId) => {
      void threadBriefs.engine.enqueue(sessionId).catch((error: unknown) => {
        console.warn("[ThreadBrief]", redactSecrets(error instanceof Error ? error.message : String(error)));
      });
    };
    if (options.browser && options.browserHost) {
      const browser = options.browser;
      handlers.set(desktopIpc.browserScreenshot, async (_event, projectId, tabId) => {
        if (typeof projectId !== "string" || typeof tabId !== "string") throw new Error("浏览器标签不可用。");
        return await browser.captureEmbeddedPNG(projects.requireProject(projectId).id, tabId);
      });
      const { BrowserLive } = await import("./browserLive.js");
      const live = new BrowserLive(browser, options.browserHost);
      const liveTab = (projectId: unknown, tabId: unknown): [string, string] => {
        if (typeof projectId !== "string" || typeof tabId !== "string") throw new Error("浏览器标签不可用。");
        return [projects.requireProject(projectId).id, tabId];
      };
      handlers.set(desktopIpc.browserLiveShow, async (_event, projectId, tabId, area) => { await live.show(...liveTab(projectId, tabId), area); });
      handlers.set(desktopIpc.browserLiveNext, async (_event, projectId, tabId) => await live.next(liveTab(projectId, tabId)[1]));
      handlers.set(desktopIpc.browserLiveInput, async (_event, projectId, tabId, events) => { await live.input(liveTab(projectId, tabId)[1], events); });
      const { attachNativeServices } = await import("./nativeServices.js");
      const services = await attachNativeServices({
        ipc: host.ipc, event: browserEvent,
        appshot: event => emit("appshotsEvent", event),
        navigate: target => emit("computerNavigate", target),
        show: async visible => { await options.port.request(visible ? "window.show" : "window.hide", {}); }
      }, options.browser, projects, configStore, () => settings.assertRuntimeReady(), activity, () => remoteAccess.iceServers());
      remoteProvider.screen = services.screen;
      api.releaseComputer = services.release;
      api.pauseComputer = services.pause;
      // Agent 和命令行通过浏览器服务的本地通道操作桌面应用，截图由原生窗口完成。
      const commands = new DesktopCommandService({ state, projects, agents, terminals, preview, appearance, configStore, browser },
        async (input) => {
          const { options: capture, outputPath } = z.object({ options: windowCaptureOptionsSchema, outputPath: z.string().min(1) }).strict().parse(input);
          return await options.port.request("window.capture", { ...capture, outputPath });
        });
      browser.attachDesktopCommands(async (args) => await commands.execute(args));
      if (options.automation) {
        const endpoint = computerDesktopEndpoint();
        await mkdir(path.dirname(endpoint), { recursive: true, mode: 0o700 });
        await writeFile(endpoint, JSON.stringify(options.automation), { mode: 0o600 });
        api.disposers.push(async () => { await rm(endpoint, { force: true }); });
      }
      api.disposers.push(async () => agents.detachBrowserAutomation(), services.close, async () => { live.dispose(); await options.browser?.dispose(); });
    }
    api.disposers.push(
      () => { handoffs.stop(); }, () => { presence.close(); }, async () => { await remoteAccess.shutdown(); }, () => { remoteHosts.dispose(); }, async () => { await imports.close(); },
      async () => { await threadBriefs.close(); }, async () => { await terminals.disposeAll(); }, async () => { await staticPreview.disposeAll(); },
      async () => { await activity.stop(); }, async () => { await embeddings.close(); }, async () => { await mcp.dispose(); }
    );
    // 画面能力就绪后再接受连接，否则最先连上的手机会以为这台电脑不支持看画面。
    remoteAccess.resume();
    return api;
  }

  async invoke(method: DesktopMethod, args: readonly unknown[]): Promise<unknown> {
    const handler = this.handlers.get(desktopIpc[method]);
    if (!handler && /^desktop:(computer|appshots):/u.test(desktopIpc[method])) throw new Error("桌面控制和应用截图需要共享模式，请使用 pnpm mygo:shared 启动。");
    if (!handler) throw new Error(`桌面接口 ${method} 不可调用。`);
    if (desktopIpc[method].startsWith("desktop:activity:")) await this.activityReady;
    const result = await handler(browserEvent, ...args);
    if (method === "applicationImports" || method === "configureApplicationImportSync" || method === "setApplicationImportSync" || method === "syncApplicationImports") {
      const snapshot = result as ApplicationImportSnapshot;
      if (snapshot.sync.selections?.length) {
        const ids = await this.importProjects();
        const selections = snapshot.sync.selections.map((entry) => ({ ...entry, projectId: ids.get(entry.workspaceRoot) }));
        return { ...snapshot, sync: { ...snapshot.sync, selections } };
      }
    }
    return result;
  }

  async close(): Promise<void> {
    for (const dispose of this.disposers) {
      await Promise.resolve().then(dispose).catch((error: unknown) => {
        console.error("[bridge]", redactSecrets(error instanceof Error ? error.message : String(error)));
      });
    }
  }
}

// 处理函数用发送方区分外观预览的归属。适配器只有一个界面，固定一个身份即可。
const bridgeEvent = { sender: { id: 1, once: () => undefined } } as unknown as Parameters<DesktopHandler>[0];

// 主窗口校验只接受这个固定身份；适配器进程只有一个受信任的界面。
const browserEvent = { ...bridgeEvent };

function pending<Service>(name: string): Service {
  return new Proxy({}, { get: () => () => { throw new Error(`${name}尚未接入。`); } }) as Service;
}

async function bootstrap({ state, projects, agents, configStore, version }: BridgeDesktopOptions, personal: DesktopPersonalService, appearance: AppearancePreviewCoordinator): Promise<DesktopBootstrap> {
  const all = await projects.refreshAllProjects(false);
  const activeProjectId = all.find((project) => project.id === state.activeProjectId())?.id ?? all.at(0)?.id;
  if (activeProjectId !== state.activeProjectId()) await state.setActiveProject(activeProjectId);
  const workspace = activeProjectId === undefined ? undefined : await agents.prepareWorkspace(activeProjectId);
  const stored = activeProjectId === undefined ? undefined : state.selectedSessionId(activeProjectId);
  const selectedSessionId = workspace?.sessions.some((session) => session.id === stored) ? stored : undefined;
  const { themePreference, fontPreference } = appearance.snapshot();
  return {
    version, platform: process.platform, projects: state.projects(), sidebarSessions: await agents.sidebarSessions(workspace),
    activeProjectId, selectedSessionId, activeView: state.activeView(), workspace: workspace && { ...workspace, selectedSessionId },
    sidebarWidth: state.sidebarWidth(), filePanelWidth: state.filePanelWidth(), themePreference, fontPreference,
    chatResponse: (await configStore.load()).chat.response, quickChatSettings: state.quickChatSettings(),
    personalWorkspacePath: personal.workspacePath, personalMain: await personal.current().catch(() => undefined)
  };
}
