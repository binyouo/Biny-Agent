import path from "node:path";
import { remoteHostNameMaxLength, type RemoteAccess } from "../../../remote/access.js";
import type { DesktopRemoteClientService } from "./DesktopRemoteClientService.js";
import { findRtk } from "../../../tools/shell/rtk.js";
import type { DesktopApplicationImports } from "./DesktopApplicationImports.js";
import { spawn } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { interactiveShellInvocation } from "../../../tools/shell/shell.js";
import { launchDetached } from "../../../utils/launchDetached.js";
import type { BrowserWindow, IpcMainInvokeEvent, MessageBoxOptions, OpenDialogOptions, SaveDialogOptions } from "electron";
import { z } from "zod";
import { localEmbeddingModelIds } from "../../../llm/embedding/types.js";
import type { DesktopThreadBriefService } from "./DesktopThreadBriefService.js";
import { agentCapabilitySelectionSchema, sessionToolSelectionSchema } from "../../../agent/capabilitySelection.js";
import { userInputResponseSchema } from "../../../runtime/userInput.js";
import { runtimeCommandOperation } from "../../../runtime/commands.js";
import { personalActionSchema, personalPermissionsSchema, personalEmojiSchema, personalQuietHoursSchema } from "../../../runtime/personalPolicy.js";
import { pluginSettingsSchema } from "../../../extensions/pluginSettings.js";
import {
  chatPersonalizationSchema,
  configRevisionSchema,
  fontPreferenceSchema,
  idSchema,
  memorySettingsSchema,
  modelConfigurationSchema,
  settingsSaveInputSchema,
  themePreferenceSchema,
  thinkingSchema
} from "./settingsSaveInputSchema.js";
import { clampFontSize } from "../../fontPreference.js";
import type { DesktopActiveView, DesktopBootstrap, DesktopRemoteHostsSnapshot, DesktopQuickChatSettings, DesktopSettingsCloseResponse, DesktopSettingsDraftState, DesktopSettingsSaveInput, DesktopSystemSettingsPane, DesktopThemePreference } from "../../protocol.js";
import { desktopIpc, type DesktopRequestChannel, type DesktopListener } from "../../protocol.js";
import type { RemoteHostService } from "../../../remoteHosts/service.js";
import { parseSshTarget } from "../../../remoteHosts/sshConfig.js";
import { ensureRemoteWorkspace } from "../../../remoteHosts/workspace.js";
import { DesktopAgentManager } from "./DesktopAgentManager.js";
import { ActivityRecorderService } from "./ActivityRecorderService.js";
import type { ActivityPermissionStatus } from "../../../activity/httpServer.js";
import { DesktopBrowserService } from "./DesktopBrowserService.js";
import { browserEnvironmentInputSchema } from "../../browserEnvironments.js";
import { openChromeExtensionManager } from "../../../browser/extensionAssets.js";
import { DesktopMcpService } from "./DesktopMcpService.js";
import { DesktopProjectService } from "./DesktopProjectService.js";
import { DesktopSkillService } from "./DesktopSkillService.js";
import { DesktopStateStore } from "./DesktopStateStore.js";
import type { AppearancePreviewCoordinator } from "../../appearanceCoordinator.js";
import { DesktopSettingsTransaction } from "./DesktopSettingsTransaction.js";
import { DesktopTerminalManager } from "./DesktopTerminalManager.js";
import type { DesktopPreviewService } from "./DesktopPreviewService.js";
import { StaticPreviewServer } from "./StaticPreviewServer.js";
import { fetchSiteIconDataUrl } from "./siteIcon.js";
import { QuickChatContextService } from "./QuickChatContextService.js";
import { runtimeMutationStartsWork } from "./settingsRuntimeGate.js";
import { sessionExportBaseName } from "../../../session/transfer.js";
import { activitySettingsPatchSchema } from "../../../activity/settings.js";
import { resolveActivityReportRange } from "../../../activity/analyzer.js";
import { readDailyMemoryNote } from "../../../activity/dailyNotes.js";
import { LocalReferenceGraph, LocalReferenceService, localReferenceKinds } from "../../../session/localReferences.js";
import { globalAgentDir } from "../../../config/paths.js";
import { DateReferenceDetailService } from "../../../session/dateReferenceDetail.js";
import { readNativeCalendar } from "../../../session/nativeCalendar.js";
import { parseLocalReferenceUri } from "../../../session/localReferences.js";
import type { AgentConfigStore } from "../../../config/store.js";
import { ConfigRevisionConflictError } from "../../../config/versioned.js";
import { loadToolModel } from "../../../llm/toolModel.js";
import { createTemporalModelExtractor } from "../../../session/temporalModelExtractor.js";
import { TemporalMemoryIndex } from "../../../session/temporalMemory.js";
import { resolveSessionFile } from "../../../session/store.js";
import type { DesktopPersonalService } from "./DesktopPersonalService.js";
import type { DesktopShell, QuickChatWindowController } from "./desktopShell.js";
import type { DesktopPersonalOverview } from "./DesktopPersonalOverview.js";

interface IpcContext {
  /** 原生窗口经专用管道调用，事件对象只由适配器创建，不从请求反序列化。 */
  nativeWindowEvent?: Electron.IpcMainInvokeEvent;
  host: DesktopShell;
  remoteAccess: RemoteAccess;
  personal: DesktopPersonalService;
  personalOverview: DesktopPersonalOverview;
  remoteClient: DesktopRemoteClientService;
  remoteHosts: RemoteHostService;
  applicationImports: DesktopApplicationImports;
  appearance: AppearancePreviewCoordinator;
  threadBriefs: DesktopThreadBriefService;
  configStore: AgentConfigStore;
  state: DesktopStateStore;
  projects: DesktopProjectService;
  agents: DesktopAgentManager;
  settings: DesktopSettingsTransaction;
  activity: ActivityRecorderService;
  getActivityPermissions(): ActivityPermissionStatus | Promise<ActivityPermissionStatus>;
  terminals: DesktopTerminalManager;
  preview: DesktopPreviewService;
  staticPreview: StaticPreviewServer;
  browser: DesktopBrowserService;
  skills: DesktopSkillService;
  mcp: DesktopMcpService;
  getWindow(): BrowserWindow | undefined;
  ensureQuickChatWindow(): QuickChatWindowController;
  getQuickChatWindow(): QuickChatWindowController | undefined;
  quickChatContext: QuickChatContextService;
  toggleQuickChat(): Promise<void>;
  bootstrap(): Promise<DesktopBootstrap>;
  updateSettingsDraftState(state: DesktopSettingsDraftState): void;
  resolveSettingsCloseRequest(requestId: string, response: DesktopSettingsCloseResponse): boolean;
}

const promptSchema = z.string().min(1).max(1_000_000);
const promptContextSchema = z.string().max(30_000).optional();
const userMessageIndexSchema = z.union([z.number().int().nonnegative(), z.string().min(1).max(512)]);
const titleSchema = z.string().trim().min(1).max(120);
const identityDocumentSchema = z.enum(["user"]);
const personalSettingsPatchSchema = z.object({
  reportResults: z.boolean().optional(), permissions: personalPermissionsSchema.partial().optional(),
  quietHours: personalQuietHoursSchema.nullable().optional(), receiptEmoji: personalEmojiSchema.nullable().optional()
}).strict();
const identityContentSchema = z.string().max(64 * 1024);
const pluginScopeSchema = z.enum(["project", "global"]).optional();
const identityReasonSchema = z.string().max(1_000).optional();
const branchNameSchema = z.string().trim().min(1).max(255);
const revisionSchema = z.string().max(200).optional();
const idempotencyKeySchema = z.string().trim().min(1).max(240).optional();
const sessionTreePageOptionsSchema = z.object({
  parentSessionId: idSchema.optional(),
  cursor: z.string().max(4_000).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  includeArchived: z.boolean().optional(),
  includePinnedSessions: z.boolean().optional(),
  sessionIds: z.array(idSchema).transform(ids => [...new Set(ids)]).optional()
}).optional();
const permissionModeSchema = z.enum(["ask", "read-only", "auto", "full-access"]);
const activeViewSchema = z.enum(["chat", "runtime"]);
const systemSettingsPaneSchema = z.enum(["screen-recording", "accessibility"]);
const goalSettingsSchema = z.object({
  isolated: z.boolean().optional(),
  personalization: chatPersonalizationSchema.optional(),
  toolSelection: sessionToolSelectionSchema.optional(),
  fastMode: z.boolean().optional()
}).strict();

const quickChatSettingsSchema = z.object({
  autoHideOnBlur: z.boolean(),
  injectScreenContext: z.boolean(),
  clickThrough: z.boolean()
}).strict();
const terminalSizeSchema = z.number().int().min(2).max(1_000);
const terminalDataSchema = z.string().max(1_000_000);
const activityQuerySchema = z.string().trim().max(500);
const activityLimitSchema = z.number().int().min(1).max(100).optional();
const activitySessionIdSchema = z.string().trim().min(1).max(128);
const activitySnapshotIdSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/u);
const activityReportDateSchema = z.string().trim().min(1).max(40).optional();
const modelLoginProviderSchema = z.enum(["claude-code", "openai-codex"]);
const settingsCredentialScopeSchema = z.object({
  projectId: idSchema,
  purpose: z.literal("model"),
  providerAlias: idSchema
}).strict();
const permissionResultSchema = z.object({
  approved: z.boolean(),
  scope: z.enum(["once", "command", "session", "tool", "path"]).optional(),
  nextMode: permissionModeSchema.optional(),
  message: z.string().max(500).optional(),
  confirmation: z.string().max(16).optional()
});
export const attachmentSchema = z.object({
  name: z.string().max(240),
  path: z.string().max(2_000),
  mimeType: z.string().max(200),
  size: z.number().int().nonnegative().max(50 * 1024 * 1024)
});
const externalUrlSchema = z.string().url().refine((value) => {
  const protocol = new URL(value).protocol;
  return protocol === "https:" || protocol === "http:";
}, "Only HTTP(S) links can be opened externally.");
const memoryContentSchema = z.string().trim().min(1).max(4_000);
const memoryTagListSchema = z.array(z.string().trim().min(1).max(120)).max(12);
const memoryQuerySchema = z.string().trim().min(1).max(2_000);
const memoryEntryIdSchema = z.string().min(1).max(512);
const localEmbeddingModelSchema = z.enum(localEmbeddingModelIds);
const memorySettingsInputSchema = z.object({
  expectedRevision: configRevisionSchema,
  settings: memorySettingsSchema
}).strict();
const memoryEntryInputSchema = z.object({
  content: memoryContentSchema,
  tags: memoryTagListSchema.optional(),
  importance: z.number().finite().optional(),
  durability: z.enum(["permanent", "temporary"]).optional(),
  rationale: z.string().trim().min(1).max(1_000).optional()
}).strict();
const memoryEntryPatchSchema = z.object({
  content: memoryContentSchema.optional(),
  tags: memoryTagListSchema.optional(),
  importance: z.number().finite().optional(),
  durability: z.enum(["permanent", "temporary"]).optional(),
  rationale: z.string().trim().min(1).max(1_000).optional()
}).strict();
const runtimeMutationSchema = z.enum([
  "plan.start",
  "session.goal.set", "session.goal.pause", "session.goal.resume", "session.goal.clear",
  "task.create", "task.start", "task.run", "task.message", "task.continue", "task.cancel", "task.approve", "task.resume", "task.retry",
  "automation.create", "automation.update", "automation.pause", "automation.resume", "automation.run", "automation.delete",
  "graph.pause", "graph.resume", "graph.cancel",
  "capability.register", "capability.replace", "capability.admit", "capability.reject", "capability.release",
  "capability.invoke", "capability.accept", "capability.start", "capability.result", "capability.chunk", "capability.fail", "capability.cancel",
  "worktree.merge", "worktree.remove"
]);
const runtimePayloadSchema = z.record(z.string(), z.unknown()).optional();
const settingsDraftStateSchema = z.object({
  dirty: z.boolean(),
  canSave: z.boolean(),
  open: z.boolean()
}).strict();
const settingsCloseResponseSchema = z.enum(["saved", "discarded", "cancelled"]);
const skillIdSchema = z.string().trim().min(1).max(128);
const skillProjectIdSchema = idSchema;
const skillFilePathSchema = z.string().trim().min(1).max(2_000);
const skillImportIdsSchema = z.array(skillIdSchema).max(256);
const mcpProjectIdSchema = idSchema.optional();
const mcpFieldMutationSchema = z.object({
  key: z.string().trim().min(1).max(200),
  action: z.enum(["set", "keep", "clear"]),
  value: z.string().max(16_000).optional()
}).strict().superRefine((field, context) => {
  if (field.action === "set" && field.value === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "set MCP 字段必须提供 value。" });
  }
});
const mcpDraftSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2_000).optional(),
  transport: z.enum(["stdio", "remote"]),
  command: z.string().trim().max(2_000).optional(),
  args: z.array(z.string().max(4_000)).max(256),
  cwd: z.string().trim().max(2_000).optional(),
  stderr: z.enum(["ignore", "inherit", "pipe"]).optional(),
  url: z.string().url().max(4_000).optional(),
  remoteProtocol: z.enum(["streamable-http", "sse"]).optional(),
  oauth: z.object({
    clientId: z.string().trim().min(1).max(2_000).optional(),
    scopes: z.array(z.string().trim().min(1).max(200)).max(32).optional(),
    redirectPort: z.number().int().min(1024).max(65535).optional()
  }).strict().optional(),
  startupTimeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  env: z.array(mcpFieldMutationSchema).max(256),
  headers: z.array(mcpFieldMutationSchema).max(256)
}).strict();

function settingsSaveRequiresIdleRuntime(input: DesktopSettingsSaveInput): boolean {
  return input.activity !== undefined
    || input.identity !== undefined
    || input.memory !== undefined
    || input.compaction !== undefined
    || input.chatParams !== undefined
    || input.permission !== undefined
    || input.webSearch !== undefined
    || input.models !== undefined
    || input.chat !== undefined;
}

export function registerDesktopIpc(context: IpcContext): void {
  const { dialog, ipc: ipcMain, nativeTheme, shell, systemPreferences } = context.host;
  const handle = <Channel extends DesktopRequestChannel>(channel: Channel, listener: DesktopListener<Channel, IpcMainInvokeEvent>): void => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, listener);
  };
  const referenceIndexRequests = new Map<string, AbortController>();
  const settings = context.settings;
  const handleRecoveryGated = <Channel extends DesktopRequestChannel>(channel: Channel, listener: DesktopListener<Channel, IpcMainInvokeEvent>): void => {
    // 泛型通道下编译器推不出参数和返回值，这里转交的就是同一个通道的处理函数。
    const listen = listener as (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<never>;
    handle(channel, async (event, ...args: unknown[]) => context.applicationImports.withRuntimeAdmission(async () => {
      await settings.assertRuntimeReady();
      return await listen(event, ...args);
    }));
  };
  handle(desktopIpc.bootstrap, async () => await context.bootstrap());
  handleRecoveryGated(desktopIpc.activitySuggestions, async () => (await context.activity.suggestions()).suggestions);

  handle(desktopIpc.openProject, async () => {
    const window = context.getWindow();
    const options: OpenDialogOptions = {
      title: "打开 Biny 项目",
      buttonLabel: "打开项目",
      properties: ["openDirectory", "createDirectory"]
    };
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    const projectPath = result.filePaths[0];
    if (result.canceled || !projectPath) return undefined;
    const project = await context.projects.createProject(projectPath);
    return await context.agents.workspaceSnapshot(project.id);
  });

  handle(desktopIpc.createEmptyProject, async (_event, siteUrl: unknown) => {
    const parsedSiteUrl = z.string().trim().max(2_048).optional().parse(siteUrl);
    const window = context.getWindow();
    const options: SaveDialogOptions = {
      title: "新建 Biny 项目",
      buttonLabel: "创建项目",
      defaultPath: "Biny 项目",
      properties: ["createDirectory", "showOverwriteConfirmation"]
    };
    const result = window
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return undefined;
    const iconDataUrl = parsedSiteUrl
      ? await fetchSiteIconDataUrl(parsedSiteUrl).catch(() => undefined)
      : undefined;
    const project = await context.projects.createEmptyProject(result.filePath, iconDataUrl);
    return await context.agents.workspaceSnapshot(project.id);
  });

  handle(desktopIpc.rtkStatus, async () => await findRtk());
  handle(desktopIpc.toolOptimizationDetail, async (_event, projectId: unknown, sessionId: unknown, toolCallId: unknown) =>
    await context.projects.toolOptimizationDetail(idSchema.parse(projectId), idSchema.parse(sessionId), idSchema.parse(toolCallId)));

  handle(desktopIpc.toolOptimizationStats, async (_event, days: unknown, projectId: unknown, sessionId: unknown, refresh: unknown) => {
    const range = z.union([z.literal(1), z.literal(7), z.literal(30), z.literal("all")]).parse(days);
    const project = idSchema.optional().parse(projectId);
    const session = idSchema.optional().parse(sessionId);
    if (session && !project) throw new Error("Session statistics require a project.");
    return await context.projects.toolOptimizationOverview(range, project, session, z.boolean().optional().parse(refresh));
  });

  handle(desktopIpc.selectProject, async (_event, projectId: unknown) => {
    return await context.agents.workspaceSnapshot(idSchema.parse(projectId), false);
  });

  handle(desktopIpc.commitSelection, async (_event, projectId: unknown, sessionId: unknown, activeView: unknown) => {
    await context.state.commitSelection(
      idSchema.parse(projectId),
      sessionId === undefined ? undefined : idSchema.parse(sessionId),
      activeViewSchema.parse(activeView)
    );
    const workspace = await context.agents.prepareWorkspace(idSchema.parse(projectId));
    if (workspace.runtimeError) throw new Error(workspace.runtimeError.message);
  });

  handle(desktopIpc.setActiveView, async (_event, activeView: unknown) => {
    await context.state.setActiveView(activeViewSchema.parse(activeView) satisfies DesktopActiveView);
  });

  handle(desktopIpc.setProjectPinned, async (_event, projectId: unknown, pinned: unknown) => {
    return await context.agents.setProjectPinned(idSchema.parse(projectId), z.boolean().parse(pinned));
  });

  handle(desktopIpc.reorderProjects, async (_event, projectIds: unknown) => {
    const ids = z.array(idSchema).parse(projectIds);
    await context.state.reorderProjects(ids);
    return context.state.projects();
  });

  handle(desktopIpc.renameProject, async (_event, projectId: unknown, name: unknown) => {
    return await context.agents.renameProject(idSchema.parse(projectId), titleSchema.parse(name));
  });

  handle(desktopIpc.removeProject, async (_event, projectId: unknown) => {
    const id = idSchema.parse(projectId);
    await context.agents.removeProject(id);
    await context.preview.dispose(id);
    return await context.bootstrap();
  });

  handle(desktopIpc.refreshProject, async (_event, projectId: unknown) => {
    return await context.agents.workspaceSnapshot(idSchema.parse(projectId), true);
  });

  handle(desktopIpc.projectGitStatus, async (_event, projectId: unknown, sessionId: unknown) => (
    await context.projects.projectGitStatus(idSchema.parse(projectId), idSchema.optional().parse(sessionId))
  ));
  handle(desktopIpc.initializeProjectGit, async (_event, projectId: unknown) => {
    const id = idSchema.parse(projectId);
    context.agents.assertProjectSettingsIdle(id, "这个项目有任务在运行，不能初始化 Git 仓库。");
    return await context.projects.initializeProjectGit(id);
  });
  handle(desktopIpc.commitProjectFiles, async (_event, projectId: unknown, input: unknown, sessionId: unknown) => {
    const id = idSchema.parse(projectId);
    context.agents.assertProjectSettingsIdle(id, "这个项目有任务在运行，不能提交文件。");
    return await context.projects.commitProjectFiles(id, z.object({ message: z.string().trim().min(1).max(10_000), paths: z.array(z.string().min(1).max(4096)).min(1).max(10_000), revision: z.string().length(64) }).strict().parse(input), idSchema.optional().parse(sessionId));
  });
  handle(desktopIpc.projectGitRemote, async (_event, projectId: unknown, action: unknown, sessionId: unknown) => {
    const id = idSchema.parse(projectId);
    context.agents.assertProjectSettingsIdle(id, "这个项目有任务在运行，不能同步 Git 远程。");
    return await context.projects.projectGitRemote(id, z.enum(["pull", "push"]).parse(action), idSchema.optional().parse(sessionId));
  });

  handle(desktopIpc.listProjectBranches, async (_event, projectId: unknown) => {
    return await context.agents.listProjectBranches(idSchema.parse(projectId));
  });

  handle(desktopIpc.switchProjectBranch, async (_event, projectId: unknown, branchName: unknown) => {
    return await context.agents.switchProjectBranch(idSchema.parse(projectId), branchNameSchema.parse(branchName));
  });

  handle(desktopIpc.createProjectBranch, async (_event, projectId: unknown, branchName: unknown) => {
    return await context.agents.createProjectBranch(idSchema.parse(projectId), branchNameSchema.parse(branchName));
  });

  handle(desktopIpc.revealProject, async (_event, projectId: unknown) => {
    shell.showItemInFolder(context.projects.requireProject(idSchema.parse(projectId)).path);
  });

  handle(desktopIpc.openProjectTerminal, async (_event, projectId: unknown) => {
    const project = context.projects.requireProject(idSchema.parse(projectId));
    if (process.platform === "win32") {
      const shell = interactiveShellInvocation();
      await launchDetached(shell.executable, shell.args, project.path);
      return;
    }
    const child = spawn("/usr/bin/open", ["-a", "Terminal", project.path], { detached: true, stdio: "ignore" });
    child.on("error", () => undefined);
    child.unref();
  });

  // 独立工作树会话操作的是自己的检出，不是项目目录。
  const checkout = async (projectId: unknown, sessionId: unknown) => await context.projects.checkout(idSchema.parse(projectId), idSchema.optional().parse(sessionId));
  handle(desktopIpc.listTerminals, async (_event, projectId: unknown, sessionId: unknown) => {
    return context.terminals.list((await checkout(projectId, sessionId)).id);
  });
  handle(desktopIpc.createTerminal, async (_event, projectId: unknown, cols: unknown, rows: unknown, slotId: unknown, expectedTerminalId: unknown, sessionId: unknown) => {
    const project = await checkout(projectId, sessionId);
    if (project.missing) throw new Error("项目目录不可用，无法打开终端。");
    return await context.terminals.create(project.id, project.path, terminalSizeSchema.parse(cols), terminalSizeSchema.parse(rows),
      z.string().min(1).max(100).optional().parse(slotId), idSchema.optional().parse(expectedTerminalId));
  });

  ipcMain.on(desktopIpc.writeTerminal, (_event, terminalId: unknown, data: unknown) => {
    const parsedId = idSchema.safeParse(terminalId);
    const parsedData = terminalDataSchema.safeParse(data);
    if (parsedId.success && parsedData.success) context.terminals.write(parsedId.data, parsedData.data);
  });

  ipcMain.on(desktopIpc.resizeTerminal, (_event, terminalId: unknown, cols: unknown, rows: unknown) => {
    const parsedId = idSchema.safeParse(terminalId);
    const parsedCols = terminalSizeSchema.safeParse(cols);
    const parsedRows = terminalSizeSchema.safeParse(rows);
    if (parsedId.success && parsedCols.success && parsedRows.success) context.terminals.resize(parsedId.data, parsedCols.data, parsedRows.data);
  });

  handle(desktopIpc.disposeTerminal, async (_event, terminalId: unknown) => {
    context.terminals.dispose(idSchema.parse(terminalId));
  });

  handleRecoveryGated(desktopIpc.startDraft, async (_event, projectId: unknown, isolation: unknown, reuseWorkspace: unknown) => {
    const id = idSchema.parse(projectId);
    const mode = z.enum(["shared", "worktree"]).optional().parse(isolation);
    const reuse = z.literal(true).optional().parse(reuseWorkspace);
    return reuse && mode !== "worktree" ? await context.agents.startDraft(id, mode, true) : await context.agents.startDraft(id, mode);
  });

  // Trace 只读磁盘，不经 AgentManager.openSession，避免抢占当前会话或启动模型运行时。
  handle(desktopIpc.readEarlierHistory, async (_event, projectId: unknown, sessionId: unknown, before: unknown) => {
    const project = context.projects.requireProject(idSchema.parse(projectId));
    return await context.projects.readEarlierHistory(project, idSchema.parse(sessionId), z.string().min(1).max(150).parse(before));
  });
  handle(desktopIpc.readSessionTrace, async (_event, projectId: unknown, sessionId: unknown) => {
    const project = context.projects.requireProject(idSchema.parse(projectId));
    return (await context.projects.openSession(project, idSchema.parse(sessionId), [], new Map())).events;
  });

  handle(desktopIpc.openSession, async (_event, projectId: unknown, sessionId: unknown) => {
    return await context.agents.openSession(idSchema.parse(projectId), idSchema.parse(sessionId));
  });

  handleRecoveryGated(desktopIpc.retryRuntime, async (_event, projectId: unknown, sessionId: unknown) => {
    return await context.agents.retryRuntime(idSchema.parse(projectId), idSchema.optional().parse(sessionId));
  });

  handle(desktopIpc.listSessionTreePage, async (_event, projectId: unknown, options: unknown) => {
    return await context.agents.listSessionTreePage(idSchema.parse(projectId), sessionTreePageOptionsSchema.parse(options) ?? {});
  });

  handle(desktopIpc.searchSessions, async (_event, query: unknown) => {
    return await context.projects.searchSessions(z.string().trim().min(1).max(4096).parse(query));
  });

  handle(desktopIpc.renameSession, async (_event, projectId: unknown, sessionId: unknown, title: unknown, expectedRevision: unknown) => {
    const parsedProjectId = idSchema.parse(projectId);
    return await context.agents.renameSession(parsedProjectId, idSchema.parse(sessionId), titleSchema.parse(title), revisionSchema.parse(expectedRevision));
  });

  handle(desktopIpc.pinSession, async (_event, projectId: unknown, sessionId: unknown, pinned: unknown, expectedRevision: unknown) => {
    const parsedProjectId = idSchema.parse(projectId);
    return await context.agents.pinSession(parsedProjectId, idSchema.parse(sessionId), z.boolean().parse(pinned), revisionSchema.parse(expectedRevision));
  });

  handle(desktopIpc.archiveSession, async (_event, projectId: unknown, sessionId: unknown, archived: unknown, expectedRevision: unknown) => {
    const parsedProjectId = idSchema.parse(projectId);
    return await context.agents.archiveSession(parsedProjectId, idSchema.parse(sessionId), z.boolean().parse(archived), revisionSchema.parse(expectedRevision));
  });

  handle(desktopIpc.setSessionFastMode, async (_event, projectId: unknown, sessionId: unknown, fastMode: unknown, expectedRevision: unknown) => {
    const parsedProjectId = idSchema.parse(projectId);
    return await context.agents.setSessionFastMode(parsedProjectId, idSchema.parse(sessionId), z.boolean().parse(fastMode), revisionSchema.parse(expectedRevision));
  });

  handle(desktopIpc.setSessionToolSelection, async (_event, projectId: unknown, sessionId: unknown, selection: unknown) => {
    const parsedProjectId = idSchema.parse(projectId);
    return await context.agents.setSessionToolSelection(parsedProjectId, idSchema.parse(sessionId), sessionToolSelectionSchema.parse(selection));
  });

  handle(desktopIpc.markSessionRead, async (_event, projectId: unknown, sessionId: unknown, expectedRevision: unknown) => {
    const parsedProjectId = idSchema.parse(projectId);
    return await context.agents.markSessionRead(parsedProjectId, idSchema.parse(sessionId), revisionSchema.parse(expectedRevision));
  });

  handle(desktopIpc.duplicateSession, async (_event, projectId: unknown, sessionId: unknown) => {
    return await context.agents.duplicateSession(idSchema.parse(projectId), idSchema.parse(sessionId));
  });

  handle(desktopIpc.confirmSessionDeletion, async (_event, targets: unknown, confirm: unknown) => {
    const parsed = z.array(z.object({ projectId: idSchema, sessionId: idSchema })).min(1).max(500).parse(targets);
    const unique = [...new Map(parsed.map(target => [`${target.projectId}\0${target.sessionId}`, target])).values()];
    if (z.boolean().default(true).parse(confirm)) {
      const options: MessageBoxOptions = {
        type: "warning", title: "删除会话",
        message: unique.length === 1 ? "确定要删除这个会话吗？" : `确定要删除选中的 ${unique.length} 个会话吗？`,
        detail: "会删除会话记录，不会删除项目文件。此操作无法撤销。",
        buttons: ["删除", "取消"], defaultId: 1, cancelId: 1, noLink: true
      };
      const window = context.getWindow();
      const confirmation = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
      return confirmation.response === 0;
    }
    return true;
  });

  handle(desktopIpc.deleteSessions, async (_event, targets: unknown) => {
    const parsed = z.array(z.object({ projectId: idSchema, sessionId: idSchema })).min(1).max(500).parse(targets);
    return await context.agents.deleteSessions(parsed);
  });

  handle(desktopIpc.exportSession, async (_event, projectId: unknown, sessionId: unknown, format: unknown) => {
    const parsedProjectId = idSchema.parse(projectId);
    const parsedSessionId = idSchema.parse(sessionId);
    const exportFormat = z.enum(["biny", "claude"]).parse(format);
    context.projects.requireProject(parsedProjectId);
    const baseName = sessionExportBaseName(parsedSessionId);
    const defaultFileName = exportFormat === "claude" ? `${baseName}.claude.jsonl` : `${baseName}.biny.json`;
    const options: SaveDialogOptions = {
      title: exportFormat === "claude" ? "导出为 Claude Code 会话" : "导出会话包",
      defaultPath: defaultFileName,
      filters: exportFormat === "claude"
        ? [{ name: "Claude Code 会话", extensions: ["jsonl"] }]
        : [{ name: "Biny 会话包", extensions: ["json"] }]
    };
    const window = context.getWindow();
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return;
    return await context.agents.exportSession(parsedProjectId, parsedSessionId, exportFormat, result.filePath);
  });

  handle(desktopIpc.applicationImports, async () => await context.applicationImports.snapshot());
  handle(desktopIpc.previewApplicationImport, async (_event, source: unknown) => {
    const parsedSource = z.enum(["claude", "codex", "chatgpt"]).parse(source);
    if (parsedSource !== "chatgpt") return await context.applicationImports.preview(parsedSource);
    const options: OpenDialogOptions = { title: "选择 ChatGPT 导出 JSON", filters: [{ name: "ChatGPT 导出", extensions: ["json"] }], properties: ["openFile"] };
    const window = context.getWindow();
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return undefined;
    return await context.applicationImports.preview(parsedSource, result.filePaths[0]);
  });
  handle(desktopIpc.runApplicationImport, async (_event, input: unknown) => {
    const parsed = z.object({ previewId: idSchema, itemIds: z.array(z.string().min(1).max(300)).min(1).max(10_000), projectId: idSchema }).strict().parse(input);
    const project = context.projects.requireProject(parsed.projectId);
    const workspaceRoot = await context.projects.dataRoot(project);
    return await context.applicationImports.run({ previewId: parsed.previewId, itemIds: parsed.itemIds, workspaceRoot });
  });
  handle(desktopIpc.configureApplicationImportSync, async (_event, input: unknown) => {
    const parsed = z.object({ previewId: idSchema, itemIds: z.array(z.string().min(1).max(300)).max(10_000), projectId: idSchema }).strict().parse(input);
    const workspaceRoot = await context.projects.dataRoot(context.projects.requireProject(parsed.projectId));
    return await context.applicationImports.configureSyncSelection({ previewId: parsed.previewId, itemIds: parsed.itemIds, workspaceRoot });
  });
  handle(desktopIpc.setApplicationImportSync, async (_event, enabled: unknown) => await context.applicationImports.setSyncEnabled(z.boolean().parse(enabled)));
  handle(desktopIpc.syncApplicationImports, async () => await context.applicationImports.sync());

  handle(desktopIpc.importSession, async (_event, projectId: unknown) => {
    const parsedProjectId = idSchema.parse(projectId);
    const options: OpenDialogOptions = {
      title: "导入会话",
      filters: [
        { name: "会话文件 (Biny / Claude Code / Codex / ChatGPT)", extensions: ["json", "jsonl"] },
        { name: "全部文件", extensions: ["*"] }
      ],
      properties: ["openFile"]
    };
    const window = context.getWindow();
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const sourcePath = result.filePaths[0];
    if (result.canceled || !sourcePath) return;
    return await context.agents.importSession(parsedProjectId, sourcePath);
  });

  handleRecoveryGated(desktopIpc.preparePrompt, async (_event, projectId: unknown) => {
    await context.agents.preparePrompt(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.sendPrompt, async (_event, projectId: unknown, sessionId: unknown, input: unknown, attachments: unknown, delivery: unknown, personalization: unknown, idempotencyKey: unknown, promptContext: unknown, capabilitySelection: unknown, fastMode: unknown, expectedRunId: unknown) => {
    return await context.agents.sendPrompt(
      idSchema.parse(projectId),
      sessionId === undefined ? undefined : idSchema.parse(sessionId),
      promptSchema.parse(input),
      z.array(attachmentSchema).max(20).parse(attachments),
      z.enum(["steer", "queue"]).optional().parse(delivery),
      chatPersonalizationSchema.optional().parse(personalization),
      idempotencyKeySchema.parse(idempotencyKey),
      promptContextSchema.parse(promptContext),
      capabilitySelection === undefined ? undefined : agentCapabilitySelectionSchema.parse(capabilitySelection),
      z.boolean().optional().parse(fastMode),
      delivery === "steer" ? idSchema.parse(expectedRunId) : undefined
    );
  });

  handleRecoveryGated(desktopIpc.mutateQueuedMessage, async (_event, projectId: unknown, sessionId: unknown, action: unknown, mutation: unknown) => {
    const parsedMutation = z.object({
      messageId: idSchema.optional(),
      input: z.string().max(1_000_000).optional(),
      targetMessageId: idSchema.optional(),
      placeAfter: z.boolean().optional()
    }).optional().parse(mutation);
    await context.agents.mutateQueuedMessage(
      idSchema.parse(projectId),
      idSchema.parse(sessionId),
      z.enum(["update", "remove", "move", "steer", "send-all"]).parse(action),
      parsedMutation
    );
  });

  handle(desktopIpc.toolCatalog, async (_event, projectId: unknown) => await context.agents.toolCatalog(idSchema.parse(projectId)));

  handleRecoveryGated(desktopIpc.resumeInterruptedTurn, async (_event, projectId: unknown, sessionId: unknown) => {
    return await context.agents.resumeInterruptedTurn(idSchema.parse(projectId), idSchema.parse(sessionId));
  });

  handleRecoveryGated(desktopIpc.editPrompt, async (_event, projectId: unknown, sessionId: unknown, userMessageIndex: unknown, input: unknown, attachments: unknown, idempotencyKey: unknown) => {
    return await context.agents.editPrompt(
      idSchema.parse(projectId),
      idSchema.parse(sessionId),
      userMessageIndexSchema.parse(userMessageIndex),
      promptSchema.parse(input),
      z.array(attachmentSchema).max(20).parse(attachments),
      idempotencyKeySchema.parse(idempotencyKey)
    );
  });

  handleRecoveryGated(desktopIpc.retryPrompt, async (_event, projectId: unknown, sessionId: unknown, targetMessageId: unknown, input: unknown, attachments: unknown, idempotencyKey: unknown) => {
    return await context.agents.retryPrompt(
      idSchema.parse(projectId),
      idSchema.parse(sessionId),
      idSchema.parse(targetMessageId),
      promptSchema.parse(input),
      z.array(attachmentSchema).max(20).parse(attachments),
      idempotencyKeySchema.parse(idempotencyKey)
    );
  });

  handleRecoveryGated(desktopIpc.switchMessageVersion, async (_event, projectId: unknown, sessionId: unknown, messageId: unknown, direction: unknown) => {
    return await context.agents.switchMessageVersion(
      idSchema.parse(projectId),
      idSchema.parse(sessionId),
      idSchema.parse(messageId),
      z.enum(["prev", "next"]).parse(direction)
    );
  });

  handle(desktopIpc.cancelRun, async (_event, projectId: unknown, runId: unknown) => {
    await context.agents.cancelRun(idSchema.parse(projectId), idSchema.parse(runId));
  });


  handle(desktopIpc.runSlashCommand, async (_event, projectId: unknown, sessionId: unknown, command: unknown, draftSettings: unknown) => {
    const operation = typeof command === "string" ? runtimeCommandOperation(command) : undefined;
    if (!["session.goal.get", "session.goal.pause", "session.goal.clear"].includes(operation ?? "")) await settings.assertRuntimeReady();
    return await context.agents.runSlashCommand(
      idSchema.parse(projectId),
      sessionId === undefined ? undefined : idSchema.parse(sessionId),
      z.string().trim().min(1).max(operation === "session.goal.set" ? 21_000 : 200).parse(command),
      goalSettingsSchema.optional().parse(draftSettings)
    );
  });

  handleRecoveryGated(desktopIpc.runInspectorCommand, async (_event, projectId: unknown, owner: unknown, kind: unknown, input: unknown, history: unknown) => {
    return await context.agents.runInspectorCommand(
      idSchema.parse(projectId),
      z.string().min(1).max(300).parse(owner),
      z.enum(["review", "side-chat"]).parse(kind),
      z.string().max(8_000).parse(input),
      z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(32_000) })).max(20).parse(history)
    );
  });

  handleRecoveryGated(desktopIpc.resolvePermission, async (_event, projectId: unknown, requestId: unknown, result: unknown) => {
    await context.agents.resolvePermission(idSchema.parse(projectId), idSchema.parse(requestId), permissionResultSchema.parse(result));
  });

  handleRecoveryGated(desktopIpc.answerUserInput, async (_event, projectId: unknown, sessionId: unknown, runId: unknown, toolCallId: unknown, response: unknown) => {
    await context.agents.answerUserInput(idSchema.parse(projectId), idSchema.parse(sessionId), idSchema.parse(runId), idSchema.parse(toolCallId), userInputResponseSchema.parse(response));
  });

  handleRecoveryGated(desktopIpc.setPermissionMode, async (_event, projectId: unknown, mode: unknown) => {
    return await context.agents.setPermissionMode(idSchema.parse(projectId), permissionModeSchema.parse(mode));
  });

  handleRecoveryGated(desktopIpc.switchModel, async (_event, projectId: unknown, alias: unknown, thinking: unknown) => {
    return await context.agents.switchModel(idSchema.parse(projectId), idSchema.parse(alias), thinkingSchema.parse(thinking));
  });

  handleRecoveryGated(desktopIpc.testModelConfiguration, async (_event, projectId: unknown, configuration: unknown) => {
    return await context.agents.testModelConfiguration(idSchema.parse(projectId), modelConfigurationSchema.parse(configuration));
  });

  handleRecoveryGated(desktopIpc.testToolModel, async (_event, projectId: unknown) => {
    return await context.agents.testToolModel(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.readModelApiKey, async (_event, projectId: unknown, providerAlias: unknown) => {
    return await context.agents.readModelApiKey(idSchema.parse(projectId), idSchema.parse(providerAlias));
  });

  handle(desktopIpc.fetchModelCatalog, async (_event, projectId: unknown, providerAlias: unknown, force: unknown) => {
    return await context.agents.fetchModelCatalog(idSchema.parse(projectId), idSchema.parse(providerAlias), force === true);
  });

  handle(desktopIpc.startModelLogin, async (_event, projectId: unknown, provider: unknown) => {
    return await context.agents.startModelLogin(idSchema.parse(projectId), modelLoginProviderSchema.parse(provider));
  });

  handle(desktopIpc.cancelModelLogin, async (_event, projectId: unknown, provider: unknown, authRequestId: unknown) => {
    await context.agents.cancelModelLogin(idSchema.parse(projectId), modelLoginProviderSchema.parse(provider), idSchema.parse(authRequestId));
  });

  handleRecoveryGated(desktopIpc.compact, async (_event, projectId: unknown, hint: unknown) => {
    return await context.agents.compact(idSchema.parse(projectId), hint === undefined ? undefined : z.string().max(2_000).parse(hint));
  });

  handleRecoveryGated(desktopIpc.taskInspection, async (_event, projectId: unknown, sessionId: unknown, taskRunId: unknown, options: unknown) => {
    const parsed = z.object({ attemptId: idSchema.optional(), afterSequence: z.number().int().nonnegative().optional(),
      afterRevision: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(1000).optional(), summary: z.boolean().optional() }).strict().optional().parse(options);
    return await context.agents.taskInspection(idSchema.parse(projectId), idSchema.parse(sessionId), idSchema.parse(taskRunId), parsed);
  });

  handleRecoveryGated(desktopIpc.readBackgroundProcessOutput, async (_event, projectId: unknown, sessionId: unknown, processId: unknown, options: unknown) => {
    const parsed = z.object({
      offset: z.number().int().nonnegative().optional(),
      maxBytes: z.number().int().min(1).max(256 * 1024).optional(),
      fromEnd: z.boolean().optional()
    }).strict().optional().parse(options);
    return await context.agents.readBackgroundProcessOutput(
      idSchema.parse(projectId),
      idSchema.parse(sessionId),
      z.string().uuid().parse(processId),
      parsed
    );
  });

  handle(desktopIpc.stopBackgroundProcess, async (_event, projectId: unknown, sessionId: unknown, processId: unknown) => {
    return await context.agents.stopBackgroundProcess(
      idSchema.parse(projectId),
      idSchema.parse(sessionId),
      z.string().uuid().parse(processId)
    );
  });

  handleRecoveryGated(desktopIpc.runtimeProjection, async (_event, projectId: unknown) => {
    return await context.agents.runtimeProjection(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.planProjection, async (_event, projectId: unknown, sessionId: unknown) => {
    return await context.agents.planProjection(idSchema.parse(projectId), idSchema.parse(sessionId));
  });

  handleRecoveryGated(desktopIpc.automationOverview, async () => await context.agents.automationOverview());
  handle(desktopIpc.runtimeMutation, async (_event, projectId: unknown, operation: unknown, payload: unknown) => {
    const parsedOperation = runtimeMutationSchema.parse(operation);
    if (runtimeMutationStartsWork(parsedOperation)) await settings.assertRuntimeReady();
    const id = idSchema.parse(projectId);
    const input = runtimePayloadSchema.parse(payload) ?? {};
    const worktree = /^worktree\./u.test(parsedOperation) ? await context.projects.checkout(id, idSchema.parse(input.sessionId)) : undefined;
    const result = await context.agents.runtimeMutation(id, parsedOperation, input);
    // 工作树目录已经删除，留在里面的终端和预览只会报错。
    if (worktree && worktree.id !== (await context.projects.checkout(id, idSchema.parse(input.sessionId))).id) await context.preview.dispose(worktree.id);
    return result;
  });

  handleRecoveryGated(desktopIpc.runtimeEvents, async (_event, projectId: unknown, afterSequence: unknown, limit: unknown) => {
    return await context.agents.runtimeEvents(
      idSchema.parse(projectId),
      afterSequence === undefined ? undefined : z.number().int().nonnegative().parse(afterSequence),
      limit === undefined ? undefined : z.number().int().min(1).max(1_000).parse(limit)
    );
  });

  const assertBrowserSender = (event: Electron.IpcMainInvokeEvent): void => {
    if (context.nativeWindowEvent && event === context.nativeWindowEvent) return;
    const host = context.getWindow();
    if (!host || event.sender !== host.webContents || event.senderFrame !== host.webContents.mainFrame) throw new Error("浏览器面板只接受主窗口请求。");
  };
  handle(desktopIpc.startProjectPreview, async (event, projectId: unknown, entry: unknown, sessionId: unknown) => {
    assertBrowserSender(event);
    return await context.preview.start(idSchema.parse(projectId), z.string().min(1).max(2_000).optional().parse(entry), idSchema.optional().parse(sessionId));
  });
  handle(desktopIpc.projectPreviewAvailability, async (event, projectId: unknown, sessionId: unknown) => {
    assertBrowserSender(event);
    return await context.projects.projectPreviewAvailability(idSchema.parse(projectId), idSchema.optional().parse(sessionId));
  });
  handle(desktopIpc.projectPreviewStatus, async (event, projectId: unknown, sessionId: unknown) => {
    assertBrowserSender(event);
    return await context.preview.status(idSchema.parse(projectId), idSchema.optional().parse(sessionId));
  });
  handle(desktopIpc.stopProjectPreview, async (event, projectId: unknown, sessionId: unknown) => {
    assertBrowserSender(event);
    await context.preview.stop(idSchema.parse(projectId), idSchema.optional().parse(sessionId));
  });
  handle(desktopIpc.browserSnapshot, (event, projectId: unknown) => {
    assertBrowserSender(event); const project = context.projects.requireProject(idSchema.parse(projectId));
    return context.browser.browserSnapshot(project.id);
  });
  handle(desktopIpc.browserEnvironments, (event) => {
    assertBrowserSender(event);
    return context.browser.browserEnvironmentSnapshot();
  });
  handle(desktopIpc.browserEnvironmentCreate, async (event, input: unknown) => {
    assertBrowserSender(event);
    return await context.browser.createBrowserEnvironment(browserEnvironmentInputSchema.parse(input));
  });
  handle(desktopIpc.browserEnvironmentUpdate, async (event, id: unknown, input: unknown) => {
    assertBrowserSender(event);
    return await context.browser.updateBrowserEnvironment(z.string().uuid().parse(id), browserEnvironmentInputSchema.parse(input));
  });
  handle(desktopIpc.browserEnvironmentDelete, async (event, id: unknown) => {
    assertBrowserSender(event);
    await context.browser.deleteBrowserEnvironment(z.string().uuid().parse(id));
  });
  handle(desktopIpc.browserEnvironmentClear, async (event, id: unknown) => {
    assertBrowserSender(event);
    await context.browser.clearBrowserEnvironment(z.string().uuid().parse(id));
  });
  handle(desktopIpc.browserEnvironmentImportCookies, async (event, sourceId: unknown, targetId: unknown) => {
    assertBrowserSender(event);
    return await context.browser.importBrowserEnvironmentCookies(z.string().min(1).max(64).parse(sourceId), z.string().uuid().parse(targetId));
  });
  handle(desktopIpc.browserRelayStatus, (event) => {
    assertBrowserSender(event);
    return context.browser.relayStatus();
  });
  handle(desktopIpc.remoteAccessStatus, event => {
    assertBrowserSender(event);
    return context.remoteAccess.status();
  });
  handleRecoveryGated(desktopIpc.personalMain, async (event) => {
    assertBrowserSender(event);
    return await context.personal.main();
  });
  handle(desktopIpc.personalSettings, async (event) => {
    assertBrowserSender(event);
    return await context.personal.settings();
  });
  handleRecoveryGated(desktopIpc.personalUpdateSettings, async (event, patch: unknown) => {
    assertBrowserSender(event);
    return await context.personal.updateSettings(personalSettingsPatchSchema.parse(patch));
  });
  handleRecoveryGated(desktopIpc.personalSetCheckIn, async (event, enabled: unknown) => {
    assertBrowserSender(event);
    return await context.personal.setCheckIn(z.boolean().parse(enabled));
  });
  handleRecoveryGated(desktopIpc.personalSetMain, async (event, projectId: unknown, sessionId: unknown) => {
    assertBrowserSender(event);
    return await context.personal.setMain(z.string().min(1).parse(projectId), z.string().min(1).parse(sessionId));
  });
  handleRecoveryGated(desktopIpc.personalNewMain, async (event) => {
    assertBrowserSender(event);
    return await context.personal.newMain();
  });
  handle(desktopIpc.personalPastMains, async (event) => {
    assertBrowserSender(event);
    return await context.personal.pastMains();
  });
  handle(desktopIpc.personalOverview, async (event) => {
    assertBrowserSender(event);
    return await context.personalOverview.overview();
  });
  handleRecoveryGated(desktopIpc.personalAction, async (event, action: unknown) => {
    assertBrowserSender(event);
    await context.personalOverview.act(personalActionSchema.parse(action));
  });
  handle(desktopIpc.personalPreferences, async (event) => {
    assertBrowserSender(event);
    return await context.personalOverview.preferences();
  });
  handleRecoveryGated(desktopIpc.personalAddPreference, async (event, text: unknown) => {
    assertBrowserSender(event);
    return await context.personalOverview.addPreference(z.string().trim().min(1).max(200).parse(text));
  });
  handleRecoveryGated(desktopIpc.personalRemovePreference, async (event, id: unknown) => {
    assertBrowserSender(event);
    return await context.personalOverview.removePreference(z.string().regex(/^pref-[a-f0-9]{8}$/u).parse(id));
  });
  handleRecoveryGated(desktopIpc.messageReact, async (event, projectId: unknown, sessionId: unknown, messageId: unknown, emoji: unknown, remove: unknown) => {
    assertBrowserSender(event);
    return await context.agents.messageReact(z.string().min(1).parse(projectId), z.string().min(1).max(200).parse(sessionId),
      z.string().min(1).max(200).parse(messageId), z.string().min(1).max(16).parse(emoji), z.boolean().parse(remove));
  });
  handleRecoveryGated(desktopIpc.remoteAccessStart, (event) => {
    assertBrowserSender(event);
    return context.remoteAccess.start();
  });
  handle(desktopIpc.remoteAccessSetRelay, async (event, relay: unknown) => {
    assertBrowserSender(event);
    return await context.remoteAccess.setRelay(z.string().trim().min(1).max(2048).nullable().parse(relay) ?? undefined);
  });
  handle(desktopIpc.remoteAccessSetToken, async (event, token: unknown) => {
    assertBrowserSender(event);
    return await context.remoteAccess.setToken(z.string().trim().min(1).max(8192).nullable().parse(token) ?? undefined);
  });
  handle(desktopIpc.remoteAccessStop, async event => {
    assertBrowserSender(event);
    return await context.remoteAccess.stop();
  });
  handle(desktopIpc.remoteAccessRegenerate, async event => {
    assertBrowserSender(event);
    return await context.remoteAccess.regenerate();
  });
  handle(desktopIpc.remoteAccessSetHostName, (event, name: unknown) => {
    assertBrowserSender(event);
    return context.remoteAccess.setHostName(z.string().max(remoteHostNameMaxLength * 4).parse(name));
  });
  handle(desktopIpc.remoteAccessRemoveDevice, (event, deviceId: unknown) => {
    assertBrowserSender(event);
    return context.remoteAccess.removeDevice(z.string().min(1).max(200).parse(deviceId));
  });
  handle(desktopIpc.remoteAccessSetRemoteControl, (event, deviceId: unknown, policy: unknown) => {
    assertBrowserSender(event);
    return context.remoteAccess.setRemoteControl(z.string().min(1).max(200).parse(deviceId), z.enum(["ask", "always"]).parse(policy));
  });
  handle(desktopIpc.remoteClientStatus, event => {
    assertBrowserSender(event);
    return context.remoteClient.status();
  });
  handle(desktopIpc.remoteClientOpen, async (event, input: unknown) => {
    assertBrowserSender(event);
    const parsed = z.union([
      z.object({ link: z.string().trim().min(1).max(4096), remember: z.boolean() }).strict(),
      z.object({ hostId: z.string().uuid() }).strict()
    ]).parse(input);
    return await context.remoteClient.open(parsed);
  });
  handle(desktopIpc.remoteClientForget, async (event, hostId: unknown) => {
    assertBrowserSender(event);
    return await context.remoteClient.forget(z.string().uuid().parse(hostId));
  });
  handle(desktopIpc.remoteClientSetOpenOnLaunch, async (event, mode: unknown) => {
    assertBrowserSender(event);
    return await context.remoteClient.setOpenOnLaunch(z.enum(["none", "last"]).parse(mode));
  });
  const remoteHostsSnapshot = async (): Promise<DesktopRemoteHostsSnapshot> => {
    const [hosts, candidates] = await Promise.all([context.remoteHosts.list(), context.remoteHosts.sshConfigCandidates()]);
    const added = new Set(hosts.map(host => host.sshTarget));
    return {
      hosts: hosts.map(host => ({ id: host.id, name: host.name, sshTarget: host.sshTarget, port: host.port, projectCount: host.projectCount,
        status: { state: host.status.state, error: host.status.error, latencyMs: host.status.latencyMs } })),
      sshConfig: candidates.filter(candidate => !added.has(candidate.alias))
    };
  };
  const remoteHostId = z.string().uuid();
  handle(desktopIpc.remoteHosts, async event => {
    assertBrowserSender(event);
    return await remoteHostsSnapshot();
  });
  handle(desktopIpc.remoteHostCreate, async (event, input: unknown) => {
    assertBrowserSender(event);
    const parsed = z.object({ sshTarget: z.string().trim().min(1).max(300), name: z.string().trim().min(1).max(120).optional() }).strict().parse(input);
    const target = parseSshTarget(parsed.sshTarget);
    await context.remoteHosts.create({ sshTarget: target.target, port: target.port, name: parsed.name });
    return await remoteHostsSnapshot();
  });
  handle(desktopIpc.remoteHostRemove, async (event, hostId: unknown) => {
    assertBrowserSender(event);
    await context.remoteHosts.remove(remoteHostId.parse(hostId));
    return await remoteHostsSnapshot();
  });
  handle(desktopIpc.remoteHostTest, async (event, hostId: unknown) => {
    assertBrowserSender(event);
    // 连接失败记在主机状态里，列表照常返回，由界面显示原因。
    await context.remoteHosts.test(remoteHostId.parse(hostId)).catch(() => undefined);
    return await remoteHostsSnapshot();
  });
  handle(desktopIpc.remoteHostBrowse, async (event, hostId: unknown, dir: unknown) => {
    assertBrowserSender(event);
    return await context.remoteHosts.browse(remoteHostId.parse(hostId), z.string().min(1).max(4096).optional().parse(dir));
  });
  handle(desktopIpc.remoteHostOpenProject, async (event, hostId: unknown, dir: unknown) => {
    assertBrowserSender(event);
    const id = remoteHostId.parse(hostId);
    // 先在主机上确认目录存在并取得规范路径，同一目录换种写法也落到同一项目。
    const listing = await context.remoteHosts.browse(id, z.string().min(1).max(4096).parse(dir));
    const host = await context.remoteHosts.require(id);
    const root = await ensureRemoteWorkspace({ hostId: id, path: listing.path });
    const project = await context.projects.createProject(root, undefined, `${path.posix.basename(listing.path) || listing.path} · ${host.name}`);
    return await context.agents.workspaceSnapshot(project.id);
  });
  handle(desktopIpc.browserRelayInstall, async (event) => {
    assertBrowserSender(event);
    const { extensionPath } = await context.browser.installRelay();
    const error = await shell.openPath(extensionPath);
    if (error) throw new Error("扩展目录无法打开，请运行 biny browser setup 查看路径。");
    return { extensionPath };
  });
  handle(desktopIpc.browserRelayOpenChrome, async (event) => {
    assertBrowserSender(event);
    await openChromeExtensionManager();
  });
  handle(desktopIpc.browserRelaySetup, async (event, regenerate: unknown) => {
    assertBrowserSender(event);
    return await context.browser.setupRelay(z.boolean().optional().parse(regenerate));
  });
  handle(desktopIpc.browserRelayDisconnect, async (event) => {
    assertBrowserSender(event);
    await context.browser.disconnectRelay();
  });
  handle(desktopIpc.browserAction, async (event, projectId: unknown, action: unknown) => {
    assertBrowserSender(event); const project = context.projects.requireProject(idSchema.parse(projectId));
    return await context.browser.applyBrowserAction(project.id, action);
  });
  handle(desktopIpc.browserInspect, async (event, projectId: unknown, tabId: unknown, enabled: unknown) => {
    assertBrowserSender(event); const project = context.projects.requireProject(idSchema.parse(projectId));
    await context.browser.inspectEmbeddedPage(project.id, idSchema.parse(tabId), z.boolean().parse(enabled));
    return context.browser.browserSnapshot(project.id);
  });
  handleRecoveryGated(desktopIpc.browserCapture, async (event, projectId: unknown, tabId: unknown, selection: unknown) => {
    assertBrowserSender(event); const project = context.projects.requireProject(idSchema.parse(projectId));
    const content = await context.browser.captureEmbeddedPage(project.id, idSchema.parse(tabId), z.boolean().optional().parse(selection));
    const graph = new LocalReferenceGraph(globalAgentDir(), referenceService());
    try { return await graph.createScratch(content, project.id); } finally { graph.close(); }
  });
  handle(desktopIpc.browserBounds, (event, projectId: unknown, tabId: unknown, bounds: unknown) => {
    assertBrowserSender(event); const project = context.projects.requireProject(idSchema.parse(projectId));
    const coordinate = z.number().finite().min(-20_000).max(20_000);
    context.browser.showEmbeddedBrowser(project.id, idSchema.parse(tabId), z.object({ x: coordinate, y: coordinate, width: coordinate.nonnegative(), height: coordinate.nonnegative() }).strict().optional().parse(bounds));
  });

  handle(desktopIpc.openBrowser, async (_event, url: unknown, purpose: unknown) => {
    const target = url === undefined ? undefined : externalUrlSchema.parse(url);
    const kind = z.enum(["google", "xiaohongshu", "webfetch"]).optional().parse(purpose);
    if (kind) {
      context.agents.assertNoRunningTasks("任务运行期间不能修改网站登录状态。");
      await context.browser.openSettings(target ?? "https://www.google.com/", kind);
      return;
    }
    const projectId = context.state.activeProjectId();
    const host = context.getWindow();
    if (projectId && host) {
      context.projects.requireProject(projectId);
      context.browser.browserAction(projectId, { type: "new", url: target });
      host.webContents.send(desktopIpc.browserOpenRequest, projectId);
    } else await context.browser.open(target);
  });

  handle(desktopIpc.cookieJarStatus, async () => await context.browser.status());

  handle(desktopIpc.exportCookies, async () => {
    context.agents.assertNoRunningTasks("任务运行期间不能导出 Cookie。");
    return await context.browser.exportXiaohongshuCookies();
  });

  handle(desktopIpc.importCookies, async () => {
    context.agents.assertNoRunningTasks("任务运行期间不能导入 Cookie。");
    return await context.browser.importXiaohongshuCookies();
  });
  handle(desktopIpc.listBrowserProfiles, async (event) => {
    assertBrowserSender(event);
    return await context.browser.listProfiles();
  });
  handle(desktopIpc.importBrowserProfile, async (event, profileId: unknown) => {
    assertBrowserSender(event);
    context.agents.assertNoRunningTasks("任务运行期间不能导入浏览器登录态。");
    return await context.browser.importProfile(z.string().min(1).max(100).parse(profileId));
  });

  handle(desktopIpc.clearCookies, async () => {
    context.agents.assertNoRunningTasks("任务运行期间不能清除 Cookie。");
    const options: MessageBoxOptions = {
      type: "warning",
      title: "清除 Cookie",
      message: "确定要清除小红书 Cookie 吗？",
      detail: "小红书搜索将退出登录，其他网站的登录状态不受影响。",
      buttons: ["清除", "取消"],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    };
    const window = context.getWindow();
    const confirmation = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    if (confirmation.response !== 0) return await context.browser.xiaohongshuCookieStatus();
    context.agents.assertNoRunningTasks("任务运行期间不能清除 Cookie。");
    return await context.browser.clearXiaohongshuCookies();
  });

  handleRecoveryGated(desktopIpc.personalizationOverview, async (_event, projectId: unknown, sessionId: unknown) => {
    return await context.agents.personalizationOverview(
      idSchema.parse(projectId),
      sessionId === undefined ? undefined : idSchema.parse(sessionId)
    );
  });

  handleRecoveryGated(desktopIpc.saveChatPersonalization, async (_event, projectId: unknown, sessionId: unknown, input: unknown, expectedRevision: unknown) => {
    return await context.agents.saveChatPersonalization(
      idSchema.parse(projectId),
      idSchema.parse(sessionId),
      chatPersonalizationSchema.parse(input),
      configRevisionSchema.parse(expectedRevision)
    );
  });

  handleRecoveryGated(desktopIpc.memoryOverview, async (_event, projectId: unknown) => {
    return await context.agents.memoryOverview(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.memoryStats, async (_event, projectId: unknown) => {
    return await context.agents.memoryStats(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.memoryEntries, async (_event, projectId: unknown, offset: unknown, limit: unknown, includeArchived: unknown, origin: unknown) => {
    return await context.agents.memoryEntries(
      idSchema.parse(projectId),
      typeof offset === "number" && Number.isInteger(offset) && offset >= 0 ? offset : 0,
      typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? limit : 20,
      includeArchived === true,
      origin === "activity" || origin === "other" ? origin : undefined
    );
  });

  const referenceService = (sessionId?: string): LocalReferenceService => new LocalReferenceService({ projects: context.state.projects(),
    sessionRoot: id => context.projects.dataRoot(context.projects.requireProject(id)),
    fileRoot: async id => (await context.projects.checkout(id, sessionId)).path,
    runtimeEntries: async (id, kind) => await context.agents.referenceEntries(id, kind) });
  handleRecoveryGated(desktopIpc.referenceKinds, async () => localReferenceKinds);
  // scope 把消息和工具调用限制在一个会话里；sessionId 只决定文件按哪个会话的目录搜索。
  handleRecoveryGated(desktopIpc.referenceSearch, async (_event, projectId: unknown, query: unknown, kind: unknown, timeZone: unknown, scope: unknown, sessionId: unknown) => {
    const selectedScope = z.object({ sessionId: idSchema.optional() }).optional().parse(scope);
    const service = referenceService(idSchema.optional().parse(sessionId) ?? selectedScope?.sessionId);
    const selectedKind = z.enum(["date", "project", "file", "thread", "message", "memory", "snippet", "scratch", "skill", "agent", "mcp", "model", "provider", "tool", "tool-call", "task", "cron", "plan"]).optional().parse(kind);
    return await service.search(z.string().max(128).parse(query), idSchema.parse(projectId), selectedKind, 30,
      z.string().min(1).max(100).optional().parse(timeZone),
      selectedScope);
  });
  handleRecoveryGated(desktopIpc.referenceResolve, async (_event, projectId: unknown, uri: unknown, sessionId: unknown) => {
    const service = referenceService(idSchema.optional().parse(sessionId));
    return await service.resolve(z.string().min(1).max(4096).parse(uri), idSchema.parse(projectId));
  });
  handleRecoveryGated(desktopIpc.referenceBacklinks, async (_event, projectId: unknown, uri: unknown) => {
    const graph = new LocalReferenceGraph(globalAgentDir(), referenceService());
    try { return await graph.backlinks(z.string().max(4096).parse(uri), idSchema.parse(projectId)); }
    finally { graph.close(); }
  });
  handleRecoveryGated(desktopIpc.referenceCaptureSnippet, async (_event, projectId: unknown, uri: unknown, start: unknown, end: unknown) => {
    const graph = new LocalReferenceGraph(globalAgentDir(), referenceService());
    try { return await graph.captureSnippet(z.string().max(4096).parse(uri), z.number().int().nonnegative().parse(start),
      z.number().int().positive().parse(end), idSchema.parse(projectId)); }
    finally { graph.close(); }
  });
  handleRecoveryGated(desktopIpc.referenceCaptureQuote, async (_event, projectId: unknown, uri: unknown, quote: unknown) => {
    const graph = new LocalReferenceGraph(globalAgentDir(), referenceService());
    try { return await graph.captureQuote(z.string().max(4096).parse(uri), z.string().min(1).max(4000).parse(quote), idSchema.parse(projectId)); }
    finally { graph.close(); }
  });
  handleRecoveryGated(desktopIpc.referenceCaptureSelectionQuote, async (_event, projectId: unknown, uri: unknown, quote: unknown) => {
    const graph = new LocalReferenceGraph(globalAgentDir(), referenceService());
    try { return await graph.captureSelectionQuote(z.string().max(4096).parse(uri), z.string().trim().min(1).max(4000).parse(quote), idSchema.parse(projectId)); }
    finally { graph.close(); }
  });
  handleRecoveryGated(desktopIpc.referenceForMessage, async (_event, projectId: unknown, threadId: unknown, messageId: unknown) => {
    return await referenceService().referenceForMessage(
      idSchema.parse(threadId), idSchema.parse(messageId), idSchema.parse(projectId));
  });
  handleRecoveryGated(desktopIpc.referenceDateDetail, async (_event, projectId: unknown, uri: unknown) => {
    const id = idSchema.parse(projectId);
    const project = context.state.projects().find((item) => item.id === id);
    if (!project) throw new Error("Project is not available.");
    const parsed = parseLocalReferenceUri(z.string().max(4096).parse(uri));
    if (parsed.kind !== "date") throw new Error("Reference is not a date.");
    const runtime = await context.agents.runtimeProjection(id);
    const service = new DateReferenceDetailService(globalAgentDir());
    try { return await service.query(parsed.range, [{ id, path: await context.projects.dataRoot(project) }], runtime); }
    finally { service.close(); }
  });
  handleRecoveryGated(desktopIpc.referenceDateCalendar, async (_event, projectId: unknown, uri: unknown) => {
    const id = idSchema.parse(projectId);
    if (!context.state.projects().some((item) => item.id === id)) throw new Error("Project is not available.");
    const parsed = parseLocalReferenceUri(z.string().max(4096).parse(uri));
    if (parsed.kind !== "date") throw new Error("Reference is not a date.");
    return await readNativeCalendar(parsed.range, { authorized: true });
  });
  handleRecoveryGated(desktopIpc.referenceIndexOriginal, async (_event, projectId: unknown, sessionId: unknown, requestId: unknown) => {
    const id = idSchema.parse(projectId);
    const project = context.state.projects().find((item) => item.id === id);
    if (!project) throw new Error("Project is not available.");
    const threadId = idSchema.parse(sessionId);
    const request = z.string().uuid().parse(requestId);
    if (referenceIndexRequests.has(request)) throw new Error("Index request already exists.");
    const controller = new AbortController();
    referenceIndexRequests.set(request, controller);
    try {
      const model = await loadToolModel(context.configStore, project.path);
      if (!model) throw new Error("No configured tool model is available for dated work facts.");
      const file = await resolveSessionFile(await context.projects.dataRoot(project), threadId);
      const index = new TemporalMemoryIndex(globalAgentDir(), createTemporalModelExtractor(model));
      try { return { indexedMessages: (await index.indexSessionFile(threadId, file, controller.signal)).length }; }
      finally { index.close(); }
    } finally { referenceIndexRequests.delete(request); }
  });
  handle(desktopIpc.referenceCancelIndex, async (_event, requestId: unknown) => {
    const controller = referenceIndexRequests.get(z.string().uuid().parse(requestId));
    if (!controller) return false;
    controller.abort();
    return true;
  });

  handleRecoveryGated(desktopIpc.saveMemorySettings, async (_event, projectId: unknown, input: unknown) => {
    return await context.agents.saveMemorySettings(idSchema.parse(projectId), memorySettingsInputSchema.parse(input));
  });

  handleRecoveryGated(desktopIpc.identityOverview, async (_event, projectId: unknown) => {
    return await context.agents.identityOverview(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.saveIdentityDocument, async (
    _event,
    projectId: unknown,
    document: unknown,
    content: unknown,
    expectedRevision: unknown,
    reason: unknown
  ) => {
    return await context.agents.saveIdentityDocument(
      idSchema.parse(projectId),
      identityDocumentSchema.parse(document),
      identityContentSchema.parse(content),
      z.number().int().nonnegative().parse(expectedRevision),
      identityReasonSchema.parse(reason)
    );
  });

  handle(desktopIpc.settingsSnapshot, async (_event, projectId: unknown, sessionId: unknown) => {
    return await settings.snapshot(
      idSchema.parse(projectId),
      sessionId === undefined ? undefined : idSchema.parse(sessionId)
    );
  });

  handle(desktopIpc.activitySnapshot, async (_event, forceRefresh: unknown) => context.activity.snapshot(z.boolean().optional().default(true).parse(forceRefresh)));
  handle(desktopIpc.maskingOverview, async (_event, projectId: unknown) => await context.agents.maskingOverview(idSchema.parse(projectId)));
  handle(desktopIpc.maskingDetail, async (_event, projectId: unknown, id: unknown) => await context.agents.maskingDetail(idSchema.parse(projectId), idSchema.parse(id)));
  handle(desktopIpc.maskingClear, async (_event, projectId: unknown) => await context.agents.clearMaskRecords(idSchema.parse(projectId)));
  handle(desktopIpc.activityPermissions, async () => context.getActivityPermissions());

  handle(desktopIpc.activitySettings, async () => context.activity.settingsSnapshot());
  handle(desktopIpc.activityApplications, async () => context.activity.applications());

  handle(desktopIpc.activityUpdateSettings, async (_event, patch: unknown, expectedConfigRevision: unknown, projectId: unknown) => {
    const project = projectId === undefined ? undefined : context.projects.requireProject(idSchema.parse(projectId));
    try {
      return await context.activity.updateSettings(activitySettingsPatchSchema.parse(patch), configRevisionSchema.parse(expectedConfigRevision), project?.path);
    } catch (error) {
      throw error instanceof ConfigRevisionConflictError ? new Error("设置刚在别处更改过，这次修改没有保存，请再试一次。") : error;
    }
  });

  handle(desktopIpc.activityRequestPermission, async (_event, pane: unknown) => {
    const selected = systemSettingsPaneSchema.parse(pane) as DesktopSystemSettingsPane;
    if (selected === "accessibility" && process.platform === "darwin" && systemPreferences) {
      systemPreferences.isTrustedAccessibilityClient(true);
      return;
    }
    await context.activity.requestPermission(selected);
  });

  handle(desktopIpc.activitySearch, async (_event, query: unknown, limit: unknown) => (
    await context.activity.search(activityQuerySchema.parse(query), activityLimitSchema.parse(limit))
  ));

  handle(desktopIpc.activitySessionDetail, async (_event, sessionId: unknown) => (
    await context.activity.sessionDetail(activitySessionIdSchema.parse(sessionId))
  ));

  handle(desktopIpc.activitySnapshotPreview, async (_event, snapshotId: unknown) => (
    await context.activity.snapshotPreview(activitySnapshotIdSchema.parse(snapshotId))
  ));

  handle(desktopIpc.activityReport, async (_event, date: unknown) => (
    await context.activity.buildReport(activityReportDateSchema.parse(date))
  ));

  handle(desktopIpc.threadBriefRequest, async (_event, request: unknown) => await context.threadBriefs.request(request as import("../../threadBriefProtocol.js").DesktopThreadBriefRequest));

  handle(desktopIpc.dailyMemoryNote, async (_event, date: unknown) => {
    const dateLabel = resolveActivityReportRange(activityReportDateSchema.parse(date) ?? "today").label;
    return { dateKey: dateLabel, content: await readDailyMemoryNote(dateLabel) };
  });

  handleRecoveryGated(desktopIpc.activityClear, async () => {
    context.agents.assertNoRunningTasks("任务运行期间不能清除 Activity 数据。");
    return await context.activity.clear();
  });

  handle(desktopIpc.activityReanalyze, async (_event, sessionId: unknown) => (
    await context.activity.reanalyzeSession(activitySessionIdSchema.parse(sessionId))
  ));

  handle(desktopIpc.activityRetryFailed, async () => (await context.activity.retryFailedAnalysis()).snapshot);

  handle(desktopIpc.saveSettings, async (_event, projectId: unknown, input: unknown) => context.applicationImports.withRuntimeAdmission(async () => {
    const parsedInput = settingsSaveInputSchema.parse(input);
    if (settingsSaveRequiresIdleRuntime(parsedInput)) {
      context.agents.assertNoRunningTasks("任务运行期间不能保存设置。");
    }
    const previousPreferences = context.state.settingsPreferences();
    const result = await settings.save(idSchema.parse(projectId), parsedInput);
    if (result.status === "committed" && result.appliedFields.includes("activity")) {
      void context.activity.refresh().catch(() => undefined);
    }
    const snapshot = result.snapshot ?? result.preferences ?? result.settings;
    if (snapshot && (parsedInput.themePreference !== undefined || parsedInput.fontPreference !== undefined
      || snapshot.themePreference !== previousPreferences.themePreference
      || !isDeepStrictEqual(snapshot.fontPreference, previousPreferences.fontPreference))) {
      const preference = snapshot.themePreference;
      nativeTheme.themeSource = preference;
      const window = context.getWindow();
      if (window && !window.isDestroyed()) {
        window.setBackgroundColor(themeBackgroundColor(preference, nativeTheme.shouldUseDarkColors));
      }
      context.appearance.committed();
    }
    return result;
  }));

  handle(desktopIpc.stageSettingsCredential, async (_event, secret: unknown, scope: unknown) => {
    return context.agents.stageSettingsCredential(
      z.string().min(1).max(16_000).parse(secret),
      settingsCredentialScopeSchema.parse(scope)
    );
  });

  handle(desktopIpc.completeModelLoginForSettings, async (
    _event,
    projectId: unknown,
    provider: unknown,
    authRequestId: unknown,
    pastedAuthorization: unknown
  ) => {
    return await context.agents.completeModelLoginForSettings(
      idSchema.parse(projectId),
      modelLoginProviderSchema.parse(provider),
      idSchema.parse(authRequestId),
      pastedAuthorization === undefined ? undefined : z.string().max(16_000).parse(pastedAuthorization)
    );
  });

  handle(desktopIpc.releaseSettingsCredentials, async (_event, handles: unknown) => {
    context.agents.releaseSettingsCredentials(z.array(z.string().uuid()).max(200).parse(handles));
  });

  handle(desktopIpc.settingsDraftState, async (_event, value: unknown) => {
    context.updateSettingsDraftState(settingsDraftStateSchema.parse(value));
  });

  handle(desktopIpc.settingsCloseResponse, async (_event, requestId: unknown, response: unknown) => {
    return context.resolveSettingsCloseRequest(
      idSchema.parse(requestId),
      settingsCloseResponseSchema.parse(response)
    );
  });

  handleRecoveryGated(desktopIpc.searchMemory, async (_event, projectId: unknown, query: unknown) => {
    return await context.agents.searchMemory(
      idSchema.parse(projectId),
      memoryQuerySchema.parse(query)
    );
  });

  handleRecoveryGated(desktopIpc.addMemoryEntry, async (_event, projectId: unknown, input: unknown) => {
    return await context.agents.addMemoryEntry(
      idSchema.parse(projectId),
      memoryEntryInputSchema.parse(input)
    );
  });

  handleRecoveryGated(desktopIpc.updateMemoryEntry, async (_event, projectId: unknown, entryId: unknown, patch: unknown) => {
    return await context.agents.updateMemoryEntry(
      idSchema.parse(projectId),
      memoryEntryIdSchema.parse(entryId),
      memoryEntryPatchSchema.parse(patch)
    );
  });

  handleRecoveryGated(desktopIpc.runMemorySleep, async (_event, projectId: unknown) => {
    return await context.agents.runMemorySleep(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.memorySleepStatus, async (_event, projectId: unknown) => {
    return await context.agents.memorySleepStatus(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.memorySleepRuns, async (_event, projectId: unknown) => {
    return await context.agents.memorySleepRuns(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.previewMemorySleep, async (_event, projectId: unknown) => {
    return await context.agents.previewMemorySleep(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.cancelMemorySleep, async (_event, projectId: unknown) => {
    return await context.agents.cancelMemorySleep(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.archivedMemoryEntries, async (_event, projectId: unknown, offset: unknown, limit: unknown, includeChains: unknown) => {
    return await context.agents.archivedMemoryEntries(
      idSchema.parse(projectId),
      z.number().int().nonnegative().safe().parse(offset),
      z.number().int().min(1).max(1_000).parse(limit),
      includeChains === true
    );
  });

  handleRecoveryGated(desktopIpc.archiveMemoryEntry, async (_event, projectId: unknown, entryId: unknown, archived: unknown) => {
    return await context.agents.archiveMemoryEntry(idSchema.parse(projectId), memoryEntryIdSchema.parse(entryId), archived === true);
  });

  handleRecoveryGated(desktopIpc.deleteMemoryEntry, async (_event, projectId: unknown, entryId: unknown) => {
    return await context.agents.deleteMemoryEntry(
      idSchema.parse(projectId),
      memoryEntryIdSchema.parse(entryId)
    );
  });

  handleRecoveryGated(desktopIpc.clearMemory, async (_event, projectId: unknown, origin: unknown) => {
    return await context.agents.clearMemory(
      idSchema.parse(projectId),
      z.enum(["activity", "other"]).optional().parse(origin ?? undefined)
    );
  });

  handleRecoveryGated(desktopIpc.memoryEmbeddingStatus, async (_event, projectId: unknown) => {
    return await context.agents.memoryEmbeddingStatus(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.downloadMemoryEmbeddingModel, async (_event, projectId: unknown, model: unknown) => {
    return await context.agents.downloadMemoryEmbeddingModel(
      idSchema.parse(projectId),
      localEmbeddingModelSchema.parse(model)
    );
  });

  handleRecoveryGated(desktopIpc.cancelMemoryEmbeddingDownload, async (_event, projectId: unknown, model: unknown) => {
    return await context.agents.cancelMemoryEmbeddingDownload(
      idSchema.parse(projectId),
      localEmbeddingModelSchema.parse(model)
    );
  });

  handleRecoveryGated(desktopIpc.deleteMemoryEmbeddingModel, async (_event, projectId: unknown, model: unknown) => {
    return await context.agents.deleteMemoryEmbeddingModel(
      idSchema.parse(projectId),
      localEmbeddingModelSchema.parse(model)
    );
  });

  handleRecoveryGated(desktopIpc.rebuildMemoryEmbeddingIndex, async (_event, projectId: unknown) => {
    return await context.agents.rebuildMemoryEmbeddingIndex(idSchema.parse(projectId));
  });

  handleRecoveryGated(desktopIpc.cancelMemoryEmbeddingRebuild, async (_event, projectId: unknown) => {
    return await context.agents.cancelMemoryEmbeddingRebuild(idSchema.parse(projectId));
  });

  handle(desktopIpc.saveAttachment, async (_event, projectId: unknown, name: unknown, mimeType: unknown, bytes: unknown) => {
    if (!ArrayBuffer.isView(bytes) || bytes.byteLength > 50 * 1024 * 1024) throw new Error("Attachment is invalid or larger than 50 MB.");
    return await context.projects.saveAttachment(
      context.projects.requireProject(idSchema.parse(projectId)),
      z.string().min(1).max(240).parse(name),
      z.string().max(200).parse(mimeType),
      new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    );
  });

  handle(desktopIpc.readWorkspaceFile, async (_event, projectId: unknown, relativePath: unknown, sessionId: unknown) => {
    const { project, path: root } = await checkout(projectId, sessionId);
    return await context.projects.readWorkspaceFile(project, z.string().min(1).max(2_000).parse(relativePath), root);
  });

  handle(desktopIpc.htmlPreviewUrl, async (event, projectId: unknown, relativePath: unknown, sessionId: unknown) => {
    assertBrowserSender(event);
    const { id, path: root } = await checkout(projectId, sessionId);
    return await context.staticPreview.htmlPreviewUrl(id, root, z.string().min(1).max(2_000).parse(relativePath));
  });

  handle(desktopIpc.getWorkspaceMediaUrl, async (event, projectId: unknown, relativePath: unknown, sessionId: unknown) => {
    assertBrowserSender(event);
    const { id, path: root, project } = await checkout(projectId, sessionId);
    const requestedPath = z.string().min(1).max(2_000).parse(relativePath);
    return await context.staticPreview.getWorkspaceMediaUrl(id, requestedPath, () => context.projects.workspaceFile(context.projects.requireProject(project.id), requestedPath, root));
  });

  handle(desktopIpc.readInlineImage, async (_event, projectId: unknown, relativePath: unknown, thumbnail: unknown, sessionId: unknown) => {
    const { project, path: root } = await checkout(projectId, sessionId);
    return await context.projects.readInlineImage(project, z.string().min(1).max(2_000).parse(relativePath), z.boolean().optional().parse(thumbnail), root);
  });

  handle(desktopIpc.listWorkspaceDirectory, async (_event, projectId: unknown, relativePath: unknown, sessionId: unknown) => {
    const { project, path: root } = await checkout(projectId, sessionId);
    return await context.projects.listWorkspaceDirectory(project, z.string().min(1).max(2_000).parse(relativePath), root);
  });

  handle(desktopIpc.workspaceFileIndex, async (_event, projectId: unknown, sessionId: unknown) => {
    const { project, path: root } = await checkout(projectId, sessionId);
    return await context.projects.workspaceFileIndex(project, root);
  });

  handle(desktopIpc.openWorkspaceFile, async (_event, projectId: unknown, relativePath: unknown, sessionId: unknown) => {
    const { project, path: root } = await checkout(projectId, sessionId);
    const filePath = context.projects.workspaceFile(project, z.string().min(1).max(2_000).parse(relativePath), root);
    const error = await shell.openPath(filePath);
    if (error) throw new Error(error);
  });

  handle(desktopIpc.skillCatalog, async (_event, projectId: unknown) => await context.skills.snapshot(
    projectId === undefined ? undefined : skillProjectIdSchema.parse(projectId)
  ));

  handle(desktopIpc.skillSettings, async (_event, projectId: unknown) => await context.skills.settings(idSchema.parse(projectId)));
  handle(desktopIpc.activitySummary, async (_event, projectId: unknown, sessionId: unknown, anchor: unknown) => await context.agents.activitySummary(
    idSchema.parse(projectId), idSchema.parse(sessionId), z.string().min(1).max(512).parse(anchor)
  ));
  handle(desktopIpc.recipeSuggestions, async (_event, projectId: unknown, sessionId: unknown) => await context.agents.recipeSuggestions(
    idSchema.parse(projectId),
    idSchema.parse(sessionId)
  ));
  handle(desktopIpc.recipeState, async (_event, projectId: unknown, sessionId: unknown, recipeId: unknown, state: unknown) => await context.agents.setRecipeState(
    idSchema.parse(projectId),
    idSchema.parse(sessionId),
    z.enum(["repeatable-doc-task", "mcp-pipeline", "thread-to-workflow"]).parse(recipeId),
    z.enum(["dismissed", "extracted"]).parse(state)
  ));

  handle(desktopIpc.skillImportExisting, async (_event, skillIds: unknown) => {
    return await context.skills.importExistingSkills(skillImportIdsSchema.parse(skillIds));
  });

  handle(desktopIpc.skillFileRead, async (_event, skillId: unknown, relativePath: unknown, projectId: unknown) => {
    return await context.skills.readFile(skillIdSchema.parse(skillId), skillFilePathSchema.parse(relativePath), skillProjectIdSchema.optional().parse(projectId));
  });

  handle(desktopIpc.skillVersion, async (_event, skillId: unknown, projectId: unknown) => await context.skills.version(skillIdSchema.parse(skillId), skillProjectIdSchema.optional().parse(projectId)));
  handleRecoveryGated(desktopIpc.skillVersionUpdate, async (_event, skillId: unknown, expectedVersion: unknown, projectId: unknown) => {
    return await context.skills.updateVersion(skillIdSchema.parse(skillId), z.string().uuid().parse(expectedVersion), skillProjectIdSchema.optional().parse(projectId));
  });
  handleRecoveryGated(desktopIpc.skillVersionRollback, async (_event, skillId: unknown, expectedVersion: unknown, projectId: unknown) => {
    return await context.skills.rollbackVersion(skillIdSchema.parse(skillId), z.string().uuid().parse(expectedVersion), skillProjectIdSchema.optional().parse(projectId));
  });

  handle(desktopIpc.skillOpenDirectory, async (_event, skillId: unknown, projectId: unknown) => {
    const error = await shell.openPath(await context.skills.directory(skillIdSchema.parse(skillId), skillProjectIdSchema.optional().parse(projectId)));
    if (error) throw new Error(error);
  });

  handle(desktopIpc.pluginCatalog, async (_event, projectId: unknown) => await context.skills.pluginCatalog(idSchema.parse(projectId)));
  handle(desktopIpc.pluginRegistry, async (_event, projectId: unknown) => await context.skills.pluginRegistry(idSchema.parse(projectId)));
  handle(desktopIpc.pluginRegistryRefresh, async (_event, projectId: unknown) => await context.skills.pluginRegistry(idSchema.parse(projectId), true));
  handleRecoveryGated(desktopIpc.pluginInstall, async (_event, projectId: unknown, pluginId: unknown, scope: unknown) => {
    const targetProjectId = idSchema.parse(projectId);
    const targetScope = pluginScopeSchema.parse(scope);
    if (targetScope === "global") context.agents.assertNoRunningTasks("任务运行期间不能安装 Plugin。");
    else context.agents.assertProjectSettingsIdle(targetProjectId, "任务运行期间不能安装 Plugin。");
    return await context.skills.installPlugin(targetProjectId, idSchema.parse(pluginId), targetScope);
  });
  handleRecoveryGated(desktopIpc.pluginSetEnabled, async (_event, projectId: unknown, pluginId: unknown, enabled: unknown, scope: unknown) => {
    const targetProjectId = idSchema.parse(projectId);
    const targetScope = pluginScopeSchema.parse(scope);
    if (targetScope === "global") context.agents.assertNoRunningTasks("任务运行期间不能切换 Plugin。");
    else context.agents.assertProjectSettingsIdle(targetProjectId, "任务运行期间不能切换 Plugin。");
    return await context.skills.setPluginEnabled(targetProjectId, idSchema.parse(pluginId), z.boolean().parse(enabled), targetScope);
  });
  handleRecoveryGated(desktopIpc.pluginSetSettings, async (_event, projectId: unknown, pluginId: unknown, settings: unknown, scope: unknown) => {
    const targetProjectId = idSchema.parse(projectId);
    const targetScope = pluginScopeSchema.parse(scope);
    if (targetScope === "global") context.agents.assertNoRunningTasks("任务运行期间不能修改 Plugin 设置。");
    else context.agents.assertProjectSettingsIdle(targetProjectId, "任务运行期间不能修改 Plugin 设置。");
    return await context.skills.setPluginSettings(targetProjectId, idSchema.parse(pluginId), pluginSettingsSchema.parse(settings), targetScope);
  });
  handleRecoveryGated(desktopIpc.pluginUninstall, async (_event, projectId: unknown, pluginId: unknown, scope: unknown) => {
    const targetProjectId = idSchema.parse(projectId);
    const targetScope = pluginScopeSchema.parse(scope);
    if (targetScope === "global") context.agents.assertNoRunningTasks("任务运行期间不能卸载 Plugin。");
    else context.agents.assertProjectSettingsIdle(targetProjectId, "任务运行期间不能卸载 Plugin。");
    await context.skills.uninstallPlugin(targetProjectId, idSchema.parse(pluginId), targetScope);
  });
  handle(desktopIpc.pluginOpenDirectory, async (_event, projectId: unknown, scope: unknown) => {
    const error = await shell.openPath(await context.skills.pluginDirectory(idSchema.parse(projectId), pluginScopeSchema.parse(scope)));
    if (error) throw new Error(error);
  });

  handle(desktopIpc.mcpSnapshot, async (_event, projectId: unknown) => {
    return await context.mcp.snapshot(mcpProjectIdSchema.parse(projectId));
  });

  handle(desktopIpc.mcpCatalog, async () => context.mcp.catalog());
  handle(desktopIpc.mcpRefreshCatalog, async () => await context.mcp.refreshCatalog());

  handleRecoveryGated(desktopIpc.mcpUpsertServer, async (_event, projectId: unknown, originalName: unknown, draft: unknown, expectedRevision: unknown) => {
    return await context.mcp.upsertServer(
      mcpProjectIdSchema.parse(projectId),
      originalName === undefined ? undefined : idSchema.parse(originalName),
      mcpDraftSchema.parse(draft),
      configRevisionSchema.parse(expectedRevision)
    );
  });

  handleRecoveryGated(desktopIpc.mcpSetEnabled, async (_event, projectId: unknown, name: unknown, enabled: unknown, expectedRevision: unknown) => {
    return await context.mcp.setEnabled(
      mcpProjectIdSchema.parse(projectId),
      idSchema.parse(name),
      z.boolean().parse(enabled),
      configRevisionSchema.parse(expectedRevision)
    );
  });

  handleRecoveryGated(desktopIpc.mcpDeleteServer, async (_event, projectId: unknown, name: unknown, expectedRevision: unknown) => {
    return await context.mcp.deleteServer(
      mcpProjectIdSchema.parse(projectId),
      idSchema.parse(name),
      configRevisionSchema.parse(expectedRevision)
    );
  });

  handleRecoveryGated(desktopIpc.mcpTestServer, async (_event, projectId: unknown, draft: unknown, originalName: unknown) => {
    return await context.mcp.testServer(mcpProjectIdSchema.parse(projectId), mcpDraftSchema.parse(draft), idSchema.optional().parse(originalName));
  });

  handleRecoveryGated(desktopIpc.mcpReconnect, async (_event, projectId: unknown, name: unknown) => {
    return await context.mcp.reconnect(idSchema.parse(projectId), idSchema.parse(name));
  });

  handleRecoveryGated(desktopIpc.mcpDetails, async (_event, projectId: unknown, name: unknown) => {
    return await context.mcp.details(idSchema.parse(projectId), idSchema.parse(name));
  });

  handleRecoveryGated(desktopIpc.mcpLoginStart, async (_event, projectId: unknown, name: unknown) => {
    return await context.mcp.loginStart(mcpProjectIdSchema.parse(projectId), idSchema.parse(name));
  });
  handleRecoveryGated(desktopIpc.mcpLoginFinish, async (_event, projectId: unknown, name: unknown, id: unknown) => {
    return await context.mcp.loginFinish(mcpProjectIdSchema.parse(projectId), idSchema.parse(name), z.string().uuid().parse(id));
  });
  handle(desktopIpc.mcpLoginCancel, async (_event, id: unknown) => {
    await context.mcp.loginCancel(z.string().uuid().parse(id));
  });
  handleRecoveryGated(desktopIpc.mcpLogout, async (_event, projectId: unknown, name: unknown) => {
    return await context.mcp.logout(mcpProjectIdSchema.parse(projectId), idSchema.parse(name));
  });

  handle(desktopIpc.openExternal, async (_event, url: unknown) => {
    await shell.openExternal(externalUrlSchema.parse(url));
  });

  handle(desktopIpc.openSystemSettings, async (_event, pane: unknown) => {
    const selected = systemSettingsPaneSchema.parse(pane) as DesktopSystemSettingsPane;
    if (process.platform !== "darwin") return;
    const urls: Record<DesktopSystemSettingsPane, string> = {
      "screen-recording": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
      accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
    };
    await shell.openExternal(urls[selected]);
  });

  handle(desktopIpc.setSidebarWidth, async (_event, width: unknown) => {
    await context.state.setSidebarWidth(z.number().finite().parse(width));
  });

  handle(desktopIpc.setFilePanelWidth, async (_event, width: unknown) => {
    await context.state.setFilePanelWidth(z.number().finite().parse(width));
  });

  handleRecoveryGated(desktopIpc.setThemePreference, async (_event, theme: unknown) => {
    const preference = themePreferenceSchema.parse(theme);
    await context.state.setThemePreference(preference);
    nativeTheme.themeSource = preference;
    const window = context.getWindow();
    if (window && !window.isDestroyed()) {
      window.setBackgroundColor(themeBackgroundColor(preference, nativeTheme.shouldUseDarkColors));
    }
    context.appearance.committed();
    return preference;
  });

  handleRecoveryGated(desktopIpc.setFontPreference, async (_event, font: unknown) => {
    const parsed = fontPreferenceSchema.parse(font);
    const preference = { family: parsed.family, size: clampFontSize(parsed.size) };
    await context.state.setFontPreference(preference);
    context.appearance.committed();
    return preference;
  });

  const appearanceOwners = new Set<number>();
  handle(desktopIpc.previewAppearance, async (event, value: unknown) => {
    const parsed = z.object({ themePreference: themePreferenceSchema, fontPreference: fontPreferenceSchema }).strict().nullable().parse(value);
    const owner = event.sender.id;
    if (parsed && !appearanceOwners.has(owner)) {
      appearanceOwners.add(owner);
      event.sender.once("destroyed", () => { appearanceOwners.delete(owner); context.appearance.release(owner); });
    }
    context.appearance.preview(owner, parsed as Parameters<AppearancePreviewCoordinator["preview"]>[1]);
  });

  handle(desktopIpc.quickChatToggle, async () => await context.toggleQuickChat());

  handle(desktopIpc.quickChatHide, async () => {
    context.getQuickChatWindow()?.hide();
  });

  handle(desktopIpc.quickChatClose, async () => {
    context.getQuickChatWindow()?.close();
  });

  handle(desktopIpc.quickChatOpenInMain, async (_event, projectId: unknown, sessionId: unknown) => {
    const parsedProjectId = idSchema.parse(projectId);
    const parsedSessionId = idSchema.optional().parse(sessionId);
    context.getQuickChatWindow()?.hide();
    const main = context.getWindow();
    if (main && !main.isDestroyed()) {
      if (main.isMinimized()) main.restore();
      main.show();
      main.focus();
      if (parsedSessionId) {
        await context.state.commitSelection(parsedProjectId, parsedSessionId, "chat");
        main.webContents.send(desktopIpc.sessionHandoff, { projectId: parsedProjectId, sessionId: parsedSessionId });
      }
    }
  });

  handle(desktopIpc.quickChatSettings, async () => context.state.quickChatSettings());

  handle(desktopIpc.setQuickChatSettings, async (_event, value: unknown) => {
    const settings: DesktopQuickChatSettings = quickChatSettingsSchema.parse(value);
    await context.state.setQuickChatSettings(settings);
    context.getQuickChatWindow()?.applySettings(settings);
    return settings;
  });

  handle(desktopIpc.quickChatScreenContext, async () => context.quickChatContext.cachedContext());
  handle(desktopIpc.quickChatRecaptureContext, async () => await context.quickChatContext.recapture());
  handle(desktopIpc.quickChatTraverseApp, async (_event, pid: unknown) => {
    const parsedPid = z.number().int().positive().max(10_000_000).parse(pid);
    return await context.quickChatContext.traverseApp(parsedPid);
  });
  handle(desktopIpc.quickChatGetClickThrough, async () => context.getQuickChatWindow()?.isClickThrough() ?? context.state.quickChatSettings().clickThrough);
  handle(desktopIpc.quickChatSetClickThrough, async (_event, enabled: unknown) => {
    const parsed = z.boolean().parse(enabled);
    const window = context.ensureQuickChatWindow();
    window.setClickThrough(parsed);
    window.send(desktopIpc.quickChatClickThroughChanged, parsed);
    return parsed;
  });
}

function themeBackgroundColor(preference: DesktopThemePreference, systemDark: boolean): string {
  const dark = preference === "dark" || (preference === "system" && systemDark);
  return dark ? "#1a1a1a" : "#f5f5f5";
}
