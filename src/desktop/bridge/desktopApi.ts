import path from "node:path";
import { createActivityMemoryPipeline } from "../../activity/memoryPipeline.js";
import { getActivityPermissions, inputMonitorPath, isolatedCapture } from "./activity.js";
import { globalAgentDir } from "../../config/paths.js";
import type { FileConfigStore } from "../../config/store.js";
import type { ApplicationImportSnapshot } from "../../imports/types.js";
import { ApplicationImportService } from "../../imports/service.js";
import { LocalEmbeddingManager } from "../../llm/embedding/LocalEmbeddingRuntime.js";
import { RemoteAccess } from "../../remote/access.js";
import { RemoteHostService } from "../../remoteHosts/service.js";
import { createRemoteHostStore, createSshExecutor, readRemoteWorkspaceBinding } from "../../remoteHosts/workspace.js";
import { redactSecrets } from "../../utils/redaction.js";
import { AppearancePreviewCoordinator } from "../appearanceCoordinator.js";
import { ActivityRecorderService } from "../electron/main/ActivityRecorderService.js";
import type { DesktopAgentManager } from "../electron/main/DesktopAgentManager.js";
import { DesktopApplicationImports } from "../electron/main/DesktopApplicationImports.js";
import { DesktopMcpService } from "../electron/main/DesktopMcpService.js";
import { DesktopPersonalOverview } from "../electron/main/DesktopPersonalOverview.js";
import { DesktopPersonalService, personalAssistantTitle } from "../electron/main/DesktopPersonalService.js";
import { DesktopPreviewService } from "../electron/main/DesktopPreviewService.js";
import { DesktopRemoteClientService } from "../electron/main/DesktopRemoteClientService.js";
import { pairingCode } from "./pairingCode.js";
import { DesktopRemoteStore } from "../electron/main/DesktopRemoteStore.js";
import { electronSafeStorageCipher } from "../electron/main/DesktopSafeStorageCredentialStore.js";
import type { DesktopProjectService } from "../electron/main/DesktopProjectService.js";
import type { DesktopSettingsTransaction } from "../electron/main/DesktopSettingsTransaction.js";
import { DesktopSkillService } from "../electron/main/DesktopSkillService.js";
import type { DesktopStateStore } from "../electron/main/DesktopStateStore.js";
import { DesktopTerminalManager } from "../electron/main/DesktopTerminalManager.js";
import { DesktopThreadBriefService } from "../electron/main/DesktopThreadBriefService.js";
import { registerDesktopIpc } from "../electron/main/ipc.js";
import { StaticPreviewServer } from "../electron/main/StaticPreviewServer.js";
import type { DesktopBootstrap } from "../protocol.js";
import { bridgeDesktopIpc as desktopIpc, type NativeNotification } from "./nativeIpc.js";
import { createBridgeShell, type BridgeWindowPort, type DesktopHandler } from "./windowPort.js";

export type DesktopMethod = keyof typeof desktopIpc;
type RegisterContext = Parameters<typeof registerDesktopIpc>[0];

interface BridgeDesktopOptions {
  shared: boolean;
  desktopRoot: string;
  userDataRoot: string;
  browser?: RegisterContext["browser"];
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
  emit(method: DesktopMethod | NativeNotification, payload: unknown): void;
}

/**
 * 桌面接口的完整实现。处理函数与 Electron 版是同一份，这里只负责装配服务；
 * 需要独立窗口或浏览器内核的服务尚未接入时，相应调用明确报错，不返回假数据。
 */
export class BridgeDesktopApi {
  releaseComputer?: (sessionId: string) => void;
  private readonly disposers: Array<() => Promise<void> | void> = [];

  private constructor(
    private readonly handlers: ReadonlyMap<string, DesktopHandler>,
    readonly personal: DesktopPersonalService,
    readonly imports: DesktopApplicationImports,
    private readonly importProjects: BridgeDesktopOptions["importProjects"]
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
    const appearance = new AppearancePreviewCoordinator({
      read: () => ({ themePreference: state.themePreference(), fontPreference: state.fontPreference() }),
      publish: (snapshot) => emit("appearanceChanged", snapshot)
    });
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
      resolveWorkspace: async (projectName) => state.projects().find((project) => project.name === projectName)?.path,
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
    await activity.initialize();
    const remoteStore = new DesktopRemoteStore(desktopRoot, options.shared
      ? electronSafeStorageCipher
      : async () => ({ isAvailable: () => false, encrypt: () => { throw new Error("系统加密存储不可用。"); }, decrypt: () => { throw new Error("系统加密存储不可用。"); } }));
    await remoteStore.load();
    if (remoteStore.loadError) console.warn(`[RemoteAccess] ${remoteStore.loadError}`);
    const remoteAccess = new RemoteAccess({
      list: async () => (await projects.remoteWorkspaces()).filter((workspace) => workspace.path !== personal.workspacePath),
      personal: async () => ({ ...await personal.main(), title: personalAssistantTitle }),
      listHidden: async () => (await projects.remoteWorkspaces()).filter((workspace) => workspace.path === personal.workspacePath),
      attach: (projectId) => agents.attachRemoteClient(projectId),
      resident: () => agents.residentProjectIds()
    }, () => emit("remoteAccessChanged", undefined), { saved: remoteStore.host(), save: remoteStore.persistent ? (state) => remoteStore.saveHost(state) : undefined, lan: {} });
    const remoteClient = options.shared ? new DesktopRemoteClientService(remoteStore,
      () => ({ name: remoteAccess.status().hostName, app: `Biny MyGo ${options.version}` }),
      (await import("../electron/main/remoteClientWindow.js")).openRemoteClientWindow
    ) : undefined;
    remoteAccess.resume();
    if (remoteClient) void remoteClient.openOnLaunch().catch((error: unknown) => console.error("[RemoteClient]", redactSecrets(String(error))));
    let draftOpen = false;
    const imports = new DesktopApplicationImports(new ApplicationImportService({ configStore }), async () => {
      if (draftOpen) throw new Error("请先保存或取消其他设置更改，再导入内容。");
      await settings.assertRuntimeReady();
      agents.assertNoRunningTasks("任务运行期间不能导入内容。");
    }, async () => { await agents.refreshMcpRuntimes(); });
    const mcp = new DesktopMcpService(configStore, projects, agents, globalThis.fetch);
    const handlers = new Map<string, DesktopHandler>();
    const host = createBridgeShell(options.port, handlers, options.systemDark);
    handlers.set(desktopIpc.remotePairingQRCode, async (_event, expected: unknown) => await pairingCode(() => remoteAccess.status(), expected));
    registerDesktopIpc({
      host,
      remoteAccess, personal, personalOverview, remoteHosts, appearance, threadBriefs, state, projects, agents, settings, activity, terminals, staticPreview,
      applicationImports: imports,
      preview: new DesktopPreviewService(projects, terminals, staticPreview),
      skills: new DesktopSkillService(state, configStore, globalThis.fetch),
      mcp,
      getActivityPermissions,
      // 适配器只有一个受信任的界面进程，等价于原版的主窗口。
      nativeWindowEvent: browserEvent,
      browser: options.browser ?? pending<RegisterContext["browser"]>("内置浏览器"),
      remoteClient: remoteClient ?? pending<RegisterContext["remoteClient"]>("远程连接窗口需要共享模式，隔离模式"),
      quickChatContext: pending<RegisterContext["quickChatContext"]>("Quick Chat"),
      getWindow: () => undefined,
      ensureQuickChatWindow: () => pending<ReturnType<RegisterContext["ensureQuickChatWindow"]>>("Quick Chat"),
      getQuickChatWindow: () => undefined,
      toggleQuickChat: async () => { throw new Error("Quick Chat 尚未接入。"); },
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
    const api = new BridgeDesktopApi(handlers, personal, imports, options.importProjects);
    if (options.browser) {
      const browser = options.browser;
      handlers.set(desktopIpc.browserScreenshot, async (_event, projectId, tabId) => {
        if (typeof projectId !== "string" || typeof tabId !== "string") throw new Error("浏览器标签不可用。");
        return await browser.captureEmbeddedPNG(projects.requireProject(projectId).id, tabId);
      });
      const { attachNativeServices } = await import("./nativeServices.js");
      const services = await attachNativeServices({
        ipc: host.ipc, event: browserEvent,
        appshot: event => emit("appshotsEvent", event),
        navigate: target => emit("computerNavigate", target),
        show: async visible => { await options.port.request(visible ? "window.show" : "window.hide", {}); }
      }, options.browser, projects, configStore, () => settings.assertRuntimeReady(), activity);
      api.releaseComputer = services.release;
      api.disposers.push(async () => agents.detachBrowserAutomation(), services.close, async () => options.browser?.dispose());
    }
    api.disposers.push(
      async () => { await remoteAccess.shutdown(); }, () => { remoteHosts.dispose(); }, async () => { await imports.close(); },
      async () => { await threadBriefs.close(); }, async () => { await terminals.disposeAll(); }, async () => { await staticPreview.disposeAll(); },
      async () => { await activity.stop(); }, async () => { await embeddings.close(); }, async () => { await mcp.dispose(); }
    );
    return api;
  }

  async invoke(method: DesktopMethod, args: readonly unknown[]): Promise<unknown> {
    const handler = this.handlers.get(desktopIpc[method]);
    if (!handler && /^desktop:(computer|appshots):/u.test(desktopIpc[method])) throw new Error("桌面控制和应用截图需要共享模式，请使用 pnpm mygo:shared 启动。");
    if (!handler) throw new Error(`桌面接口 ${method} 不可调用。`);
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
