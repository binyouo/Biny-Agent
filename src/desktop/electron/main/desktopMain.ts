import { mobileWorkspace } from "./mobileWorkspace.js";
import { createWindowCaptureService } from "./windowCapture.js";
import { RemoteAccess } from "../../../remote/access.js";
import { promises as fs } from "node:fs";
import { computerDesktopEndpoint } from "../../../computer/desktopActivity.js";
import { ApplicationImportService } from "../../../imports/service.js";
import { createAppshotsService } from "./appshotsService.js";
import { DesktopApplicationImports } from "./DesktopApplicationImports.js";
import { app, BrowserWindow, dialog, globalShortcut, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, shell, systemPreferences, Tray } from "electron";
import path from "node:path";
import { formatActivityReportResult } from "../../../activity/analyzer.js";
import { startActivityHttpEndpoint } from "../../../activity/httpEndpoint.js";
import { createActivityMemoryPipeline } from "../../../activity/memoryPipeline.js";
import type { ActivityServiceState } from "../../../activity/types.js";
import { globalAgentDir, globalConfigDir } from "../../../config/paths.js";
import { LocalEmbeddingManager } from "../../../llm/embedding/LocalEmbeddingRuntime.js";
import { permissionPresentation } from "../../../permission/presentation.js";
import { registerDesktopRuntimeHost } from "../../../runtime/host/lifecycle.js";
import { redactSecrets } from "../../../utils/secrets.js";
import { AppearancePreviewCoordinator } from "../../appearanceCoordinator.js";
import { BrowserEnvironmentStore } from "../../browserEnvironments.js";
import type { DesktopBootstrap, DesktopSessionHandoff } from "../../protocol.js";
import { desktopIpc } from "../../protocol.js";
import { captureActivityDesktopScreen, encodeActivityFrame, recompressActivitySnapshot } from "./activityCapture.js";
import { createDesktopActivityHttpDependencies } from "./activityHttpApi.js";
import { ActivityRecorderService, defaultActivityInputMonitorPath } from "./ActivityRecorderService.js";
import { activityTrayItems } from "./activityTrayMenu.js";
import { createComputerUseService } from "./computerUseService.js";
import { createElectronRemoteRtcHost, type RemoteIceServer } from "./remoteRtcHost.js";
import { RemoteHostService } from "../../../remoteHosts/service.js";
import { createRemoteHostStore, createSshExecutor, readRemoteWorkspaceBinding } from "../../../remoteHosts/workspace.js";
import { DesktopAgentManager } from "./DesktopAgentManager.js";
import { DesktopBrowserService } from "./DesktopBrowserService.js";
import { DesktopCommandService } from "./DesktopCommandService.js";
import { DesktopConfigStore } from "./DesktopConfigStore.js";
import { DesktopMcpService } from "./DesktopMcpService.js";
import { DesktopPreviewService } from "./DesktopPreviewService.js";
import { DesktopProjectService } from "./DesktopProjectService.js";
import { handleDesktopActivation, waitForDesktopQuitCleanup } from "./DesktopQuitLifecycle.js";
import { parseDesktopReferenceLaunch } from "./desktopReferenceLaunch.js";
import { DesktopSettingsCloseCoordinator } from "./DesktopSettingsCloseCoordinator.js";
import { DesktopSettingsTransaction } from "./DesktopSettingsTransaction.js";
import { DesktopSkillService } from "./DesktopSkillService.js";
import { DesktopStateStore } from "./DesktopStateStore.js";
import { DesktopTerminalManager } from "./DesktopTerminalManager.js";
import { DesktopThreadBriefService } from "./DesktopThreadBriefService.js";
import { DesktopUserDataStore } from "./DesktopUserDataStore.js";
import { registerDesktopIpc } from "./ipc.js";
import { installApplicationMenu } from "./menu.js";
import { QuickChatContextService } from "./QuickChatContextService.js";
import { DesktopRemoteClientService } from "./DesktopRemoteClientService.js";
import { DesktopRemoteStore } from "./DesktopRemoteStore.js";
import { DesktopPersonalService, personalAssistantTitle } from "./DesktopPersonalService.js";
import { DesktopMacNotifications } from "./DesktopMacNotifications.js";
import { DesktopPersonalOverview } from "./DesktopPersonalOverview.js";
import { DesktopPersonalPresence } from "./DesktopPersonalPresence.js";
import { DesktopProjectTasks } from "./DesktopProjectTasks.js";
import { isPersonalQuietTime } from "../../../runtime/personalPolicy.js";
import { renderRemoteThumbnail } from "./remoteThumbnails.js";
import { electronSafeStorageCipher } from "./DesktopSafeStorageCredentialStore.js";
import { findRemotePairingArgument, openRemoteClientWindow } from "./remoteClientWindow.js";
import { createQuickChatWindow, type QuickChatWindowController } from "./quickChatWindow.js";
import { StaticPreviewServer } from "./StaticPreviewServer.js";
import { createDesktopWindow, sendToDesktopWindow, syncDesktopWindowAppearance, type WindowCloseDecision } from "./window.js";

app.setAboutPanelOptions({
  applicationName: "Biny",
  applicationVersion: app.getVersion(),
  version: app.getVersion(),
  copyright: "Biny local agent"
});

const initialHandoff = parseDesktopLaunchHandoff(process.argv);
let pendingReferenceOpen = parseDesktopReferenceLaunch(process.argv);
let pendingRemotePairing = findRemotePairingArgument(process.argv);
let openRemoteClient: ((link: string) => void) | undefined;
app.on("open-url", (event, url) => {
  if (!url.startsWith("biny://connect")) return;
  event.preventDefault();
  if (openRemoteClient) openRemoteClient(url);
  else pendingRemotePairing = url;
});
if (app.isPackaged) app.setAsDefaultProtocolClient("biny");

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void startDesktopApplication().catch((error: unknown) => {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error(message);
    dialog.showErrorBox("Biny 无法启动", message);
    app.quit();
  });
}

async function startDesktopApplication(): Promise<void> {
  await app.whenReady();
  if (process.platform === "darwin") {
    app.setActivationPolicy("regular");
    await app.dock?.show();
  }
  process.env.BINY_RUNTIME_HOST_ENTRY ??= path.join(
    app.getAppPath(),
    app.isPackaged ? "dist/runtime/hostProcess.js" : "src/runtime/hostProcess.ts"
  );
  setDesktopIcon();
  const userDataRoot = app.getPath("userData");
  const desktopRoot = path.join(userDataRoot, "workspaces", "default");
  const storage = new DesktopUserDataStore(desktopRoot);
  await storage.initialize();
  await storage.ensureGlobalData();
  const state = new DesktopStateStore(path.join(desktopRoot, "desktop-state.json"));
  await state.load();
  const configStore = new DesktopConfigStore(globalConfigDir());
  await registerDesktopRuntimeHost({ executable: process.execPath, appPath: app.getAppPath(), configDir: globalConfigDir() });
  const projects = new DesktopProjectService(state, storage, configStore);
  // 远程主机删除前按桌面项目检查：还有项目绑定这台主机时不能删除。
  const remoteHosts = new RemoteHostService({ store: createRemoteHostStore(), ssh: createSshExecutor(), projectCount: async hostId => {
    const bindings = await Promise.all(state.projects().map(project => readRemoteWorkspaceBinding(project.path).catch(() => undefined)));
    return bindings.filter(binding => binding?.hostId === hostId).length;
  } });
  // 定时任务经 Host 客户端读写；agents 在后面创建，调用发生在启动完成之后。
  const personal = new DesktopPersonalService(projects, path.join(userDataRoot, "personal"), path.join(desktopRoot, "personal-assistant.json"), {
    list: async (projectId) => await agents.listAutomations(projectId),
    create: async (projectId, input) => await agents.runtimeMutation(projectId, "automation.create", { ...input }),
    update: async (projectId, automationId, input) => await agents.runtimeMutation(projectId, "automation.update", { ...input, automationId }),
    pause: async (projectId, automationId) => await agents.runtimeMutation(projectId, "automation.pause", { automationId }),
    resume: async (projectId, automationId) => await agents.runtimeMutation(projectId, "automation.resume", { automationId })
  });
  /** 这个项目是个人助手的工作区，而且现在是安静时段。读不到设置时按不安静处理，通知照常发。 */
  const personalQuiet = async (projectId: string): Promise<boolean> => {
    try {
      if (!(await personal.workspaces()).some(workspace => workspace.id === projectId)) return false;
      return isPersonalQuietTime((await personal.settings()).quietHours);
    } catch {
      return false;
    }
  };
  const macNotifications = new DesktopMacNotifications({
    settings: async () => await personal.macNotifications(),
    send: async (message) => await agents.personalInbound((await personal.main()).projectId, message)
  });
  const projectTasks = new DesktopProjectTasks({
    projects: () => state.projects(),
    attachmentRoot: projectId => projects.attachmentsRoot(projects.requireProject(projectId)),
    mainProject: async () => (await personal.current())?.projectId,
    connect: async projectId => await agents.connectRuntime(projectId)
  });
  const personalOverview = new DesktopPersonalOverview({
    projects: () => state.projects(),
    workspaces: async () => await personal.workspaces(),
    pastWorkspaces: () => personal.pastWorkspaces(),
    checkInProject: () => personal.checkInProject(),
    project: projectId => projects.requireProject(projectId),
    automations: async projectId => await agents.projectAutomations(projectId),
    pendingPermissions: projectId => agents.pendingPermissions(projectId),
    mutate: async (projectId, operation, payload) => await agents.runtimeMutation(projectId, operation, payload),
    stopRun: async (projectId, runId) => await agents.personalRunStop(projectId, runId),
    stopProjectTask: async (projectId, sessionId) => await agents.projectTaskStop(projectId, sessionId, (await personal.main()).sessionId),
    resolvePermission: async (projectId, requestId, result) => { await agents.resolvePermission(projectId, requestId, result); },
    setCheckIn: async (enabled, remove) => await personal.setCheckIn(enabled, remove)
  });
  const personalPresence = new DesktopPersonalPresence({
    main: async () => await personal.current(),
    overview: async () => await personalOverview.overview(),
    running: (projectId, sessionId) => agents.isSessionRunning(projectId, sessionId)
  });
  const skills = new DesktopSkillService(state, configStore, net.fetch.bind(net) as unknown as typeof globalThis.fetch);
  let mainWindow: BrowserWindow | undefined;
  let activityTray: Tray | undefined;
  let refreshActivityTray: ((state?: ActivityServiceState) => void) | undefined;
  let preparingQuit = false;
  let quitCommitted = false;
  let quickChatWindow: QuickChatWindowController | undefined;
  const quickChatContext = new QuickChatContextService({
    cacheDirectory: path.join(userDataRoot, "cache", "quick-chat"),
    onContext: (context) => quickChatWindow?.send(desktopIpc.quickChatContext, context)
  });
  const ensureQuickChatWindow = (): QuickChatWindowController => {
    quickChatWindow ??= createQuickChatWindow(() => state.quickChatSettings(), {
      getBounds: () => state.quickChatBounds(),
      saveBounds: (bounds) => void state.setQuickChatBounds(bounds),
      onClosed: () => { quickChatWindow = undefined; }
    });
    return quickChatWindow;
  };
  const toggleQuickChat = async (): Promise<void> => {
    if (quitCommitted) return;
    const window = ensureQuickChatWindow();
    if (window.isVisible()) {
      if (window.isClickThrough()) {
        window.setClickThrough(false);
        window.focus();
        window.focusInput();
      } else {
        window.hide();
      }
      return;
    }
    await quickChatContext.recapture();
    window.show();
  };
  const broadcastToWindows = (channel: string, payload: unknown): void => {
    sendToDesktopWindow(mainWindow, channel, payload);
    quickChatWindow?.send(channel, payload);
  };
  const appearance = new AppearancePreviewCoordinator({
    read: () => ({ themePreference: state.themePreference(), fontPreference: state.fontPreference() }),
    publish: (snapshot) => {
      syncDesktopWindowAppearance(mainWindow, snapshot);
      broadcastToWindows(desktopIpc.appearanceChanged, snapshot);
    }
  });
  nativeTheme.on("updated", () => appearance.refresh());
  const threadBriefs = new DesktopThreadBriefService({
    configStore, state, projects,
    onChange: () => broadcastToWindows(desktopIpc.threadBriefChanged, {}),
    chooseProjectDirectory: async (suggestion) => {
      const options = {
        title: "选择项目保存位置",
        buttonLabel: "选择",
        defaultPath: path.join(app.getPath("documents"), suggestion.name.replace(/[/\\:*?"<>|]/gu, "-").replace(/^\.+/u, "") || "project"),
        message: "选择项目保存位置。确认创建前不会创建目录。"
      };
      const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
      return result.canceled ? undefined : result.filePath;
    }
  });
  await threadBriefs.initialize();
  const settingsClose = new DesktopSettingsCloseCoordinator();
  let importDraftOpen = false;
  const defaultCookieJarPath = path.join(desktopRoot, "cookies.json");
  const browserEnvironments = new BrowserEnvironmentStore(path.join(userDataRoot, "browser-environments.json"));
  await browserEnvironments.load();
  const browser = new DesktopBrowserService(
    async () => (await configStore.load()).web.cookies.path ?? defaultCookieJarPath,
    () => agents.assertNoRunningTasks("任务运行期间不能修改 Cookie 或驱动浏览器。"),
    undefined,
    browserEnvironments
  );
  await browser.initializeBrowserEnvironments();
  const browserAutomation = await browser.startAutomationServer(path.join(desktopRoot, "browser-control.sock"));
  await fs.mkdir(path.dirname(computerDesktopEndpoint()), { recursive: true, mode: 0o700 });
  await fs.writeFile(computerDesktopEndpoint(), JSON.stringify(browserAutomation), { mode: 0o600 });
  await browser.startRelay().catch((error: unknown) => {
    console.warn("[BrowserRelay]", redactSecrets(error instanceof Error ? error.message : String(error)));
  });
  const agents = new DesktopAgentManager(state, projects, configStore, (projectId, update, meta) => {
    broadcastToWindows(desktopIpc.event, { projectId, ...update, ...meta });
    personalPresence.observe(projectId, update.event);
    const event = update.event;
    if (event?.type === "run.completed" && event.sessionId) computerUse?.controller.release(event.sessionId);
    if (event?.type === "run.completed" && event.sessionId) {
      void threadBriefs.engine.enqueue(event.sessionId).catch((error: unknown) => {
        console.warn("[ThreadBrief]", redactSecrets(error instanceof Error ? error.message : String(error)));
      });
    }
    if (event?.type === "permission.requested" && (!mainWindow || !mainWindow.isFocused() || !mainWindow.isVisible()) && Notification.isSupported()) {
      new Notification({
        title: "Biny 等待权限",
        body: `${permissionPresentation(event.request).title} · ${event.request.tool}`,
        silent: true
      }).show();
    }
    if (event && (event.type === "run.completed" || event.type === "run.blocked") && event.notification
      && (!mainWindow || !mainWindow.isFocused() || !mainWindow.isVisible()) && Notification.isSupported()) {
      const body = event.notification;
      void personalQuiet(projectId).then((quiet) => {
        if (!quiet) new Notification({ title: "Biny", body, silent: true }).show();
      });
    }
  }, async (url) => await shell.openExternal(url), undefined, net.fetch.bind(net) as unknown as typeof globalThis.fetch, browserAutomation, app.getAppPath());
  const mcp = new DesktopMcpService(
    configStore,
    projects,
    agents,
    net.fetch.bind(net) as unknown as typeof globalThis.fetch
  );
  const globalDataRoot = await projects.globalDataRoot();
  const activityEmbeddingModels = new LocalEmbeddingManager(path.join(globalAgentDir(), "models", "embeddings"));
  const activityMemoryPipeline = await createActivityMemoryPipeline({
    workspaceRoot: globalDataRoot,
    resolveWorkspace: async (projectName) => resolveActivityProject(projectName, state.projects())?.path,
    skipUnknownWorkspace: true,
    indexEntry: async (entry) => await agents.indexActivityMemoryEntry(entry),
    findSimilarEntries: async (query, options) => await agents.findMemorySimilarEntries(query, options)
  });
  const activity = new ActivityRecorderService({
    configStore,
    captureDesktopScreen: captureActivityDesktopScreen,
    encodeFrame: encodeActivityFrame,
    recompressSnapshot: recompressActivitySnapshot,
    inputMonitorPath: defaultActivityInputMonitorPath({
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath()
    }),
    writeMemories: activityMemoryPipeline.writeMemories,
    getEmbeddingRuntime: async () => await activityEmbeddingModels.createRuntime("multilingual-e5-small").catch(() => undefined),
    emit: (snapshot) => {
      sendToDesktopWindow(mainWindow, desktopIpc.activityEvent, snapshot);
      refreshActivityTray?.(snapshot.state);
    }
  });
  powerMonitor.on("lock-screen", () => activity.handlePowerEvent("lock-screen"));
  powerMonitor.on("unlock-screen", () => activity.handlePowerEvent("unlock-screen"));
  powerMonitor.on("suspend", () => activity.handlePowerEvent("suspend"));
  powerMonitor.on("resume", () => activity.handlePowerEvent("resume"));

  const settings = new DesktopSettingsTransaction(state, agents);
  await settings.recoverAtStartup();
  const appshots = await createAppshotsService(configStore, projects, () => mainWindow);
  const computerUse = await createComputerUseService(browser, () => mainWindow, () => settings.assertRuntimeReady(), configStore);
  const pauseComputer = (): void => { if (computerUse?.controller.status().state !== "disabled") computerUse?.controller.control("pause"); };
  powerMonitor.on("lock-screen", pauseComputer);
  powerMonitor.on("suspend", pauseComputer);
  const prepareHandoff = async (handoff: DesktopLaunchHandoff): Promise<DesktopSessionHandoff> => {
    const project = await projects.createProject(handoff.workspaceRoot);
    await state.commitSelection(project.id, handoff.sessionId, "chat");
    return { projectId: project.id, sessionId: handoff.sessionId };
  };
  const initialTarget = initialHandoff === undefined ? undefined : await prepareHandoff(initialHandoff);
  const terminals = new DesktopTerminalManager((event) => {
    sendToDesktopWindow(mainWindow, desktopIpc.terminalEvent, event);
  });
  const staticPreview = new StaticPreviewServer();
  const preview = new DesktopPreviewService(projects, terminals, staticPreview);
  const windowCapture = createWindowCaptureService(() => mainWindow);
  const remoteStore = new DesktopRemoteStore(desktopRoot, electronSafeStorageCipher);
  await remoteStore.load();
  if (remoteStore.loadError) console.warn(`[RemoteAccess] ${remoteStore.loadError}`);
  // 记忆库是全局的，读写要经过某个项目的运行时；个人助手的项目始终都在。
  const memoryProject = async (): Promise<string> => {
    await settings.assertRuntimeReady();
    return (await personal.main()).projectId;
  };
  const remoteAccess = new RemoteAccess({
    list: async () => (await projects.remoteWorkspaces()).filter(workspace => workspace.path !== personal.workspacePath),
    personal: async () => ({ ...await personal.main(), title: personalAssistantTitle }),
    listHidden: async () => (await projects.remoteWorkspaces()).filter(workspace => workspace.path === personal.workspacePath),
    attach: projectId => agents.attachRemoteClient(projectId),
    resident: () => agents.residentProjectIds(),
    workspace: (project, sessionId, device) => mobileWorkspace(project.id, project.path, sessionId, browser, terminals, async kind => {
      const terminal = kind === "terminal";
      const result = await dialog.showMessageBox({
        type: "warning", buttons: ["拒绝", "允许本次连接"], defaultId: 0, cancelId: 0,
        message: `允许「${device.name}」访问「${project.name}」的${terminal ? "终端" : "内置浏览器"}？`,
        detail: (terminal ? "手机可以查看终端输出、运行命令和结束进程。命令具有当前用户的系统权限。" : "手机可以查看和控制项目中的网页，包括已登录的页面。") + "\n切换对话或断开连接后需要重新允许。"
      });
      return result.response === 1;
    }),
    screen: process.platform === "darwin"
      ? { ...computerUse.remoteScreen, rtc: createElectronRemoteRtcHost({ agentWindow: computerUse.screenWindow, iceServers: (): Promise<RemoteIceServer[]> => remoteAccess.iceServers() }) }
      : undefined,
    pinSession: async (projectId, sessionId, pinned) => { await agents.pinSession(projectId, sessionId, pinned); },
    deleteSession: async (projectId, sessionId) => {
      const result = await agents.deleteSessions([{ projectId, sessionId }]);
      if (result.failures.length > 0) throw new Error(result.failures[0]!.error);
    },
    updateSession: async (projectId, sessionId, { title, archived, read }) => {
      if (title !== undefined) await agents.renameSession(projectId, sessionId, title);
      else if (archived !== undefined) await agents.archiveSession(projectId, sessionId, archived);
      else if (read) await agents.markSessionRead(projectId, sessionId);
    },
    revealFile: file => { shell.showItemInFolder(file); },
    memory: {
      clear: async () => {
        const projectId = await memoryProject();
        await applicationImports.withRuntimeAdmission(async () => { await agents.clearMemory(projectId); });
      },
      entries: async (archived, offset, limit) => {
        const projectId = await memoryProject();
        return await applicationImports.withRuntimeAdmission(async () => archived
          ? await agents.archivedMemoryEntries(projectId, offset, limit) : await agents.memoryEntries(projectId, offset, limit));
      },
      similar: async query => {
        const projectId = await memoryProject();
        return (await applicationImports.withRuntimeAdmission(async () => await agents.searchMemory(projectId, query))).map(match => match.id);
      },
      change: async change => {
        const projectId = await memoryProject();
        await applicationImports.withRuntimeAdmission(async () => {
          if (change.action === "add") await agents.addMemoryEntry(projectId, { content: change.content });
          else if (change.action === "update") await agents.updateMemoryEntry(projectId, change.id, { content: change.content });
          else if (change.action === "delete") await agents.deleteMemoryEntry(projectId, change.id);
          else await agents.archiveMemoryEntry(projectId, change.id, change.action === "archive");
        });
      }
    },
    // 手机端历史图片附件的缩略图。
    thumbnail: renderRemoteThumbnail,
    // 手机主页的「今日」「例行任务」与桌面同一份汇总和操作。
    personalPages: {
      subscribe: listener => personal.subscribe(listener),
      presence: {
        read: async () => await personalPresence.current(),
        subscribe: listener => personalPresence.subscribe(listener),
        acknowledge: () => { personalPresence.acknowledge(); }
      },
      overview: async () => await personalOverview.overview(),
      act: async action => await personalOverview.act(action),
      preferences: async ({ add, remove }) => add !== undefined ? await personalOverview.addPreference(add)
        : remove !== undefined ? await personalOverview.removePreference(remove) : await personalOverview.preferences(),
      settings: async (patch) => {
        const next = patch.quietHours === undefined && patch.receiptEmoji === undefined ? await personal.settings() : await personal.updateSettings(patch);
        return { quietHours: next.quietHours, receiptEmoji: next.receiptEmoji };
      }
    }
  }, () => {
    sendToDesktopWindow(mainWindow, desktopIpc.remoteAccessChanged, undefined);
  }, { saved: remoteStore.host(), save: remoteStore.persistent ? state => remoteStore.saveHost(state) : undefined, lan: {} });
  const remoteClient = new DesktopRemoteClientService(remoteStore,
    () => ({ name: remoteAccess.status().hostName, app: `Biny Desktop ${app.getVersion()}` }), openRemoteClientWindow);
  const desktopCommands = new DesktopCommandService({ state, projects, agents, terminals, preview, appearance, configStore, browser }, windowCapture.exportFile);
  browser.attachDesktopCommands(async args => await desktopCommands.execute(args));
  await activity.initialize();
  const getActivityPermissions = () => process.platform === "darwin" ? {
    platform: "darwin",
    screenRecording: systemPreferences.getMediaAccessStatus("screen"),
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    openSettingsCapable: true
  } : {
    platform: process.platform,
    screenRecording: "granted",
    accessibility: true,
    openSettingsCapable: false
  };
  const activityApi = await startActivityHttpEndpoint(createDesktopActivityHttpDependencies({
    activity,
    configStore,
    writeMemories: activityMemoryPipeline.writeMemories,
    getEmbeddingRuntime: async () => await activityEmbeddingModels.createRuntime("multilingual-e5-small").catch(() => undefined),
    getPermissions: getActivityPermissions,
    openPermissions: process.platform === "darwin" ? async (pane) => {
      const urls = {
        "screen-recording": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
      };
      await shell.openExternal(urls[pane]);
    } : undefined
  }));
  const bootstrap = async (): Promise<DesktopBootstrap> => {
    const allProjects = await projects.refreshAllProjects(false);
    let activeProjectId = state.activeProjectId();
    if (activeProjectId && !allProjects.some((project) => project.id === activeProjectId)) activeProjectId = undefined;
    activeProjectId ??= allProjects.at(0)?.id;
    if (activeProjectId !== state.activeProjectId()) await state.setActiveProject(activeProjectId);
    const explicitSessionId = initialTarget !== undefined && initialTarget.projectId === activeProjectId
      ? initialTarget.sessionId
      : undefined;
    const activeView = explicitSessionId === undefined ? state.activeView() : "chat";
    const workspace = activeProjectId
      ? await agents.prepareWorkspace(activeProjectId)
      : undefined;
    const storedSessionId = activeProjectId === undefined ? undefined : state.selectedSessionId(activeProjectId);
    const restorableSessionId = storedSessionId && workspace?.sessions.some((session) => session.id === storedSessionId)
      ? storedSessionId
      : undefined;
    if (storedSessionId && restorableSessionId === undefined && activeProjectId) {
      await state.setSelectedSession(activeProjectId, undefined);
    }
    const selectedSessionId = explicitSessionId ?? restorableSessionId;
    const visibleWorkspace = workspace ? { ...workspace, selectedSessionId } : undefined;
    const sidebarSessions = await agents.sidebarSessions(workspace);
    return {
      version: app.getVersion(),
      platform: process.platform,
      projects: state.projects(),
      sidebarSessions,
      activeProjectId,
      selectedSessionId,
      activeView,
      workspace: visibleWorkspace,
      sidebarWidth: state.sidebarWidth(),
      filePanelWidth: state.filePanelWidth(),
      themePreference: appearance.snapshot().themePreference,
      chatResponse: (await configStore.load()).chat.response,
      fontPreference: appearance.snapshot().fontPreference,
      quickChatSettings: state.quickChatSettings(),
      personalWorkspacePath: personal.workspacePath,
      personalMain: await personal.current().catch(() => undefined),
    };
  };

  const decideWindowClose = async (): Promise<WindowCloseDecision> => {
    const settingsDecision = await settingsClose.request(mainWindow?.webContents, "window");
    if (settingsDecision === "cancel") return "cancel";
    if (!agents.hasRunningTasks()) return "close";
    const response = await showMessage(mainWindow, {
      type: "question",
      title: "任务仍在运行",
      message: "Biny 仍有正在运行或等待权限的任务。",
      detail: "你可以让任务在后台继续运行并关闭窗口，或暂停任务并保留已保存的进度。",
      buttons: ["在后台继续并关闭", "暂停并关闭", "取消"],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    });
    if (response.response === 0) {
      return "close";
    }
    if (response.response === 1) {
      await agents.pauseAllForExit();
      return "close";
    }
    return "cancel";
  };

  const createWindow = (): BrowserWindow => {
    settingsClose.reset();
    importDraftOpen = false;
    mainWindow = createDesktopWindow(state, decideWindowClose, () => appearance.snapshot());
    appearance.refresh();
    browser.attachDesktopWindow(mainWindow);
    mainWindow.webContents.once("did-finish-load", () => {
      if (pendingReferenceOpen) mainWindow?.webContents.send(desktopIpc.referenceOpen, pendingReferenceOpen);
      pendingReferenceOpen = undefined;
    });
    mainWindow.on("closed", () => {
      pauseComputer();
      mainWindow = undefined;
    });
    return mainWindow;
  };

  const handleHandoff = async (handoff: DesktopLaunchHandoff): Promise<void> => {
    if (quitCommitted) return;
    try {
      const target = await prepareHandoff(handoff);
      if (quitCommitted) return;
      if (!mainWindow || mainWindow.isDestroyed()) createWindow();
      mainWindow?.show();
      mainWindow?.focus();
      mainWindow?.webContents.send(desktopIpc.sessionHandoff, target);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      dialog.showErrorBox("无法打开会话", message);
    }
  };

  const applicationImports = new DesktopApplicationImports(new ApplicationImportService({ configStore }), async () => {
    if (quitCommitted) throw new Error("Biny 正在退出，暂不能导入。");
    if (importDraftOpen) throw new Error("请先保存或取消其他设置更改，再导入内容。");
    await settings.assertRuntimeReady();
    agents.assertNoRunningTasks("任务运行期间不能导入内容。");
  }, async () => { await agents.refreshMcpRuntimes(); });
  applicationImports.start(async effects => {
    broadcastToWindows(desktopIpc.applicationImportsChanged, {
      projects: effects.sessions.flatMap(changed => state.projects().filter(project => project.path === changed.workspaceRoot)
        .map(project => ({ projectId: project.id, sessionIds: changed.sessionIds }))),
      settingsChanged: effects.settingsImported,
      mcpChanged: effects.mcpImported
    });
  });

  registerDesktopIpc({
    remoteAccess,
    personal,
    personalOverview,
    personalPresence,
    macNotifications,
    remoteClient,
    remoteHosts,
    preview,
    applicationImports,
    appearance,
    threadBriefs,
    state,
    projects,
    agents,
    settings,
    activity,
    getActivityPermissions,
    terminals,
    staticPreview,
    browser,
    skills,
    mcp,
    getWindow: () => mainWindow,
    ensureQuickChatWindow,
    getQuickChatWindow: () => quickChatWindow,
    quickChatContext,
    toggleQuickChat,
    bootstrap,
    updateSettingsDraftState: (draftState) => { importDraftOpen = draftState.dirty; settingsClose.updateState(draftState); },
    resolveSettingsCloseRequest: (requestId, response) => settingsClose.resolve(requestId, response)
  });
  personalPresence.subscribe(presence => sendToDesktopWindow(mainWindow, desktopIpc.personalPresenceChanged, presence));
  installApplicationMenu(() => mainWindow);
  createWindow();
  openRemoteClient = link => { if (!quitCommitted) remoteClient.openLink(link); };
  if (pendingRemotePairing) openRemoteClient(pendingRemotePairing);
  else void remoteClient.openOnLaunch().catch(() => undefined);
  pendingRemotePairing = undefined;
  remoteAccess.resume();
  // 主动问候打开时连上个人助手 Host，定时任务随之常驻；失败只影响问候，不挡启动。
  void personal.syncCheckIn().catch((error: unknown) => console.warn("[biny] 主动问候同步失败：", redactSecrets(error instanceof Error ? error.message : String(error))));
  // 清单跟着项目列表更新；上次没做完的项目任务还在跑时重新连上。
  state.onChange = () => projectTasks.publish();
  projectTasks.start();
  // Mac 通知打开时开始监听；关闭时不读通知库。
  void macNotifications.check().catch((error: unknown) => console.warn("[biny] Mac 通知监听没有启动：", redactSecrets(error instanceof Error ? error.message : String(error))));
  // 心跳打开时连上个人助手 Host（连接期间心跳让它常驻），心跳结论才能进主对话；没用过个人助手时不替用户创建。
  void (async () => {
    if (!(await configStore.load()).heartbeat.enabled || !await personal.hasMain()) return;
    await agents.connectRuntime((await personal.main()).projectId);
  })().catch((error: unknown) => console.warn("[biny] 个人助手心跳连接失败：", redactSecrets(error instanceof Error ? error.message : String(error))));
  if (process.platform === "darwin") {
    const sourceIcon = nativeImage.createFromPath(app.isPackaged
      ? path.join(process.resourcesPath, "native/tray-icon.png")
      : path.join(app.getAppPath(), "build/icon-master.png"));
    if (!sourceIcon.isEmpty()) {
      const icon = sourceIcon.resize({ width: 18, height: 18 });
      activityTray = new Tray(icon);
      activityTray.setToolTip("Biny Computer History");
      const openMainWindow = (): void => {
        if (quitCommitted) return;
        if (!mainWindow || mainWindow.isDestroyed()) createWindow();
        mainWindow?.show();
        mainWindow?.focus();
      };
      const showActivityError = (error: unknown): void => {
        dialog.showErrorBox("Computer History 操作失败", error instanceof Error ? error.message : String(error));
      };
      refreshActivityTray = (state) => {
        if (!activityTray) return;
        activityTray.setContextMenu(Menu.buildFromTemplate(activityTrayItems(state ?? activity.snapshot().state, {
          open: openMainWindow,
          toggle: () => {
            void (async () => {
              const settings = await activity.settingsSnapshot();
              await activity.updateSettings({ enabled: !settings.activity.enabled }, settings.configRevision);
              refreshActivityTray?.();
            })().catch(showActivityError);
          },
          summary: () => {
            void activity.buildReport("today").then(async (result) => {
              await showMessage(mainWindow, {
                type: "info",
                title: "今日活动摘要",
                message: "今日活动摘要",
                detail: formatActivityReportResult(result),
                buttons: ["关闭"]
              });
            }).catch(showActivityError);
          },
          settings: () => {
            openMainWindow();
            mainWindow?.webContents.send(desktopIpc.menuAction, "activity-settings");
          },
          quit: () => app.quit()
        })));
      };
      activityTray.on("click", openMainWindow);
      refreshActivityTray();
    }
  }

  const quickChatShortcut = process.platform === "darwin" ? "Command+Shift+Space" : "Ctrl+Shift+Space";
  try {
    globalShortcut.register(quickChatShortcut, () => { void toggleQuickChat(); });
  } catch {}

  app.on("activate", () => {
    handleDesktopActivation(quitCommitted, mainWindow, createWindow);
  });
  app.on("second-instance", (_event, commandLine) => {
    if (quitCommitted) return;
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    mainWindow?.show();
    mainWindow?.focus();
    const handoff = parseDesktopLaunchHandoff(commandLine);
    if (handoff) void handleHandoff(handoff);
    const pairing = findRemotePairingArgument(commandLine);
    if (pairing) openRemoteClient?.(pairing);
    const reference = parseDesktopReferenceLaunch(commandLine);
    if (reference) {
      if (mainWindow?.webContents.isLoading()) pendingReferenceOpen = reference;
      else mainWindow?.webContents.send(desktopIpc.referenceOpen, reference);
    }
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", (event) => {
    event.preventDefault();
    if (preparingQuit) return;
    preparingQuit = true;
    void (async () => {
      let confirmed = false;
      try {
        const settingsDecision = await settingsClose.request(mainWindow?.webContents, "quit");
        if (settingsDecision === "cancel") return;
        const hadRunningTasks = agents.hasRunningTasks();
        if (hadRunningTasks) {
          const response = await showMessage(mainWindow, {
            type: "warning",
            title: "退出 Biny",
            message: "退出后任务会由后台 Runtime Host 继续运行。需要桌面浏览器或人工授权的步骤可能等待你重新打开应用。",
            buttons: ["在后台继续并退出", "取消"],
            defaultId: 1,
            cancelId: 1,
            noLink: true
          });
          if (response.response !== 0) return;
        }
        confirmed = true;
        quitCommitted = true;
        mainWindow?.hide();
        if (process.platform === "darwin") app.dock?.hide();
        globalShortcut.unregisterAll();
        activityTray?.destroy();
        activityTray = undefined;
        quickChatWindow?.destroy();
        const cleanupResult = await waitForDesktopQuitCleanup(async () => {
          macNotifications.close();
          personalPresence.close();
          await remoteAccess.shutdown();
          remoteHosts.dispose();
          await applicationImports.close();
          await threadBriefs.close();
          await fs.unlink(computerDesktopEndpoint()).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; });
          windowCapture.close();
          await appshots.close();
          await computerUse?.close();
          projectTasks.stop();
          terminals.disposeAll();
          await staticPreview.disposeAll();
          await activityApi.close().catch(() => undefined);
          await activity.stop();
          await activityEmbeddingModels.close();
          try {
            await agents.detachBrowserAutomation();
          } catch {
            console.error("Desktop browser capability could not be detached before shutdown.");
          }
          await browser.dispose();
          await mcp.dispose();
          mainWindow?.destroy();
          await Promise.race([
            agents.closeAll(),
            new Promise<void>((resolve) => setTimeout(resolve, 5_000))
          ]);
        }, 5_000);
        if (cleanupResult === "timed-out") {
          console.warn("[DesktopQuit] Cleanup exceeded 5 seconds; exiting with remaining resources.");
        }
      } finally {
        if (confirmed) app.exit(0);
        else preparingQuit = false;
      }
    })().catch(() => undefined);
  });
}

interface DesktopLaunchHandoff {
  workspaceRoot: string;
  sessionId: string;
}

function parseDesktopLaunchHandoff(argv: readonly string[]): DesktopLaunchHandoff | undefined {
  const workspaceIndex = argv.indexOf("--biny-workspace");
  const sessionIndex = argv.indexOf("--biny-session");
  const workspaceRoot = workspaceIndex >= 0 ? argv[workspaceIndex + 1] : undefined;
  const sessionId = sessionIndex >= 0 ? argv[sessionIndex + 1] : undefined;
  if (!workspaceRoot || !sessionId || sessionId.includes("\0") || sessionId.length > 240) return undefined;
  return { workspaceRoot: path.resolve(workspaceRoot), sessionId };
}

function resolveActivityProject(
  projectName: string | undefined,
  candidates: readonly { name: string; path: string; missing: boolean }[]
): { name: string; path: string; missing: boolean } | undefined {
  const trimmed = projectName?.trim();
  const normalized = trimmed?.toLocaleLowerCase();
  if (!normalized) return undefined;
  const absolute = trimmed?.startsWith("/")
    ? path.resolve(trimmed).toLocaleLowerCase()
    : undefined;
  return candidates.find((project) => !project.missing && (
    project.name.trim().toLocaleLowerCase() === normalized
    || path.basename(project.path).toLocaleLowerCase() === normalized
    || absolute === path.resolve(project.path).toLocaleLowerCase()
  ));
}

/** 开发运行时 Dock 默认显示 Electron 图标，换成 Biny 图标；打包后由 icon.icns 提供。 */
function setDesktopIcon(): void {
  if (process.platform !== "darwin" || !app.dock || app.isPackaged) return;
  const icon = nativeImage.createFromPath(path.join(app.getAppPath(), "build/icon-master.png"));
  if (icon.isEmpty()) throw new Error("无法加载应用图标资源");
  app.dock.setIcon(icon);
}

async function showMessage(
  window: BrowserWindow | undefined,
  options: Electron.MessageBoxOptions
): Promise<Electron.MessageBoxReturnValue> {
  return window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
}
