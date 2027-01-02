import type { MemoryExtractionFailure } from "../agent/context/memoryExtractionHealth.js";
import type { ToolModelThinking } from "../agent/core/types.js";
import type { ToolModelTestResult } from "../llm/toolModelTest.js";
import type { RemoteAccessStatus } from "../remote/access.js";
import type { MaskRecord, MaskRecordSummary, MaskingOverview } from "../privacy/record.js";
import type { MaskSegment } from "../privacy/engine.js";
import type { ToolOptimizationOverview } from "../session/toolOptimizationOverview.js";
import type { TaskInspection, TaskInspectionOptions } from "../runtime/TaskCommunication.js";
import type { PersonalAction, PersonalPermissions, PersonalQuietHours, PersonalRunSettings } from "../runtime/personalPolicy.js";
import type { PersonalOverview } from "../runtime/personalOverview.js";
import type { PersonalPreference } from "../runtime/personalPreferences.js";
import type { MessageReaction } from "../session/reactions.js";
import type { ApplicationImportSource, ApplicationImportSnapshot, ApplicationImportPreview, ApplicationImportHistory } from "../imports/types.js";

export interface DesktopApplicationImportsChanged {
  projects: Array<{ projectId: string; sessionIds: string[] }>;
  settingsChanged: boolean;
  mcpChanged: boolean;
}
import type { DesktopThreadBriefRequest, DesktopThreadBriefSnapshot } from "./threadBriefProtocol.js";
import type { planStatus } from "../extensions/plan.js";
import type { PluginConfiguration, PluginSettings } from "../extensions/pluginSettings.js";
import type { TodoItem } from "../session/todoStore.js";
import type { AcpConfig } from "../config/schema.js";
import type { AcpSessionInfo } from "../acp/client.js";
import type { SessionGoalRecord, SessionGoalStatus } from "../runtime/SessionGoalStore.js";
import type { AgentCapabilitySelection, CapabilitySelectionMode, SessionToolSelection } from "../agent/capabilitySelection.js";
import type { ActivitySettings, ActivitySettingsInput, ActivitySettingsPatch } from "../activity/settings.js";
import type { ActivityRuntimeSnapshot } from "../activity/types.js";
import type { ActivityPermissionStatus } from "../activity/httpServer.js";
import type { ActivityReportResult } from "../activity/analyzer.js";
import type { ActivitySearchResult, ActivitySessionDetail } from "../activity/store.js";
import type { DesktopWorkspaceFileIndex } from "./projectFiles.js";
import type { ModelCatalogEntry } from "../ai/types.js";
import type { ChatParamsConfig, CompactionConfig, ModelApiBackend, ModelCompatibility, ModelLimits, ModelProfile, ModelProvider, ThinkingLevelMap, WebSearchConfig } from "../config/schema.js";
import type { EmbeddingModelDescriptor } from "../llm/embedding/types.js";
import type { LocalEmbeddingModelId } from "../llm/embedding/types.js";
import type { MemoryEmbeddingRuntimeStatus } from "../agent/context/MemoryEmbeddingService.js";
import type {
  MemoryArchiveReason,
  MemoryDurability,
  MemoryMaintenanceStatus,
  MemoryOriginFilter,
  MemorySleepPreview,
  MemorySleepRun
} from "../agent/context/memoryTypes.js";
import type {
  IdentityDocumentKind
} from "../agent/context/identityTypes.js";
import type { IdentityOverview } from "../agent/context/identityStorage.js";
import type { IdentityPolicy } from "../config/schema.js";
import type { ModelChoice, ModelRuntimeInfo, ThinkingSelection } from "../llm/ModelManager.js";
import type { MemoryPolicy } from "../personalization/index.js";
import type { PermissionMode, PermissionResult } from "../permission/PermissionManager.js";
import type { UserInputResponse } from "../runtime/userInput.js";
import type { AgentHostEvent, AgentRuntimeUpdate, BackgroundProcessSnapshot, InteractiveRuntimeSnapshot } from "../runtime/agentEvents.js";
import { slashCommandsForSurface, type SlashCommandDefinition } from "../runtime/commandRegistry.js";
import type { SessionBackground, SessionBranchPoint, SessionIsolation } from "../session/catalog.js";
import type { SessionEvent } from "../session/recorder.js";
import type { RuntimeRunStatus } from "../runtime/RuntimeAuthority.js";
import type { LocalReferenceKind, LocalReferenceResult, LocalReferenceSearchScope } from "../session/localReferences.js";
import type { LocalReferenceLink } from "../session/referenceGraph.js";
import type { DateReferenceDetail } from "../session/dateReferenceDetail.js";
import type { NativeCalendarResult } from "../session/nativeCalendar.js";

export type DesktopActivitySettings = ActivitySettings;
export type DesktopActivitySettingsInput = ActivitySettingsInput;
export type DesktopActivitySettingsPatch = ActivitySettingsPatch;
export interface DesktopActivityApplication {
  bundleId: string;
  name: string;
  path?: string;
}
export type DesktopIdentitySettings = IdentityPolicy;
export type DesktopIdentityDocumentKind = IdentityDocumentKind;
export type DesktopIdentityOverview = IdentityOverview;

export type DesktopActivityReport = ActivityReportResult;
export interface DesktopDailyMemoryNote {
  dateKey: string;
  content?: string;
}
export interface DesktopActivitySettingsUpdate {
  activity: DesktopActivitySettings;
  configRevision: string;
}
export type DesktopActivitySessionEvent = Omit<ActivitySessionDetail["events"][number], "snapshotPath">;
export type DesktopActivitySessionDetail = Omit<ActivitySessionDetail, "events"> & {
  events: DesktopActivitySessionEvent[];
};

export const desktopIpc = {
  activitySuggestions: "desktop:activity:suggestions",
  bootstrap: "desktop:bootstrap",
  openProject: "desktop:project:open",
  createEmptyProject: "desktop:project:create-empty",
  selectProject: "desktop:project:select",
  commitSelection: "desktop:selection:commit",
  setActiveView: "desktop:ui:active-view",
  setProjectPinned: "desktop:project:pin",
  reorderProjects: "desktop:project:reorder",
  renameProject: "desktop:project:rename",
  removeProject: "desktop:project:remove",
  refreshProject: "desktop:project:refresh",
  listProjectBranches: "desktop:project:branches",
  projectGitStatus: "desktop:project:git:status",
  initializeProjectGit: "desktop:project:git:init",
  commitProjectFiles: "desktop:project:git:commit",
  projectGitRemote: "desktop:project:git:remote",
  switchProjectBranch: "desktop:project:branch:switch",
  createProjectBranch: "desktop:project:branch:create",
  revealProject: "desktop:project:reveal",
  openProjectTerminal: "desktop:project:terminal",
  startDraft: "desktop:session:draft",
  readEarlierHistory: "desktop:session:earlier",
  readSessionTrace: "desktop:session:trace",
  toolOptimizationStats: "desktop:tools:optimization-stats",
  toolOptimizationDetail: "desktop:tools:optimization-detail",
  rtkStatus: "desktop:tools:rtk-status",
  openSession: "desktop:session:open",
  retryRuntime: "desktop:runtime:retry",
  sessionHandoff: "desktop:session:handoff",
  listSessionTreePage: "desktop:session:tree-page",
  searchSessions: "desktop:session:search",
  renameSession: "desktop:session:rename",
  pinSession: "desktop:session:pin",
  archiveSession: "desktop:session:archive",
  setSessionFastMode: "desktop:session:fast-mode",
  setSessionToolSelection: "desktop:session:tool-selection",
  markSessionRead: "desktop:session:mark-read",
  duplicateSession: "desktop:session:duplicate",
  confirmSessionDeletion: "desktop:sessions:confirm-delete",
  deleteSessions: "desktop:sessions:delete-confirmed",
  exportSession: "desktop:session:export",
  importSession: "desktop:session:import",
  applicationImports: "desktop:imports:snapshot",
  applicationImportsChanged: "desktop:imports:changed",
  previewApplicationImport: "desktop:imports:preview",
  runApplicationImport: "desktop:imports:run",
  setApplicationImportSync: "desktop:imports:sync:set",
  configureApplicationImportSync: "desktop:imports:sync:selection",
  syncApplicationImports: "desktop:imports:sync:run",
  preparePrompt: "desktop:agent:prepare-prompt",
  sendPrompt: "desktop:agent:send",
  mutateQueuedMessage: "desktop:agent:queue:mutate",
  toolCatalog: "desktop:agent:tool-catalog",
  resumeInterruptedTurn: "desktop:agent:resume-interrupted",
  editPrompt: "desktop:agent:edit",
  retryPrompt: "desktop:agent:retry",
  switchMessageVersion: "desktop:agent:message-version",
  cancelRun: "desktop:agent:cancel",
  runSlashCommand: "desktop:agent:slash",
  resolvePermission: "desktop:permission:resolve",
  answerUserInput: "desktop:input:answer",
  setPermissionMode: "desktop:permission:mode",
  switchModel: "desktop:model:switch",
  testModelConfiguration: "desktop:model:test-configuration",
  testToolModel: "desktop:model:test-tool-model",
  readModelApiKey: "desktop:model:read-api-key",
  fetchModelCatalog: "desktop:model:fetch-catalog",
  startModelLogin: "desktop:model:login:start",
  cancelModelLogin: "desktop:model:login:cancel",
  compact: "desktop:agent:compact",
  runtimeProjection: "desktop:runtime:projection",
  taskInspection: "desktop:task:inspection",
  readBackgroundProcessOutput: "desktop:process:output",
  stopBackgroundProcess: "desktop:process:stop",
  planProjection: "desktop:runtime:plans",
  runtimeMutation: "desktop:runtime:mutation",
  automationOverview: "desktop:automation:overview",
  runtimeEvents: "desktop:runtime:events",
  openBrowser: "desktop:browser:open",
  browserSnapshot: "desktop:browser:snapshot",
  browserInspect: "desktop:browser:inspect",
  browserCapture: "desktop:browser:capture",
  browserRelayStatus: "desktop:browser:relay-status",
  remoteAccessStatus: "desktop:remote:status",
  personalMain: "desktop:personal:main",
  personalSettings: "desktop:personal:settings",
  personalUpdateSettings: "desktop:personal:update-settings",
  personalSetCheckIn: "desktop:personal:set-check-in",
  personalSetMain: "desktop:personal:set-main",
  personalNewMain: "desktop:personal:new-main",
  personalPastMains: "desktop:personal:past-mains",
  personalOverview: "desktop:personal:overview",
  personalAction: "desktop:personal:action",
  personalPreferences: "desktop:personal:preferences",
  personalAddPreference: "desktop:personal:add-preference",
  personalRemovePreference: "desktop:personal:remove-preference",
  messageReact: "desktop:message:react",
  remoteAccessStart: "desktop:remote:start",
  remoteAccessStop: "desktop:remote:stop",
  remoteAccessRegenerate: "desktop:remote:regenerate",
  remoteAccessChanged: "desktop:remote:changed",
  remoteAccessSetHostName: "desktop:remote:host-name",
  remoteAccessSetRelay: "desktop:remote:relay",
  remoteAccessSetToken: "desktop:remote:token",
  remoteAccessRemoveDevice: "desktop:remote:remove-device",
  remoteAccessSetRemoteControl: "desktop:remote:set-remote-control",
  remoteClientStatus: "desktop:remote-client:status",
  remoteClientOpen: "desktop:remote-client:open",
  remoteClientForget: "desktop:remote-client:forget",
  remoteClientSetOpenOnLaunch: "desktop:remote-client:open-on-launch",
  remoteHosts: "desktop:remote-hosts:list",
  remoteHostCreate: "desktop:remote-hosts:create",
  remoteHostRemove: "desktop:remote-hosts:remove",
  remoteHostTest: "desktop:remote-hosts:test",
  remoteHostBrowse: "desktop:remote-hosts:browse",
  remoteHostOpenProject: "desktop:remote-hosts:open-project",
  browserRelayInstall: "desktop:browser:relay-install",
  browserRelayOpenChrome: "desktop:browser:relay-open-chrome",
  browserRelaySetup: "desktop:browser:relay-setup",
  browserRelayDisconnect: "desktop:browser:relay-disconnect",
  browserEnvironments: "desktop:browser:environments",
  browserEnvironmentCreate: "desktop:browser:environment:create",
  browserEnvironmentUpdate: "desktop:browser:environment:update",
  browserEnvironmentDelete: "desktop:browser:environment:delete",
  browserEnvironmentClear: "desktop:browser:environment:clear",
  browserEnvironmentImportCookies: "desktop:browser:environment:import-cookies",
  browserAction: "desktop:browser:action",
  browserBounds: "desktop:browser:bounds",
  browserState: "desktop:browser:state",
  browserOpenRequest: "desktop:browser:request",
  startProjectPreview: "desktop:project:preview:start",
  projectPreviewAvailability: "desktop:project:preview:availability",
  projectPreviewStatus: "desktop:project:preview:status",
  stopProjectPreview: "desktop:project:preview:stop",
  cookieJarStatus: "desktop:browser:cookies:status",
  exportCookies: "desktop:browser:cookies:export",
  importCookies: "desktop:browser:cookies:import",
  listBrowserProfiles: "desktop:browser:profiles:list",
  importBrowserProfile: "desktop:browser:profiles:import",
  clearCookies: "desktop:browser:cookies:clear",
  personalizationOverview: "desktop:personalization:overview",
  saveChatPersonalization: "desktop:personalization:save-chat",
  memoryOverview: "desktop:memory:overview",
  memoryStats: "desktop:memory:stats",
  memoryEntries: "desktop:memory:entries",
  referenceKinds: "desktop:references:kinds",
  referenceSearch: "desktop:references:search",
  referenceResolve: "desktop:references:resolve",
  referenceBacklinks: "desktop:references:backlinks",
  referenceCaptureSnippet: "desktop:references:snippet",
  referenceCaptureQuote: "desktop:references:quote",
  referenceCaptureSelectionQuote: "desktop:references:selection-quote",
  referenceForMessage: "desktop:references:message",
  referenceDateDetail: "desktop:references:date-detail",
  referenceDateCalendar: "desktop:references:date-calendar",
  referenceIndexOriginal: "desktop:references:index-original",
  referenceCancelIndex: "desktop:references:cancel-index",
  saveMemorySettings: "desktop:memory:save-settings",
  identityOverview: "desktop:identity:overview",
  saveIdentityDocument: "desktop:identity:save-document",
  settingsSnapshot: "desktop:settings:snapshot",
  saveSettings: "desktop:settings:save",
  stageSettingsCredential: "desktop:settings:credential:stage",
  completeModelLoginForSettings: "desktop:settings:model-login:complete",
  releaseSettingsCredentials: "desktop:settings:credential:release",
  settingsDraftState: "desktop:settings:draft-state",
  settingsCloseResponse: "desktop:settings:close-response",
  activitySnapshot: "desktop:activity:snapshot",
  maskingOverview: "desktop:masking:overview",
  maskingDetail: "desktop:masking:detail",
  maskingClear: "desktop:masking:clear",
  activityPermissions: "desktop:activity:permissions",
  activitySettings: "desktop:activity:settings",
  activityApplications: "desktop:activity:applications",
  activityUpdateSettings: "desktop:activity:update-settings",
  activityRequestPermission: "desktop:activity:request-permission",
  activitySearch: "desktop:activity:search",
  activitySessionDetail: "desktop:activity:session-detail",
  activitySnapshotPreview: "desktop:activity:snapshot-preview",
  activityReport: "desktop:activity:report",
  threadBriefRequest: "desktop:thread-brief:request",
  threadBriefChanged: "desktop:thread-brief:changed",
  dailyMemoryNote: "desktop:memory:daily-note",
  activityClear: "desktop:activity:clear",
  activityReanalyze: "desktop:activity:reanalyze",
  activityRetryFailed: "desktop:activity:retry-failed",
  activityEvent: "desktop:activity:event",
  searchMemory: "desktop:memory:search",
  addMemoryEntry: "desktop:memory:add",
  updateMemoryEntry: "desktop:memory:update",
  deleteMemoryEntry: "desktop:memory:delete-entry",
  archiveMemoryEntry: "desktop:memory:archive-entry",
  archivedMemoryEntries: "desktop:memory:archived-entries",
  runMemorySleep: "desktop:memory:sleep-run",
  memorySleepStatus: "desktop:memory:sleep-status",
  memorySleepRuns: "desktop:memory:sleep-runs",
  previewMemorySleep: "desktop:memory:sleep-preview",
  cancelMemorySleep: "desktop:memory:sleep-cancel",
  clearMemory: "desktop:memory:clear",
  memoryEmbeddingStatus: "desktop:memory:embedding-status",
  downloadMemoryEmbeddingModel: "desktop:memory:embedding-download",
  cancelMemoryEmbeddingDownload: "desktop:memory:embedding-cancel-download",
  deleteMemoryEmbeddingModel: "desktop:memory:embedding-delete",
  rebuildMemoryEmbeddingIndex: "desktop:memory:embedding-rebuild",
  cancelMemoryEmbeddingRebuild: "desktop:memory:embedding-cancel-rebuild",
  saveAttachment: "desktop:attachment:save",
  listWorkspaceDirectory: "desktop:file:list-directory",
  workspaceFileIndex: "desktop:file:index",
  readWorkspaceFile: "desktop:file:read",
  htmlPreviewUrl: "desktop:file:html-preview-url",
  getWorkspaceMediaUrl: "desktop:file:media-url",
  readInlineImage: "desktop:file:read-image",
  openWorkspaceFile: "desktop:file:open",
  openExternal: "desktop:external:open",
  openSystemSettings: "desktop:system-settings:open",
  setSidebarWidth: "desktop:ui:sidebar-width",
  setFilePanelWidth: "desktop:ui:file-panel-width",
  setThemePreference: "desktop:ui:theme",
  setFontPreference: "desktop:ui:font",
  previewAppearance: "desktop:ui:appearance-preview",
  appearanceChanged: "desktop:ui:appearance-changed",
  quickChatToggle: "desktop:quickchat:toggle",
  quickChatHide: "desktop:quickchat:hide",
  quickChatClose: "desktop:quickchat:close",
  quickChatOpenInMain: "desktop:quickchat:open-in-main",
  quickChatScreenContext: "desktop:quickchat:screen-context",
  quickChatRecaptureContext: "desktop:quickchat:recapture-context",
  quickChatTraverseApp: "desktop:quickchat:traverse-app",
  quickChatGetClickThrough: "desktop:quickchat:get-clickthrough",
  quickChatSetClickThrough: "desktop:quickchat:set-clickthrough",
  quickChatContext: "desktop:quickchat:context",
  quickChatClickThroughChanged: "desktop:quickchat:clickthrough-changed",
  quickChatSettings: "desktop:quickchat:settings",
  setQuickChatSettings: "desktop:quickchat:set-settings",
  createTerminal: "desktop:terminal:create",
  listTerminals: "desktop:terminal:list",
  runInspectorCommand: "desktop:inspector:command",
  writeTerminal: "desktop:terminal:write",
  resizeTerminal: "desktop:terminal:resize",
  disposeTerminal: "desktop:terminal:dispose",
  terminalEvent: "desktop:terminal:event",
  activitySummary: "desktop:activity:summary",
  recipeSuggestions: "desktop:recipe:suggestions",
  recipeState: "desktop:recipe:state",
  skillCatalog: "desktop:skill:catalog",
  skillImportExisting: "desktop:skill:import-existing",
  skillFileRead: "desktop:skill:file-read",
  skillVersion: "desktop:skill:version",
  skillVersionUpdate: "desktop:skill:version-update",
  skillVersionRollback: "desktop:skill:version-rollback",
  skillOpenDirectory: "desktop:skill:open-directory",
  skillSettings: "desktop:skill:settings",
  pluginRegistry: "desktop:plugin:registry",
  pluginCatalog: "desktop:plugin:catalog",
  pluginRegistryRefresh: "desktop:plugin:registry-refresh",
  pluginInstall: "desktop:plugin:install",
  pluginSetEnabled: "desktop:plugin:set-enabled",
  pluginSetSettings: "desktop:plugin:set-settings",
  pluginUninstall: "desktop:plugin:uninstall",
  pluginOpenDirectory: "desktop:plugin:open-directory",
  mcpSnapshot: "desktop:mcp:snapshot",
  mcpCatalog: "desktop:mcp:catalog",
  mcpRefreshCatalog: "desktop:mcp:catalog-refresh",
  mcpUpsertServer: "desktop:mcp:server-upsert",
  mcpSetEnabled: "desktop:mcp:server-enabled",
  mcpDeleteServer: "desktop:mcp:server-delete",
  mcpTestServer: "desktop:mcp:server-test",
  mcpReconnect: "desktop:mcp:server-reconnect",
  mcpDetails: "desktop:mcp:server-details",
  mcpLoginStart: "desktop:mcp:login-start",
  mcpLoginFinish: "desktop:mcp:login-finish",
  mcpLoginCancel: "desktop:mcp:login-cancel",
  mcpLogout: "desktop:mcp:logout"
} as const;

export type DesktopThemePreference = "system" | "light" | "dark";
export interface DesktopAppearanceSnapshot {
  themePreference: DesktopThemePreference;
  fontPreference: DesktopFontPreference;
}
export type DesktopSystemSettingsPane = "screen-recording" | "accessibility";
export type DesktopActiveView = "chat" | "runtime";

export interface DesktopFontPreference {
  family: string;
  size: number;
}

export interface DesktopQuickChatSettings {
  autoHideOnBlur: boolean;
  injectScreenContext: boolean;
  clickThrough: boolean;
}

export interface DesktopQuickChatFrontAppContext {
  pid: number;
  appName: string;
  bundleId: string;
  appPath: string;
  windowTitle?: string;
  url?: string;
  focusedElement?: {
    value?: string;
    textSelection?: string;
  };
  permissionDenied: boolean;
  durationMs: number;
}

export interface DesktopQuickChatTraversal {
  pid: number;
  windowTitle?: string;
  content: string;
  truncated: boolean;
  source: "ax" | "empty";
  durationMs: number;
}

export interface DesktopQuickChatScreenContext {
  frontApp?: DesktopQuickChatFrontAppContext;
  traversal?: DesktopQuickChatTraversal;
  appIconDataUrl?: string;
  promptContext?: string;
}
export type DesktopSessionStatus =
  | "idle"
  | "running"
  | "waiting_permission"
  | "completed"
  | "blocked"
  | "incomplete"
  | "cancelled"
  | "aborted"
  | "failed";

export interface DesktopProject {
  id: string;
  path: string;
  name: string;
  iconDataUrl?: string;
  branch?: string;
  dirty: boolean;
  missing: boolean;
  pinned: boolean;
  addedAt: string;
  lastOpenedAt: string;
}

export interface DesktopBrowserTab {
  id: string;
  title: string;
  url: string;
  environmentId?: string;
  environmentName?: string;
  environmentColor?: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
  floating?: boolean;
  inspecting?: boolean;
  inspectionError?: string;
  selection?: { tag: string; selector: string; text: string };
}
export interface DesktopBrowserSnapshot {
  projectId: string;
  revision: number;
  activeId?: string;
  tabs: DesktopBrowserTab[];
}
export interface DesktopBrowserEnvironment {
  id: string;
  name: string;
  color: string;
  proxy: { mode: "system" | "direct" | "fixed_servers"; proxyRules?: string; proxyBypassRules?: string };
}
export interface DesktopBrowserEnvironmentInput {
  name: string;
  proxy: { mode: "system" | "direct" | "fixed_servers"; proxyRules?: string; proxyBypassRules?: string };
}
export interface DesktopBrowserBounds { x: number; y: number; width: number; height: number }
export type DesktopBrowserAction =
  | { type: "new"; url?: string; environmentId?: string }
  | { type: "navigate"; tabId: string; url: string }
  | { type: "close" | "select" | "back" | "forward" | "reload" | "stop" | "float"; tabId: string };

export interface DesktopGitStatus {
  branch: string;
  revision: string;
  files: Array<{ path: string; status: string }>;
}
export interface DesktopGitCommitInput {
  message: string;
  paths: string[];
  revision: string;
}

export interface DesktopGitBranch {
  name: string;
  current: boolean;
}

export interface DesktopSessionSummary {
  id: string;
  projectId: string;
  fileName: string;
  title: string;
  firstUserMessage: string;
  lastAssistantMessage: string;
  eventCount: number;
  createdAt: string;
  updatedAt: string;
  pinned: boolean;
  status: DesktopSessionStatus;
  resumable?: boolean;
  rootSessionId?: string;
  parentSessionId?: string;
  branchPoint?: SessionBranchPoint;
  archived?: boolean;
  unread?: boolean;
  labels?: string[];
  isolation?: SessionIsolation;
  metadataRevision?: string;
  personalization?: DesktopChatPersonalizationOverride;
  fastMode?: boolean;
  /** 会话保存的工具选择；未设置时按「新对话默认能力」。 */
  toolSelection?: SessionToolSelection;
  /** 个人助手建的后台会话；侧栏不显示，置顶后照常显示。 */
  background?: SessionBackground;
  hasChildren?: boolean;
  latestRun?: DesktopSessionRunSummary;
}

export type DesktopSessionSearchMatch = Pick<DesktopSessionSummary, "id" | "projectId" | "title" | "firstUserMessage">;

export interface DesktopSessionSearchResult {
  sessions: DesktopSessionSearchMatch[];
  incomplete: boolean;
}

export interface DesktopSessionMetadataReceipt {
  projectId: string;
  sessionId: string;
  metadata: Pick<DesktopSessionSummary, "updatedAt"> & {
    metadataRevision: string;
  } & Partial<Pick<DesktopSessionSummary, "title" | "pinned" | "archived" | "unread" | "fastMode" | "toolSelection" | "personalization">>;
}

export interface DesktopPermissionReceipt {
  projectId: string;
  permissionMode: PermissionMode;
}

export interface DesktopSessionRunSummary {
  runId: string;
  status: RuntimeRunStatus;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  durationMs?: number;
  stopReason?: string;
  resumable?: boolean;
}

export interface DesktopSessionDocument {
  earlierCursor?: string;
  session: DesktopSessionSummary;
  events: SessionEvent[];
  liveEvents: AgentHostEvent[];
  runtimeSnapshot?: InteractiveRuntimeSnapshot;
  limits?: DesktopSessionLimits;
  writerConflict?: DesktopSessionWriterConflict;
  runtimeError?: DesktopRuntimeError;
  recovery?: { canContinue: boolean; message: string; paused: boolean };
}

export interface DesktopRuntimeError {
  /** session_failed 只属于一个会话，其他几种影响整个项目。 */
  kind: "startup_timeout" | "startup_failed" | "protocol_mismatch" | "host_unavailable" | "session_failed";
  message: string;
  retryable: boolean;
}

export interface DesktopRuntimeRetryResult {
  workspace: DesktopWorkspaceSnapshot;
  document?: DesktopSessionDocument;
}

export interface DesktopSessionLimits {
  nearSizeLimit: boolean;
  sizeBytes: number;
  eventCount: number;
  maxSizeBytes: number;
  maxEvents: number;
}

export interface DesktopSessionWriterConflict {
  sessionId: string;
  ownerSurface?: "desktop" | "tui" | "cli";
  ownerPid?: number;
  conflictKind?: "execution" | "external_writer";
  runId?: string;
}

export interface DesktopSessionHandoff {
  projectId: string;
  sessionId: string;
}

export interface DesktopSessionTreePageOptions {
  parentSessionId?: string;
  cursor?: string;
  limit?: number;
  includeArchived?: boolean;
  includePinnedSessions?: boolean;
  sessionIds?: string[];
}

export interface DesktopSessionTreePage {
  projectId: string;
  parentSessionId?: string;
  revision: string;
  sessions: DesktopSessionSummary[];
  pinnedSessions?: DesktopSessionSummary[];
  supplementalSessions?: DesktopSessionSummary[];
  nextCursor?: string;
  revisionChanged?: boolean;
}

export interface DesktopWorkspaceSnapshot {
  project: DesktopProject;
  sessions: DesktopSessionSummary[];
  sessionPage?: DesktopSessionTreePage;
  selectedSessionId?: string;
  runtime?: InteractiveRuntimeSnapshot;
  selectedModel?: ModelRuntimeInfo;
  sessionRuntimes?: Record<string, InteractiveRuntimeSnapshot>;
  runtimeError?: DesktopRuntimeError;
  memory?: DesktopMemorySettings;
  permissionMode: PermissionMode;
  capabilityDefaults: DesktopCapabilityDefaults;
  requiresModelConfiguration: boolean;
  pickerModels: ModelChoice[];
  models: ModelChoice[];
  connections: DesktopModelConnection[];
  runtimeProjection?: DesktopRuntimeProjection;
}

export interface DesktopCapabilityDefaults {
  tools: CapabilitySelectionMode;
  skills: CapabilitySelectionMode;
}

export interface DesktopToolCatalogEntry {
  name: string;
  description: string;
  source: "builtin" | "mcp" | "skill" | "plugin" | "subagent";
  risk?: "read" | "write" | "execute";
  namespace?: { name: string };
  exposure?: import("../tools/types.js").ToolExposure;
}

export interface DesktopPermissionSettings {
  mode: PermissionMode;
  allowTools: string[];
  allowPaths: string[];
  denyPaths: string[];
  criticalAlwaysAsk: boolean;
}

export interface DesktopBootstrap {
  quickChatSettings?: DesktopQuickChatSettings;
  chatResponse?: import("../config/schema.js").ChatResponseSettings;
  version: string;
  platform: NodeJS.Platform;
  projects: DesktopProject[];
  sidebarSessions: DesktopSessionSummary[];
  activeProjectId?: string;
  selectedSessionId?: string;
  activeView: DesktopActiveView;
  workspace?: DesktopWorkspaceSnapshot;
  sidebarWidth: number;
  filePanelWidth: number;
  themePreference: DesktopThemePreference;
  fontPreference: DesktopFontPreference;
  personalWorkspacePath: string;
  /** 当前主对话；还没用过个人助手时为空。可以在任意项目里。 */
  personalMain?: { projectId: string; sessionId: string };
}

export interface DesktopRunReceipt {
  sessionId: string;
  runId: string;
  messageId: string;
}

export interface DesktopAgentEventEnvelope extends AgentRuntimeUpdate {
  projectId: string;
  sessionId?: string;
  primary?: boolean;
}

export interface DesktopAttachment {
  name: string;
  path: string;
  mimeType: string;
  size: number;
}

export interface DesktopWorkspaceFilePreview {
  path: string;
  content?: string;
  bytes: number;
  binary: boolean;
  truncated: boolean;
}

export interface DesktopWorkspaceDirectoryEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
}

export interface DesktopWorkspaceDirectory {
  path: string;
  entries: DesktopWorkspaceDirectoryEntry[];
}

export type DesktopSkillScope = "builtin" | "global" | "project";
export type DesktopSkillEngine = "biny" | "codex" | "claude" | "pi";
export type DesktopSkillSource = "biny" | "agents" | "builtin";

export interface DesktopSkillDiagnostic {
  kind: "unsupported_root" | "unsupported_symlink" | "scan_failed" | "invalid_metadata" | "duplicate_id";
  message: string;
  path?: string;
  ref?: string;
  shadowedBy?: string;
}

export interface DesktopSkillImportCandidate {
  id: string;
  name: string;
  description: string;
  foundIn: DesktopSkillEngine[];
  path: string;
}

export interface DesktopSkillImportResult {
  id: string;
  name: string;
  installedPath: string;
  alreadyInstalled: boolean;
}

export interface DesktopSkillFile {
  path: string;
  name: string;
  kind: "file";
  size: number;
}

export interface DesktopSkillCatalogEntry {
  id: string;
  ref: string;
  name: string;
  description: string;
  scope: DesktopSkillScope;
  source: DesktopSkillSource;
  precedence: number;
  engine: DesktopSkillEngine;
  linkedEngines: DesktopSkillEngine[];
  absolutePath: string;
  mdPath: string;
  projectRoot?: string;
  files: DesktopSkillFile[];
  frontmatter: Record<string, unknown>;
  parseError?: string;
  shadowedBy?: string;
}

export type DesktopSkillActivationSource = "default" | "global" | "project";

export interface DesktopSkillActivation {
  ref: string;
  id: string;
  enabled: boolean;
  globalEnabled: boolean;
  projectOverride?: boolean;
  source: DesktopSkillActivationSource;
}

export interface DesktopSkillSettings {
  projectId: string;
  projectKey: string;
  globalDefaults: Record<string, boolean>;
  projectOverrides: Record<string, boolean>;
  activations: DesktopSkillActivation[];
}

export type DesktopRecipeId = "repeatable-doc-task" | "mcp-pipeline" | "thread-to-workflow";
export type DesktopRecipeState = "dismissed" | "extracted";

export interface DesktopRecipeSlot {
  key: string;
  label: string;
  filled: boolean;
}

export interface DesktopRecipeSuggestion {
  id: DesktopRecipeId;
  title: string;
  description: string;
  slots: DesktopRecipeSlot[];
  extractPrompt: string;
}

export interface DesktopPluginSummary {
  id: string;
  name: string;
  path: string;
  scope: "project" | "global";
  projectId?: string;
  projectName?: string;
  status: "configured" | "missing" | "disabled" | "failed";
  moduleCount: number;
  version?: string;
  category?: string;
  description?: string;
  enabled?: boolean;
  managed?: boolean;
  pluginId?: string;
  entry?: string;
  source?: { repository: string; path: string; branch: string };
  installedAt?: string;
  author?: string;
  homepage?: string;
  configuration?: PluginConfiguration;
  settings?: PluginSettings;
  error?: string;
}

export interface DesktopPluginMarketEntry {
  id: string;
  name: string;
  version: string;
  category: string;
  description: string;
  details: string;
  author?: { name: string; email?: string };
  tags: string[];
  repository: string;
  path: string;
  files?: string[];
  branch?: string;
  entry?: string;
  homepage?: string;
  featured: boolean;
}

export interface DesktopPluginRegistrySnapshot {
  registryUrl: string;
  fetchedAt?: string;
  stale: boolean;
  loadingError?: string;
  plugins: DesktopPluginMarketEntry[];
}

export interface DesktopSkillCatalogSnapshot {
  skills: DesktopSkillCatalogEntry[];
  inventory: DesktopSkillCatalogEntry[];
  unmanagedSkills: DesktopSkillImportCandidate[];
  plugins: DesktopPluginSummary[];
  warnings: string[];
  diagnostics: DesktopSkillDiagnostic[];
}

export type DesktopPluginCatalogSnapshot = Pick<DesktopSkillCatalogSnapshot, "plugins" | "warnings">;

export type DesktopMcpTransport = "stdio" | "remote";
export type DesktopMcpRemoteProtocol = "streamable-http" | "sse";
export type DesktopMcpServerState = "connected" | "connecting" | "disconnected" | "not-started" | "disabled";

export interface DesktopMcpServerSummary {
  name: string;
  id?: string;
  description?: string;
  transport: DesktopMcpTransport | "in-process";
  builtin?: boolean;
  remoteProtocol?: DesktopMcpRemoteProtocol;
  commandOrUrl: string;
  args: string[];
  cwd?: string;
  stderr?: "ignore" | "inherit" | "pipe";
  startupTimeoutMs?: number;
  timeoutMs?: number;
  enabled: boolean;
  state: DesktopMcpServerState;
  toolNames: string[];
  promptNames: string[];
  hasResources: boolean;
  /** 有检索记忆的工具，可以选作记忆来源。 */
  memorySearch?: boolean;
  environmentKeys: string[];
  headerNames: string[];
  lastError?: string;
  oauth?: { clientId?: string; scopes?: string[]; redirectPort?: number };
  authRequired?: boolean;
}

export interface DesktopMcpResourceSummary {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

export interface DesktopMcpServerDetails {
  server: DesktopMcpServerSummary;
  resources: DesktopMcpResourceSummary[];
}

export type DesktopMcpFieldAction = "set" | "keep" | "clear";

export interface DesktopMcpFieldMutation {
  key: string;
  action: DesktopMcpFieldAction;
  value?: string;
}

export interface DesktopMcpServerDraft {
  name: string;
  description?: string;
  transport: DesktopMcpTransport;
  command?: string;
  args: string[];
  cwd?: string;
  stderr?: "ignore" | "inherit" | "pipe";
  url?: string;
  remoteProtocol?: DesktopMcpRemoteProtocol;
  startupTimeoutMs?: number;
  timeoutMs?: number;
  env: DesktopMcpFieldMutation[];
  headers: DesktopMcpFieldMutation[];
  oauth?: { clientId?: string; scopes?: string[]; redirectPort?: number };
}

export interface DesktopMcpCatalogParameter {
  name: string;
  key: string;
  placeholder?: string;
  required: boolean;
}

export interface DesktopMcpCatalogInstallation {
  name: string;
  transport: DesktopMcpTransport;
  remoteProtocol?: DesktopMcpRemoteProtocol;
  command?: string;
  args: string[];
  url?: string;
  parameters: DesktopMcpCatalogParameter[];
  tags: string[];
}

export interface DesktopMcpCatalogEntry {
  id: string;
  name: string;
  description: string;
  author?: string;
  category?: string;
  tags: string[];
  verified: boolean;
  featured: boolean;
  repositoryUrl?: string;
  websiteUrl?: string;
  installations: DesktopMcpCatalogInstallation[];
}

export type DesktopMcpCatalogStatus = "idle" | "loading" | "ready" | "stale" | "error";

export interface DesktopMcpCatalogState {
  status: DesktopMcpCatalogStatus;
  source: string;
  fetchedAt?: string;
  entries: DesktopMcpCatalogEntry[];
  categories: string[];
  error?: string;
}

export interface DesktopMcpTestResult {
  success: boolean;
  state: "connected" | "failed";
  toolNames: string[];
  promptNames: string[];
  hasResources: boolean;
  message?: string;
  error?: string;
}

export interface DesktopMcpSnapshot {
  configRevision: string;
  servers: DesktopMcpServerSummary[];
  catalog: DesktopMcpCatalogState;
  saved?: { runtimeRefresh: "not_needed" | "completed" | "failed"; message?: string };
}

export interface DesktopSkillFilePreview {
  path: string;
  content?: string;
  bytes: number;
  binary: boolean;
  truncated: boolean;
}

export interface DesktopModelConfigurationInput {
  acp?: AcpConfig;
  alias: string;
  displayName: string;
  providerAlias: string;
  providerType: ModelProvider;
  protocol?: "anthropic" | "openai-compatible";
  model: string;
  baseUrl?: string;
  apiKey?: string;
  apiKeyHandle?: string;
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  requiresApiKey?: boolean;
  modelsRequiresApiKey?: boolean;
  supportsTools: boolean;
  supportsThinking?: boolean;
  parallelToolCalls?: boolean;
  reasoningStream?: boolean;
  reasoningSummary?: boolean;
  supportsVision?: boolean;
  supportsAudio?: boolean;
  contextWindow?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  limits?: ModelLimits;
  apiBackend?: ModelApiBackend;
  thinkingLevelMap?: ThinkingLevelMap;
  modelProfile?: ModelProfile;
  compatibility?: ModelCompatibility;
  makeDefault?: boolean;
}

export interface DesktopModelConnection {
  acp?: AcpConfig;
  providerAlias: string;
  providerType: ModelProvider;
  enabled?: boolean;
  supportsEmbedding?: boolean;
  displayName?: string;
  icon?: string;
  protocol?: "anthropic" | "openai-compatible";
  apiBackend?: ModelApiBackend;
  baseUrl?: string;
  requiresApiKey: boolean;
  hasCredential: boolean;
  credentialSource?: "keychain" | "config" | "env";
  apiKeyEnv?: string;
  authMode?: "api-key" | "bearer" | "oauth-bearer";
  oauthProvider?: string;
  oauthExpiresAt?: number;
}

export interface DesktopModelCatalogResult {
  providerAlias: string;
  source: "fetched" | "static";
  fetchedAt: string;
  models: ModelCatalogEntry[];
}

export type DesktopModelLoginProvider = "claude-code" | "openai-codex";
export type DesktopModelLoginMethod = "paste-code" | "browser-callback";

export interface DesktopModelLoginStartResult {
  authRequestId: string;
  stateHint: string;
  method: DesktopModelLoginMethod;
}

export interface DesktopModelConnectionTestResult {
  acp?: AcpSessionInfo;
  ok: boolean;
  message: string;
  latencyMs?: number;
}

export type DesktopWebSearchProvider = WebSearchConfig["provider"];

export interface DesktopWebSearchSettings {
  provider: DesktopWebSearchProvider;
  visibleBrowsing: boolean;
  timeoutMs: number;
  maxResults: number;
}

export type DesktopWebSearchSettingsInput = DesktopWebSearchSettings;

export interface DesktopRedactionSettings {
  enabled: boolean;
}

export type DesktopRedactionSettingsInput = DesktopRedactionSettings;

export type DesktopMaskSegment = MaskSegment;
export type DesktopMaskRecord = MaskRecord;
export type DesktopMaskRecordSummary = MaskRecordSummary;
export type DesktopMaskingOverview = MaskingOverview;

export type DesktopSettingsCredentialPurpose = "model";

export interface DesktopSettingsCredentialScope {
  projectId: string;
  purpose: DesktopSettingsCredentialPurpose;
  providerAlias: string;
}

export interface DesktopStagedSettingsCredential {
  handle: string;
  kind: "api-key" | "oauth-login";
  expiresAt: string;
  provider?: DesktopModelLoginProvider;
}

export interface DesktopStagedModelLoginResult extends DesktopStagedSettingsCredential {
  kind: "oauth-login";
  provider: DesktopModelLoginProvider;
  models: Array<{
    id: string;
    displayName: string;
    supportsThinking: boolean;
  }>;
}

export interface DesktopCookieJarStatus {
  total: number;
  domains: Array<{ domain: string; count: number }>;
  updatedAt?: string;
}

export type DesktopChatInheritance = "inherit";

export interface DesktopChatPersonalizationOverride {
  useMemories: DesktopChatInheritance | boolean;
  contributeMemories: DesktopChatInheritance | boolean;
}

export interface DesktopResolvedPersonalization {
  useMemories: boolean;
  contributeMemories: boolean;
}

export interface DesktopPersonalizationOverview {
  configRevision: string;
  memory: DesktopMemorySettings;
  chat?: {
    sessionId: string;
    override: DesktopChatPersonalizationOverride;
    effective: DesktopResolvedPersonalization;
    metadataRevision: string;
  };
}

export type DesktopMemorySettings = MemoryPolicy;

export type DesktopCompactionSettings = CompactionConfig;

export type DesktopChatParamsSettings = ChatParamsConfig;

export interface DesktopMemoryEntry {
  id: string;
  originalId?: string;
  revision: number;
  content: string;
  source: string;
  tags: string[];
  rationale?: string;
  importance: number;
  createdAt: string;
  updatedAt: string;
  durability: MemoryDurability;
  expiresAt?: string;
  accessCount: number;
  lastAccessedAt?: string;
  archivedAt?: string;
  archivedReason?: MemoryArchiveReason;
  mergedInto?: string;
  archivedBy?: string;
  /** 产生这条记忆的会话。 */
  threadId?: string;
  /** 不为空表示来自屏幕活动。 */
  activitySource?: string;
}

export interface DesktopMemoryOverview {
  configRevision: string;
  revision: number;
  settings: DesktopMemorySettings;
  totalEntries: number;
  memoryStats: {
    total: number;
    autoGenerated: number;
    manualAdded: number;
    fromActivity: number;
  };
  maintenance: MemoryMaintenanceStatus;
  entries: DesktopMemoryEntry[];
}

export interface DesktopMemoryStats {
  configRevision: string;
  revision: number;
  settings: DesktopMemorySettings;
  totalEntries: number;
  memoryStats: {
    total: number;
    autoGenerated: number;
    manualAdded: number;
    fromActivity: number;
  };
  maintenance: MemoryMaintenanceStatus;
  /** 提取记忆的模型最近一次出错；恢复正常或换了模型后没有。 */
  extractionFailure?: MemoryExtractionFailure;
}

export interface DesktopMemoryArchiveMutationResult extends DesktopMemoryStats {
  mergedTarget: { id: string; content: string } | null;
}

export interface DesktopMemoryEntriesPage {
  revision: number;
  entries: DesktopMemoryEntry[];
  total: number;
  offset: number;
  limit: number;
}

export interface DesktopMemoryArchivePage {
  revision: number;
  entries: DesktopMemoryEntry[];
  chains?: Record<string, { finalId: string; depth: number }>;
  total: number;
  offset: number;
  limit: number;
}

export interface DesktopMemorySettingsSnapshot {
  configRevision: string;
  settings: DesktopMemorySettings;
}

export interface DesktopMemorySearchMatch {
  id: string;
  originalId?: string;
  content: string;
  source: string;
  tags: string[];
  importance: number;
  createdAt: string;
  updatedAt: string;
  durability: MemoryDurability;
  expiresAt?: string;
  path: string;
  excerpt: string;
  score: number;
  accessCount: number;
  lastAccessedAt?: string;
  archivedAt?: string;
  archivedReason?: MemoryArchiveReason;
  mergedInto?: string;
  archivedBy?: string;
}

export type DesktopMemorySleepPreview = MemorySleepPreview;

export interface DesktopEmbeddingModelDescriptor extends EmbeddingModelDescriptor {
  privacyEndpointHash?: string;
}

export type DesktopMemoryEmbeddingStatus = Omit<MemoryEmbeddingRuntimeStatus, "models"> & {
  models: DesktopEmbeddingModelDescriptor[];
};

export interface DesktopMemoryEmbeddingCancellationResult {
  cancelled: boolean;
  status: DesktopMemoryEmbeddingStatus;
}

export interface DesktopMemoryEmbeddingDeleteResult {
  filesDeleted: number;
  bytesFreed: number;
  status: DesktopMemoryEmbeddingStatus;
}

export interface DesktopMemorySettingsInput {
  expectedRevision: string;
  settings: DesktopMemorySettings;
}

export interface DesktopSubagentSettings {
  enabled: boolean;
  runtime: "auto" | "builtin" | "codex" | "claude-code" | "acp";
  providerAlias?: string;
  model?: string;
}

export interface DesktopSettingsModelsSnapshot {
  configured: ModelChoice[];
  connections: DesktopModelConnection[];
  selectedModel?: ModelRuntimeInfo;
  catalogs?: Record<string, ModelCatalogEntry[]>;
  embeddingModels: DesktopEmbeddingModelDescriptor[];
  defaultModel: string;
  toolModel?: string;
  toolModelThinking?: ToolModelThinking;
  visionModel?: string;
  visionModelEnabled?: boolean;
  resolvedToolModel?: string;
  thinking: ThinkingSelection;
  modelProfiles: Record<string, Record<string, ModelProfile>>;
}

export interface DesktopSettingsChatSnapshot {
  sessionId: string;
  metadataRevision: string;
  personalization: DesktopChatPersonalizationOverride;
}

export interface DesktopSettingsPendingRecovery {
  journalId: string;
  message: string;
}

export interface DesktopSettingsDraftState {
  dirty: boolean;
  canSave: boolean;
  open: boolean;
}

export type DesktopSettingsCloseIntent = "window" | "quit";

export interface DesktopSettingsCloseRequest {
  requestId: string;
  intent: DesktopSettingsCloseIntent;
  canSave: boolean;
}

export type DesktopSettingsCloseResponse = "saved" | "discarded" | "cancelled";

export interface DesktopSettingsSnapshot {
  projectId: string;
  hasRunningTasks: boolean;
  preferenceRevision: number;
  configRevision: string;
  themePreference: DesktopThemePreference;
  fontPreference: DesktopFontPreference;
  activity: ActivitySettings;
  identity: DesktopIdentitySettings;
  memory: DesktopMemorySettings;
  compaction: DesktopCompactionSettings;
  chatParams: DesktopChatParamsSettings;
  rtkEnabled?: boolean;
  toolExecutionMode: "direct" | "code_mode";
  subagent: DesktopSubagentSettings;
  externalSubagentBlockers: string[];
  permission: DesktopPermissionSettings;
  webSearch: DesktopWebSearchSettings;
  redaction: DesktopRedactionSettings;
  models: DesktopSettingsModelsSnapshot;
  skills: DesktopSkillSettings;
  chat?: DesktopSettingsChatSnapshot;
  pendingRecovery?: DesktopSettingsPendingRecovery;
}

export interface DesktopSettingsModelsInput {
  providerApiFormats?: Record<string, ModelApiBackend | "auto">;
  customProviders?: DesktopCustomProviderInput[];
  removeProviderAliases?: string[];
  upserts: DesktopModelConfigurationInput[];
  removeAliases: string[];
  toolModel?: { alias?: string };
  toolModelThinking?: ToolModelThinking;
  visionModel?: { alias?: string };
  visionModelEnabled?: boolean;
  defaultModel?: {
    alias: string;
    thinking: ThinkingSelection;
  };
  oauthCredentialHandles?: string[];
  modelProfiles?: Record<string, Record<string, ModelProfile>>;
}

export interface DesktopCustomProviderInput {
  alias: string;
  enabled?: boolean;
  clearApiKey?: boolean;
  displayName?: string;
  icon?: string | null;
  baseUrl?: string;
  protocol?: "anthropic" | "openai-compatible";
  apiBackend?: ModelApiBackend;
  apiKey?: string;
  apiKeyHandle?: string;
}

export interface DesktopSettingsChatInput {
  sessionId: string;
  expectedMetadataRevision: string;
  personalization: DesktopChatPersonalizationOverride;
}

export interface DesktopSettingsSaveInput {
  expectedPreferenceRevision: number;
  expectedConfigRevision: string;
  themePreference?: DesktopThemePreference;
  fontPreference?: DesktopFontPreference;
  activity?: ActivitySettingsInput;
  identity?: DesktopIdentitySettings;
  memory?: DesktopMemorySettings;
  compaction?: DesktopCompactionSettings;
  chatParams?: DesktopChatParamsSettings;
  rtkEnabled?: boolean;
  toolExecutionMode?: "direct" | "code_mode";
  subagent?: DesktopSubagentSettings;
  permission?: DesktopPermissionSettings;
  webSearch?: DesktopWebSearchSettingsInput;
  redaction?: DesktopRedactionSettingsInput;
  models?: DesktopSettingsModelsInput;
  skills?: DesktopSkillSettingsInput;
  chat?: DesktopSettingsChatInput;
}

export interface DesktopSkillSettingsInput {
  globalDefaults: Record<string, boolean>;
  projectOverrides: Record<string, boolean>;
}

export type DesktopSettingsSegment = "preferences" | "config" | "chat_metadata";

export interface DesktopSettingsConflict {
  segment: DesktopSettingsSegment;
  expectedRevision: string;
  actualRevision: string;
}

export interface DesktopSettingsModelSelectionReceipt {
  projectId: string;
  hasRunningTasks: boolean;
  preferenceRevision: number;
  configRevision: string;
  models: Pick<DesktopSettingsModelsSnapshot, "toolModel" | "toolModelThinking" | "visionModel" | "visionModelEnabled" | "resolvedToolModel">;
}

export type DesktopSettingsPreferencesReceipt = Pick<DesktopSettingsSnapshot,
  "projectId" | "hasRunningTasks" | "preferenceRevision" | "themePreference" | "fontPreference" | "pendingRecovery">;

export type DesktopSettingsNonModelReceipt = Omit<DesktopSettingsSnapshot, "models">;

export type DesktopSettingsSaveResult =
  | {
      status: "committed";
      journalId: string;
      appliedFields: string[];
      snapshot: DesktopSettingsSnapshot;
      modelSelection?: undefined;
      preferences?: undefined;
      settings?: undefined;
    }
  | {
      status: "committed";
      journalId: string;
      appliedFields: string[];
      snapshot?: undefined;
      modelSelection: DesktopSettingsModelSelectionReceipt;
      preferences?: undefined;
      settings?: undefined;
    }
  | {
      status: "committed";
      journalId: string;
      appliedFields: string[];
      snapshot?: undefined;
      modelSelection?: undefined;
      preferences: DesktopSettingsPreferencesReceipt;
      settings?: undefined;
    }
  | {
      status: "committed";
      journalId: string;
      appliedFields: string[];
      snapshot?: undefined;
      modelSelection?: undefined;
      preferences?: undefined;
      settings: DesktopSettingsNonModelReceipt;
    }
  | {
      status: "rolled_back";
      journalId?: string;
      conflicts?: DesktopSettingsConflict[];
      message?: string;
      draftRetained: true;
      snapshot: DesktopSettingsSnapshot;
      preferences?: undefined;
      settings?: undefined;
    }
  | {
      status: "rolled_back";
      journalId?: string;
      conflicts?: DesktopSettingsConflict[];
      message?: string;
      draftRetained: true;
      snapshot?: undefined;
      preferences: DesktopSettingsPreferencesReceipt;
      settings?: undefined;
    }
  | {
      status: "rolled_back";
      journalId?: string;
      conflicts?: DesktopSettingsConflict[];
      message?: string;
      draftRetained: true;
      snapshot?: undefined;
      preferences?: undefined;
      settings: DesktopSettingsNonModelReceipt;
    }
  | {
      status: "recovery_required";
      journalId: string;
      message: string;
      snapshot?: DesktopSettingsSnapshot;
      preferences?: DesktopSettingsPreferencesReceipt;
      settings?: DesktopSettingsNonModelReceipt;
    };

export interface DesktopMemoryEntryInput {
  content: string;
  tags?: string[];
  importance?: number;
  durability?: MemoryDurability;
  rationale?: string;
}

export interface DesktopMemoryEntryPatch {
  content?: string;
  tags?: string[];
  importance?: number;
  durability?: MemoryDurability;
  rationale?: string;
}

export type DesktopSlashCommand = SlashCommandDefinition;

export const DESKTOP_SLASH_COMMANDS: DesktopSlashCommand[] = slashCommandsForSurface("desktop");

/** 输入框里选好的设置。目标会自动续跑，后续回合没有输入框可读，所以执行前先写进会话。isolated 只用于新任务。 */
export interface DesktopGoalSettings {
  isolated?: boolean;
  personalization?: DesktopChatPersonalizationOverride;
  toolSelection?: SessionToolSelection;
  fastMode?: boolean;
}

export interface DesktopSlashResult {
  command: string;
  title: string;
  content: string;
  compaction?: { outcome: "compacted" | "unchanged" };
  sessionId?: string;
  sessionGoal?: { action: "get" | "set" | "pause" | "resume" | "clear"; status?: SessionGoalStatus };
  chatMetadata?: { receipt: DesktopSessionMetadataReceipt; previousRevision: string };
}

/** 设置「个人助手」页：主动问候、后台结果回报与用户不在场时各类操作的档位。 */
export interface DesktopPersonalSettings extends PersonalRunSettings {
  checkIn: boolean;
}

/** 换下来的主对话；projectName 只在不属于「个人」工作区时给出。 */
export interface DesktopPersonalPastMain {
  projectId: string;
  projectName?: string;
  sessionId: string;
  title: string;
  endedAt: string;
}

export interface DesktopPersonalSettingsPatch {
  reportResults?: boolean;
  permissions?: Partial<PersonalPermissions>;
  /** null 关闭安静时段。 */
  quietHours?: PersonalQuietHours | null;
  /** null 关闭回执表情。 */
  receiptEmoji?: string | null;
}

/** 「今日」「例行任务」页上的操作。例行任务的操作只对个人助手工作区里的任务有效。 */
export type DesktopPersonalAction = PersonalAction;

/** 个人助手主动问候的定时任务 ID；它的启停归设置「个人助手」页的开关管，定时任务页不直接编辑或删除。 */
export const personalCheckInAutomationId = "personal-check-in";

/** 设置「定时任务」页的一行：定义、下一次时间与最近的触发记录（新的在前）。 */
export interface DesktopAutomationItem {
  projectId: string;
  projectName: string;
  automationId: string;
  name: string;
  triggerType: "heartbeat" | "cron" | "interval" | "once";
  schedule: { cron?: string; timezone?: string; intervalMs?: number; at?: string; jitterMs?: number };
  prompt: string;
  /** 绑定的会话；没有时每次在独立会话中运行。 */
  sessionId?: string;
  status: "active" | "paused" | "completed" | "failed" | "expired";
  nextFireAt?: string;
  lastFireAt?: string;
  /** 已触发次数和结束条件：跑满几次、到哪天为止。 */
  fireCount?: number;
  maxFires?: number;
  expiresAt?: string;
  runs: Array<{ fireId: string; status: string; scheduledAt: string; runId?: string; error?: string }>;
}

export interface DesktopAutomationOverview {
  items: DesktopAutomationItem[];
  failures: Array<{ projectId: string; projectName: string; error: string }>;
}

export interface DesktopRuntimeProjection {
  tasks: unknown;
  automations: unknown;
  pendingFires: unknown;
  graphs: unknown;
  capabilities: unknown;
  worktrees: DesktopWorktreeStatus[];
}

export interface DesktopPlanProjection {
  sessionId: string;
  plans: Array<ReturnType<typeof planStatus>>;
  todos?: TodoItem[];
  goal?: SessionGoalRecord;
}

export type DesktopWorktreeLifecycleStatus = "active" | "merged" | "conflicted" | "orphaned" | "kept";

export interface DesktopWorktreeStatus {
  sessionId: string;
  status: DesktopWorktreeLifecycleStatus;
  exists: boolean;
  dirty: boolean;
  mergedIntoBase: boolean;
  /** 分支还停在创建时的提交。旧版后台不提供。 */
  unchanged?: boolean;
  /** 目录还在，但 Git 读不了它，或者它已经不在登记的分支上。 */
  problem?: "unreadable" | "off-branch";
}

export type DesktopRuntimeMutation =
  | "plan.start"
  | "session.goal.set"
  | "session.goal.pause"
  | "session.goal.resume"
  | "session.goal.clear"
  | "task.create"
  | "task.start"
  | "task.run"
  | "task.message"
  | "task.continue"
  | "task.cancel"
  | "task.approve"
  | "task.resume"
  | "task.retry"
  | "automation.create"
  | "automation.update"
  | "automation.pause"
  | "automation.resume"
  | "automation.run"
  | "automation.delete"
  | "graph.pause"
  | "graph.resume"
  | "graph.cancel"
  | "capability.register"
  | "capability.replace"
  | "capability.admit"
  | "capability.reject"
  | "capability.release"
  | "capability.invoke"
  | "capability.accept"
  | "capability.start"
  | "capability.result"
  | "capability.chunk"
  | "capability.fail"
  | "capability.cancel"
  | "worktree.merge"
  | "worktree.remove";

export type DesktopMenuAction = "capture-window" | "new-task" | "open-project" | "search" | "settings" | "activity-settings" | "toggle-sidebar" | "focus-composer";
export interface DesktopSessionTarget {
  projectId: string;
  sessionId: string;
}

export interface DesktopSessionDeleteResult {
  cancelled: boolean;
  deleted: DesktopSessionTarget[];
  failures: Array<DesktopSessionTarget & { error: string }>;
}

export type DesktopSessionMenuAction = "rename" | "pin" | "unpin" | "archive" | "unarchive" | "duplicate" | "export-bundle" | "export-claude" | "delete" | "set-main";

export interface DesktopTerminalHandle {
  terminalId: string;
  replay: string;
  sequence: number;
}

export interface DesktopTerminalTab {
  terminalId: string;
  slotId: string;
}

export type DesktopQueuedMessageAction = "update" | "remove" | "move" | "steer" | "send-all";

export interface DesktopQueuedMessageMutation {
  messageId?: string;
  input?: string;
  targetMessageId?: string;
  placeAfter?: boolean;
}

export type DesktopTerminalEvent =
  | { terminalId: string; type: "data"; data: string; sequence: number }
  | { terminalId: string; type: "exit"; exitCode: number; sequence: number };

export interface DesktopToolOptimizationStats extends ToolOptimizationOverview {
  incompleteSessions: number;
  stale?: boolean;
}

export interface DesktopRemoteClientStatus {
  hosts: Array<{ id: string; label: string; addedAt: string; lastUsedAt?: string }>;
  openOnLaunch: "none" | "last";
  lastHostId?: string;
  persistent: boolean;
}
export type DesktopRemoteClientOpenInput = { link: string; remember: boolean } | { hostId: string };

/** 经 SSH 使用的远程主机：项目文件和命令在主机上，会话与设置留在本机。 */
export interface DesktopRemoteHost {
  id: string;
  name: string;
  sshTarget: string;
  port?: number;
  status: { state: "unknown" | "connected" | "error"; error?: string; latencyMs?: number };
  projectCount: number;
}
export interface DesktopRemoteHostsSnapshot {
  hosts: DesktopRemoteHost[];
  /** ~/.ssh/config 里还没添加的主机。 */
  sshConfig: Array<{ alias: string; hostname?: string; user?: string; port?: number }>;
}
export interface DesktopRemoteDirectory { path: string; parent: string | null; entries: Array<{ name: string; isDirectory: boolean }> }

export interface DesktopBackgroundProcessOutputOptions {
  offset?: number;
  maxBytes?: number;
  fromEnd?: boolean;
}

export interface DesktopBackgroundProcessOutput {
  processId: string;
  content: string;
  startOffset: number;
  nextOffset: number;
  totalBytes: number;
  omittedBefore: boolean;
  hasMore: boolean;
  pendingUtf8Bytes?: number;
  gap?: { startOffset: number; endOffset: number };
  droppedBytes?: number;
  logError?: string;
}

export interface DesktopBackgroundProcessOutputResult {
  process: BackgroundProcessSnapshot;
  output: DesktopBackgroundProcessOutput;
}

/**
 * 桌面请求的唯一定义：方法名与 desktopIpc 相同，参数按顺序传入。
 * 带 projectId 和可选 sessionId 的请求，用 sessionId 指明独立工作树里的会话。
 * 处理函数的参数和返回值由类型检查核对，原生界面使用的 Go 定义由 scripts/generate-mygo-protocol.mjs 生成。
 */
export interface DesktopApi {
  remoteAccessStatus(): Promise<RemoteAccessStatus>;
  personalMain(): Promise<{ projectId: string; sessionId: string }>;
  /** 只读个人助手设置，不为查看而创建主对话。 */
  personalSettings(): Promise<DesktopPersonalSettings>;
  personalSetCheckIn(enabled: boolean): Promise<boolean>;
  personalUpdateSettings(patch: DesktopPersonalSettingsPatch): Promise<DesktopPersonalSettings>;
  /** 把任意项目里的一条会话设为主对话；之前的进「过去的主对话」。 */
  personalSetMain(projectId: string, sessionId: string): Promise<{ projectId: string; sessionId: string }>;
  /** 在「个人」工作区新建一条主对话。 */
  personalNewMain(): Promise<{ projectId: string; sessionId: string }>;
  personalPastMains(): Promise<DesktopPersonalPastMain[]>;
  /** 「今日」「例行任务」和运行中的任务；还没用过个人助手时各项为空。 */
  personalOverview(): Promise<PersonalOverview>;
  personalAction(action: DesktopPersonalAction): Promise<void>;
  /** 主动偏好：「以后别提醒我…」这类话记下的条目。 */
  personalPreferences(): Promise<PersonalPreference[]>;
  personalAddPreference(text: string): Promise<PersonalPreference[]>;
  personalRemovePreference(id: string): Promise<PersonalPreference[]>;
  /** 你给一条消息加或删表情；返回这条消息现在的表情。 */
  messageReact(projectId: string, sessionId: string, messageId: string, emoji: string, remove: boolean): Promise<MessageReaction[]>;
  /** 用已保存的中继与令牌开启远程访问。 */
  remoteAccessStart(): Promise<RemoteAccessStatus>;
  remoteAccessSetRelay(relay: string | null): Promise<RemoteAccessStatus>;
  remoteAccessSetToken(token: string | null): Promise<RemoteAccessStatus>;
  remoteAccessStop(): Promise<RemoteAccessStatus>;
  remoteAccessRegenerate(): Promise<RemoteAccessStatus>;
  remoteAccessSetHostName(name: string): Promise<RemoteAccessStatus>;
  remoteAccessRemoveDevice(deviceId: string): Promise<RemoteAccessStatus>;
  remoteAccessSetRemoteControl(deviceId: string, policy: "ask" | "always"): Promise<RemoteAccessStatus>;
  remoteClientStatus(): Promise<DesktopRemoteClientStatus>;
  remoteClientOpen(input: DesktopRemoteClientOpenInput): Promise<DesktopRemoteClientStatus>;
  remoteClientForget(hostId: string): Promise<DesktopRemoteClientStatus>;
  remoteClientSetOpenOnLaunch(mode: DesktopRemoteClientStatus["openOnLaunch"]): Promise<DesktopRemoteClientStatus>;
  remoteHosts(): Promise<DesktopRemoteHostsSnapshot>;
  remoteHostCreate(input: { sshTarget: string; name?: string }): Promise<DesktopRemoteHostsSnapshot>;
  remoteHostRemove(hostId: string): Promise<DesktopRemoteHostsSnapshot>;
  remoteHostTest(hostId: string): Promise<DesktopRemoteHostsSnapshot>;
  remoteHostBrowse(hostId: string, path?: string): Promise<DesktopRemoteDirectory>;
  /** 把主机上的目录加为项目并返回它的工作区；同一目录重复添加得到同一项目。 */
  remoteHostOpenProject(hostId: string, path: string): Promise<DesktopWorkspaceSnapshot>;
  rtkStatus(): Promise<{ path?: string; version?: string; reason?: string }>;
  toolOptimizationDetail(projectId: string, sessionId: string, toolCallId: string): Promise<{ events: SessionEvent[] }>;
  toolOptimizationStats(days: 1 | 7 | 30 | "all", projectId?: string, sessionId?: string, refresh?: boolean): Promise<DesktopToolOptimizationStats>;
  applicationImports(): Promise<ApplicationImportSnapshot>;
  previewApplicationImport(source: ApplicationImportSource): Promise<ApplicationImportPreview | undefined>;
  runApplicationImport(input: { previewId: string; itemIds: string[]; projectId: string }): Promise<ApplicationImportHistory>;
  setApplicationImportSync(enabled: boolean): Promise<ApplicationImportSnapshot>;
  configureApplicationImportSync(input: { previewId: string; itemIds: string[]; projectId: string }): Promise<ApplicationImportSnapshot>;
  syncApplicationImports(): Promise<ApplicationImportSnapshot>;
  activitySuggestions(): Promise<string[]>;
  bootstrap(): Promise<DesktopBootstrap>;
  openProject(): Promise<DesktopWorkspaceSnapshot | undefined>;
  createEmptyProject(siteUrl?: string): Promise<DesktopWorkspaceSnapshot | undefined>;
  selectProject(projectId: string): Promise<DesktopWorkspaceSnapshot>;
  commitSelection(projectId: string, sessionId: string | undefined, activeView: DesktopActiveView): Promise<void>;
  setActiveView(activeView: DesktopActiveView): Promise<void>;
  setProjectPinned(projectId: string, pinned: boolean): Promise<DesktopProject>;
  reorderProjects(projectIds: string[]): Promise<DesktopProject[]>;
  renameProject(projectId: string, name: string): Promise<DesktopProject>;
  removeProject(projectId: string): Promise<DesktopBootstrap>;
  refreshProject(projectId: string): Promise<DesktopWorkspaceSnapshot>;
  projectGitStatus(projectId: string, sessionId?: string): Promise<DesktopGitStatus>;
  initializeProjectGit(projectId: string): Promise<DesktopGitStatus>;
  commitProjectFiles(projectId: string, input: DesktopGitCommitInput, sessionId?: string): Promise<DesktopGitStatus>;
  projectGitRemote(projectId: string, action: "pull" | "push", sessionId?: string): Promise<DesktopGitStatus>;
  listProjectBranches(projectId: string): Promise<DesktopGitBranch[]>;
  switchProjectBranch(projectId: string, branchName: string): Promise<DesktopWorkspaceSnapshot>;
  createProjectBranch(projectId: string, branchName: string): Promise<DesktopWorkspaceSnapshot>;
  revealProject(projectId: string): Promise<void>;
  openProjectTerminal(projectId: string): Promise<void>;
  /** reuseWorkspace 时沿用已打开的工作区，不返回内容。 */
  startDraft(projectId: string, isolation?: "shared" | "worktree", reuseWorkspace?: boolean): Promise<DesktopWorkspaceSnapshot | undefined>;
  readEarlierHistory(projectId: string, sessionId: string, before: string): Promise<{ events: SessionEvent[]; earlierCursor?: string }>;
  readSessionTrace(projectId: string, sessionId: string): Promise<SessionEvent[]>;
  openSession(projectId: string, sessionId: string): Promise<DesktopSessionDocument>;
  retryRuntime(projectId: string, sessionId?: string): Promise<DesktopRuntimeRetryResult>;
  listSessionTreePage(projectId: string, options?: DesktopSessionTreePageOptions): Promise<DesktopSessionTreePage>;
  searchSessions(query: string): Promise<DesktopSessionSearchResult>;
  renameSession(projectId: string, sessionId: string, title: string, expectedRevision?: string): Promise<DesktopSessionMetadataReceipt>;
  pinSession(projectId: string, sessionId: string, pinned: boolean, expectedRevision?: string): Promise<DesktopSessionMetadataReceipt>;
  archiveSession(projectId: string, sessionId: string, archived: boolean, expectedRevision?: string): Promise<DesktopSessionMetadataReceipt>;
  setSessionFastMode(projectId: string, sessionId: string, fastMode: boolean, expectedRevision?: string): Promise<DesktopSessionMetadataReceipt>;
  setSessionToolSelection(projectId: string, sessionId: string, selection: SessionToolSelection): Promise<DesktopSessionMetadataReceipt>;
  markSessionRead(projectId: string, sessionId: string, expectedRevision?: string): Promise<DesktopSessionMetadataReceipt>;
  duplicateSession(projectId: string, sessionId: string): Promise<DesktopWorkspaceSnapshot>;
  /** 先问一次；confirm 为 false 时不弹窗。返回是否继续删除。 */
  confirmSessionDeletion(targets: DesktopSessionTarget[], confirm?: boolean): Promise<boolean>;
  deleteSessions(targets: DesktopSessionTarget[]): Promise<DesktopSessionDeleteResult>;
  exportSession(projectId: string, sessionId: string, format: "biny" | "claude"): Promise<void>;
  importSession(projectId: string): Promise<DesktopWorkspaceSnapshot | undefined>;
  preparePrompt(projectId: string): Promise<void>;
  sendPrompt(
    projectId: string,
    sessionId: string | undefined,
    input: string,
    attachments: DesktopAttachment[],
    delivery?: "steer" | "queue",
    personalization?: DesktopChatPersonalizationOverride,
    idempotencyKey?: string,
    promptContext?: string,
    capabilitySelection?: AgentCapabilitySelection,
    fastMode?: boolean,
    expectedRunId?: string
  ): Promise<DesktopRunReceipt>;
  mutateQueuedMessage(
    projectId: string,
    sessionId: string,
    action: DesktopQueuedMessageAction,
    mutation?: DesktopQueuedMessageMutation
  ): Promise<void>;
  toolCatalog(projectId: string): Promise<DesktopToolCatalogEntry[]>;
  resumeInterruptedTurn(projectId: string, sessionId: string): Promise<DesktopRunReceipt | undefined>;
  editPrompt(projectId: string, sessionId: string, userMessageIndex: number | string, input: string, attachments: DesktopAttachment[], idempotencyKey?: string): Promise<DesktopRunReceipt>;
  retryPrompt(projectId: string, sessionId: string, targetMessageId: string, input: string, attachments: DesktopAttachment[], idempotencyKey?: string): Promise<DesktopRunReceipt>;
  switchMessageVersion(projectId: string, sessionId: string, messageId: string, direction: "prev" | "next"): Promise<DesktopSessionDocument>;
  cancelRun(projectId: string, runId: string): Promise<void>;
  runSlashCommand(projectId: string, sessionId: string | undefined, command: string, settings?: DesktopGoalSettings): Promise<DesktopSlashResult>;
  runInspectorCommand(projectId: string, owner: string, kind: "review" | "side-chat", input: string, history: import("./inspectorTask.js").InspectorMessage[]): Promise<DesktopSlashResult>;
  resolvePermission(projectId: string, requestId: string, result: PermissionResult): Promise<void>;
  answerUserInput(projectId: string, sessionId: string, runId: string, toolCallId: string, response: UserInputResponse): Promise<void>;
  setPermissionMode(projectId: string, mode: PermissionMode): Promise<DesktopPermissionReceipt>;
  switchModel(projectId: string, alias: string, thinking: ThinkingSelection): Promise<ModelRuntimeInfo>;
  testModelConfiguration(projectId: string, configuration: DesktopModelConfigurationInput): Promise<DesktopModelConnectionTestResult>;
  /** 测试当前实际使用的工具模型，包括自动选择的。 */
  testToolModel(projectId: string): Promise<ToolModelTestResult>;
  readModelApiKey(projectId: string, providerAlias: string): Promise<string | undefined>;
  fetchModelCatalog(projectId: string, providerAlias: string, force?: boolean): Promise<DesktopModelCatalogResult>;
  startModelLogin(projectId: string, provider: DesktopModelLoginProvider): Promise<DesktopModelLoginStartResult>;
  cancelModelLogin(projectId: string, provider: DesktopModelLoginProvider, authRequestId: string): Promise<void>;
  compact(projectId: string, hint?: string): Promise<string>;
  taskInspection(projectId: string, sessionId: string, taskRunId: string, options?: TaskInspectionOptions): Promise<TaskInspection>;
  readBackgroundProcessOutput(projectId: string, sessionId: string, processId: string, options?: DesktopBackgroundProcessOutputOptions): Promise<DesktopBackgroundProcessOutputResult>;
  stopBackgroundProcess(projectId: string, sessionId: string, processId: string): Promise<BackgroundProcessSnapshot>;
  runtimeProjection(projectId: string): Promise<DesktopRuntimeProjection>;
  planProjection(projectId: string, sessionId: string): Promise<DesktopPlanProjection>;
  runtimeMutation(projectId: string, operation: DesktopRuntimeMutation, payload?: Record<string, unknown>): Promise<unknown>;
  /** 所有项目的定时任务，供设置「定时任务」页使用。 */
  automationOverview(): Promise<DesktopAutomationOverview>;
  runtimeEvents(projectId: string, afterSequence?: number, limit?: number): Promise<unknown>;
  openBrowser(url?: string, purpose?: "google" | "xiaohongshu" | "webfetch"): Promise<void>;
  startProjectPreview(projectId: string, entry?: string, sessionId?: string): Promise<{ kind: "script"; terminalId: string; replay: string; sequence: number; command: string } | { kind: "static"; url: string }>;
  projectPreviewAvailability(projectId: string, sessionId?: string): Promise<{ available: true; command: string } | { available: true; kind: "static"; entry: string; entries: string[] } | { available: false; reason: string }>;
  projectPreviewStatus(projectId: string, sessionId?: string): Promise<{ kind: "starting"; terminalId: string; message?: string } | { kind: "script"; terminalId: string; url: string } | { kind: "static"; url: string } | { kind: "failed"; error: string } | { kind: "stopped" }>;
  stopProjectPreview(projectId: string, sessionId?: string): Promise<void>;
  browserSnapshot(projectId: string): Promise<DesktopBrowserSnapshot>;
  browserEnvironments(): Promise<DesktopBrowserEnvironment[]>;
  browserEnvironmentCreate(input: DesktopBrowserEnvironmentInput): Promise<DesktopBrowserEnvironment>;
  browserEnvironmentUpdate(id: string, input: DesktopBrowserEnvironmentInput): Promise<DesktopBrowserEnvironment>;
  browserEnvironmentDelete(id: string): Promise<void>;
  browserEnvironmentClear(id: string): Promise<void>;
  browserEnvironmentImportCookies(sourceId: string, targetId: string): Promise<{ imported: number; failed: number }>;
  browserInspect(projectId: string, tabId: string, enabled: boolean): Promise<DesktopBrowserSnapshot>;
  browserCapture(projectId: string, tabId: string, selection?: boolean): Promise<LocalReferenceResult>;
  browserRelayStatus(): Promise<{ running: boolean; connected: boolean; browsers: Array<{ browserId: string; browserName: string }>; state?: "ready" | "not_installed" | "away" | "outdated" | "off" }>;
  browserRelayInstall(): Promise<{ extensionPath: string }>;
  browserRelayOpenChrome(): Promise<void>;
  browserRelaySetup(regenerate?: boolean): Promise<{ extensionPath: string }>;
  browserRelayDisconnect(): Promise<void>;
  browserAction(projectId: string, action: DesktopBrowserAction): Promise<DesktopBrowserSnapshot>;
  browserBounds(projectId: string, tabId: string, bounds?: DesktopBrowserBounds): Promise<void>;
  cookieJarStatus(): Promise<DesktopCookieJarStatus>;
  exportCookies(): Promise<DesktopCookieJarStatus>;
  importCookies(): Promise<DesktopCookieJarStatus>;
  listBrowserProfiles(): Promise<Array<{ id: string; appName: string; profileName: string; userName?: string }>>;
  importBrowserProfile(profileId: string): Promise<{ imported: number; failed: number; appName: string }>;
  clearCookies(): Promise<DesktopCookieJarStatus>;
  personalizationOverview(projectId: string, sessionId?: string): Promise<DesktopPersonalizationOverview>;
  saveChatPersonalization(projectId: string, sessionId: string, input: DesktopChatPersonalizationOverride, expectedRevision: string): Promise<DesktopSessionMetadataReceipt>;
  memoryOverview(projectId: string): Promise<DesktopMemoryOverview>;
  memoryStats(projectId: string): Promise<DesktopMemoryStats>;
  memoryEntries(projectId: string, offset: number, limit: number, includeArchived?: boolean, origin?: MemoryOriginFilter): Promise<DesktopMemoryEntriesPage>;
  referenceKinds(): Promise<Array<{ kind: LocalReferenceKind; label: string }>>;
  referenceSearch(projectId: string, query: string, kind?: LocalReferenceKind, timeZone?: string, scope?: LocalReferenceSearchScope, sessionId?: string): Promise<LocalReferenceResult[]>;
  /** sessionId 是引用所在的会话，独立工作树的会话按自己的目录读取文件。 */
  referenceResolve(projectId: string, uri: string, sessionId?: string): Promise<LocalReferenceResult>;
  referenceBacklinks(projectId: string, uri: string): Promise<LocalReferenceLink[]>;
  referenceCaptureSnippet(projectId: string, sourceUri: string, start: number, end: number): Promise<LocalReferenceResult>;
  referenceCaptureQuote(projectId: string, sourceUri: string, quote: string): Promise<LocalReferenceResult>;
  referenceCaptureSelectionQuote(projectId: string, sourceUri: string, quote: string): Promise<LocalReferenceResult>;
  referenceForMessage(projectId: string, threadId: string, messageId: string): Promise<LocalReferenceResult>;
  referenceDateDetail(projectId: string, uri: string): Promise<DateReferenceDetail>;
  referenceDateCalendar(projectId: string, uri: string): Promise<NativeCalendarResult>;
  referenceIndexOriginal(projectId: string, sessionId: string, requestId: string): Promise<{ indexedMessages: number }>;
  referenceCancelIndex(requestId: string): Promise<boolean>;
  saveMemorySettings(projectId: string, input: DesktopMemorySettingsInput): Promise<DesktopMemorySettingsSnapshot>;
  identityOverview(projectId: string): Promise<DesktopIdentityOverview>;
  saveIdentityDocument(projectId: string, document: DesktopIdentityDocumentKind, content: string, expectedRevision: number, reason?: string): Promise<DesktopIdentityOverview>;
  settingsSnapshot(projectId: string, sessionId?: string): Promise<DesktopSettingsSnapshot>;
  saveSettings(projectId: string, input: DesktopSettingsSaveInput): Promise<DesktopSettingsSaveResult>;
  activitySnapshot(forceRefresh?: boolean): Promise<ActivityRuntimeSnapshot>;
  maskingOverview(projectId: string): Promise<DesktopMaskingOverview>;
  maskingDetail(projectId: string, id: string): Promise<DesktopMaskRecord | undefined>;
  maskingClear(projectId: string): Promise<void>;
  activityPermissions(): Promise<ActivityPermissionStatus>;
  activitySettings(): Promise<DesktopActivitySettingsUpdate>;
  activityApplications(): Promise<DesktopActivityApplication[]>;
  /** projectId 是版本所属的项目，来自 activitySettings 的版本不用传。 */
  activityUpdateSettings(patch: DesktopActivitySettingsPatch, expectedConfigRevision: string, projectId?: string): Promise<DesktopActivitySettingsUpdate>;
  activityRequestPermission(pane: DesktopSystemSettingsPane): Promise<void>;
  activitySearch(query: string, limit?: number): Promise<ActivitySearchResult[]>;
  activitySessionDetail(sessionId: string): Promise<DesktopActivitySessionDetail | undefined>;
  activitySnapshotPreview(snapshotId: string): Promise<string | undefined>;
  activityReport(date?: string): Promise<DesktopActivityReport>;
  threadBriefRequest(request: DesktopThreadBriefRequest): Promise<DesktopThreadBriefSnapshot>;
  dailyMemoryNote(date?: string): Promise<DesktopDailyMemoryNote>;
  activityClear(): Promise<ActivityRuntimeSnapshot>;
  activityReanalyze(sessionId: string): Promise<ActivityRuntimeSnapshot>;
  activityRetryFailed(): Promise<ActivityRuntimeSnapshot>;
  stageSettingsCredential(secret: string, scope: DesktopSettingsCredentialScope): Promise<DesktopStagedSettingsCredential>;
  completeModelLoginForSettings(projectId: string, provider: DesktopModelLoginProvider, authRequestId: string, pastedAuthorization?: string): Promise<DesktopStagedModelLoginResult>;
  releaseSettingsCredentials(handles: string[]): Promise<void>;
  settingsDraftState(state: DesktopSettingsDraftState): Promise<void>;
  settingsCloseResponse(requestId: string, response: DesktopSettingsCloseResponse): Promise<boolean>;
  searchMemory(projectId: string, query: string): Promise<DesktopMemorySearchMatch[]>;
  addMemoryEntry(projectId: string, input: DesktopMemoryEntryInput): Promise<DesktopMemoryStats>;
  updateMemoryEntry(projectId: string, entryId: string, patch: DesktopMemoryEntryPatch): Promise<DesktopMemoryStats>;
  deleteMemoryEntry(projectId: string, entryId: string): Promise<DesktopMemoryStats>;
  archiveMemoryEntry(projectId: string, entryId: string, archived: boolean): Promise<DesktopMemoryArchiveMutationResult>;
  archivedMemoryEntries(projectId: string, offset: number, limit: number, includeChains?: boolean): Promise<DesktopMemoryArchivePage>;
  runMemorySleep(projectId: string): Promise<DesktopMemoryStats>;
  memorySleepStatus(projectId: string): Promise<MemoryMaintenanceStatus>;
  memorySleepRuns(projectId: string): Promise<MemorySleepRun[]>;
  previewMemorySleep(projectId: string): Promise<DesktopMemorySleepPreview>;
  cancelMemorySleep(projectId: string): Promise<{ cancelled: boolean }>;
  clearMemory(projectId: string, origin?: MemoryOriginFilter): Promise<DesktopMemoryStats>;
  memoryEmbeddingStatus(projectId: string): Promise<DesktopMemoryEmbeddingStatus>;
  downloadMemoryEmbeddingModel(projectId: string, model: LocalEmbeddingModelId): Promise<DesktopMemoryEmbeddingStatus>;
  cancelMemoryEmbeddingDownload(projectId: string, model: LocalEmbeddingModelId): Promise<DesktopMemoryEmbeddingCancellationResult>;
  deleteMemoryEmbeddingModel(projectId: string, model: LocalEmbeddingModelId): Promise<DesktopMemoryEmbeddingDeleteResult>;
  rebuildMemoryEmbeddingIndex(projectId: string): Promise<DesktopMemoryEmbeddingStatus>;
  cancelMemoryEmbeddingRebuild(projectId: string): Promise<DesktopMemoryEmbeddingCancellationResult>;
  saveAttachment(projectId: string, name: string, mimeType: string, bytes: Uint8Array): Promise<DesktopAttachment>;
  listWorkspaceDirectory(projectId: string, relativePath: string, sessionId?: string): Promise<DesktopWorkspaceDirectory>;
  workspaceFileIndex(projectId: string, sessionId?: string): Promise<DesktopWorkspaceFileIndex>;
  readWorkspaceFile(projectId: string, relativePath: string, sessionId?: string): Promise<DesktopWorkspaceFilePreview>;
  htmlPreviewUrl(projectId: string, relativePath: string, sessionId?: string): Promise<{ url: string }>;
  getWorkspaceMediaUrl(projectId: string, relativePath: string, sessionId?: string): Promise<{ url: string; mimeType: string }>;
  readInlineImage(projectId: string, relativePath: string, thumbnail?: boolean, sessionId?: string): Promise<string | undefined>;
  openWorkspaceFile(projectId: string, relativePath: string, sessionId?: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  openSystemSettings(pane: DesktopSystemSettingsPane): Promise<void>;
  setSidebarWidth(width: number): Promise<void>;
  setFilePanelWidth(width: number): Promise<void>;
  setThemePreference(theme: DesktopThemePreference): Promise<DesktopThemePreference>;
  setFontPreference(font: DesktopFontPreference): Promise<DesktopFontPreference>;
  previewAppearance(snapshot: DesktopAppearanceSnapshot | null): Promise<void>;
  quickChatToggle(): Promise<void>;
  quickChatHide(): Promise<void>;
  quickChatClose(): Promise<void>;
  quickChatOpenInMain(projectId: string, sessionId?: string): Promise<void>;
  quickChatSettings(): Promise<DesktopQuickChatSettings>;
  setQuickChatSettings(settings: DesktopQuickChatSettings): Promise<DesktopQuickChatSettings>;
  quickChatScreenContext(): Promise<DesktopQuickChatScreenContext>;
  quickChatRecaptureContext(): Promise<DesktopQuickChatScreenContext>;
  quickChatTraverseApp(pid: number): Promise<DesktopQuickChatScreenContext>;
  quickChatGetClickThrough(): Promise<boolean>;
  quickChatSetClickThrough(enabled: boolean): Promise<boolean>;
  /** 指定 expectedTerminalId 时只连接该槽位中仍在运行的对应终端。 */
  createTerminal(projectId: string, cols: number, rows: number, slotId?: string, expectedTerminalId?: string, sessionId?: string): Promise<DesktopTerminalHandle>;
  listTerminals(projectId: string, sessionId?: string): Promise<DesktopTerminalTab[]>;
  writeTerminal(terminalId: string, data: string): void;
  resizeTerminal(terminalId: string, cols: number, rows: number): void;
  disposeTerminal(terminalId: string): Promise<void>;
  activitySummary(projectId: string, sessionId: string, anchor: string): Promise<Record<string, string>>;
  recipeSuggestions(projectId: string, sessionId: string): Promise<DesktopRecipeSuggestion[]>;
  recipeState(projectId: string, sessionId: string, recipeId: DesktopRecipeId, state: DesktopRecipeState): Promise<void>;
  skillCatalog(projectId?: string): Promise<DesktopSkillCatalogSnapshot>;
  skillSettings(projectId: string): Promise<DesktopSkillSettings>;
  skillImportExisting(skillIds: string[]): Promise<DesktopSkillImportResult[]>;
  skillVersion(skillId: string, projectId?: string): Promise<import("../extensions/skillVersions.js").ManagedSkillVersion | undefined>;
  skillVersionUpdate(skillId: string, expectedVersion: string, projectId?: string): Promise<import("../extensions/skillDiscovery.js").SkillInstallResult>;
  skillVersionRollback(skillId: string, expectedVersion: string, projectId?: string): Promise<import("../extensions/skillVersions.js").ManagedSkillVersion>;
  skillFileRead(skillId: string, relativePath: string, projectId?: string): Promise<DesktopSkillFilePreview>;
  skillOpenDirectory(skillId: string, projectId?: string): Promise<void>;
  pluginCatalog(projectId: string): Promise<DesktopPluginCatalogSnapshot>;
  pluginRegistry(projectId: string): Promise<DesktopPluginRegistrySnapshot>;
  pluginRegistryRefresh(projectId: string): Promise<DesktopPluginRegistrySnapshot>;
  pluginInstall(projectId: string, pluginId: string, scope?: "project" | "global"): Promise<DesktopPluginSummary>;
  pluginSetEnabled(projectId: string, pluginId: string, enabled: boolean, scope?: "project" | "global"): Promise<DesktopPluginSummary>;
  pluginSetSettings(projectId: string, pluginId: string, settings: PluginSettings, scope?: "project" | "global"): Promise<DesktopPluginSummary>;
  pluginUninstall(projectId: string, pluginId: string, scope?: "project" | "global"): Promise<void>;
  pluginOpenDirectory(projectId: string, scope?: "project" | "global"): Promise<void>;
  mcpSnapshot(projectId?: string): Promise<DesktopMcpSnapshot>;
  mcpCatalog(): Promise<DesktopMcpCatalogState>;
  mcpRefreshCatalog(): Promise<DesktopMcpCatalogState>;
  mcpUpsertServer(
    projectId: string | undefined,
    originalName: string | undefined,
    draft: DesktopMcpServerDraft,
    expectedConfigRevision: string
  ): Promise<DesktopMcpSnapshot>;
  mcpSetEnabled(projectId: string | undefined, name: string, enabled: boolean, expectedConfigRevision: string): Promise<DesktopMcpSnapshot>;
  mcpDeleteServer(projectId: string | undefined, name: string, expectedConfigRevision: string): Promise<DesktopMcpSnapshot>;
  mcpTestServer(projectId: string | undefined, draft: DesktopMcpServerDraft, originalName?: string): Promise<DesktopMcpTestResult>;
  mcpReconnect(projectId: string, name: string): Promise<DesktopMcpServerSummary>;
  mcpDetails(projectId: string, name: string): Promise<DesktopMcpServerDetails>;
  mcpLoginStart(projectId: string | undefined, name: string): Promise<import("../extensions/mcpOAuth.js").McpOAuthLogin>;
  mcpLoginFinish(projectId: string | undefined, name: string, id: string): Promise<DesktopMcpSnapshot>;
  mcpLoginCancel(id: string): Promise<void>;
  mcpLogout(projectId: string | undefined, name: string): Promise<DesktopMcpSnapshot>;
}

/** 桌面推送的唯一定义：事件名与 desktopIpc 相同，值是推送的内容。 */
export interface DesktopEvents {
  remoteAccessChanged: undefined;
  applicationImportsChanged: DesktopApplicationImportsChanged;
  browserOpenRequest: string;
  browserState: DesktopBrowserSnapshot;
  threadBriefChanged: undefined;
  appearanceChanged: DesktopAppearanceSnapshot;
  quickChatContext: DesktopQuickChatScreenContext;
  quickChatClickThroughChanged: boolean;
  terminalEvent: DesktopTerminalEvent;
  sessionHandoff: DesktopSessionHandoff;
  activityEvent: ActivityRuntimeSnapshot;
}

type DesktopChannelMethod<Channel extends string> = {
  [Method in keyof DesktopApi & keyof typeof desktopIpc]: typeof desktopIpc[Method] extends Channel ? Method : never
}[keyof DesktopApi & keyof typeof desktopIpc];

/** 所有请求的通道名，不含推送。 */
export type DesktopRequestChannel = typeof desktopIpc[keyof DesktopApi & keyof typeof desktopIpc];

/** 参数来自界面进程，个数按定义核对，内容一律当作 unknown 校验。 */
export type DesktopArguments<Args extends readonly unknown[]> = { [Index in keyof Args]: unknown };

/** 一个通道的处理函数。返回内容或参数个数和 DesktopApi 不一致时编译不过。 */
export type DesktopListener<Channel extends DesktopRequestChannel, Event> =
  (event: Event, ...args: DesktopArguments<Parameters<DesktopApi[DesktopChannelMethod<Channel>]>>) => DesktopResult<Channel> | Promise<DesktopResult<Channel>>;

type DesktopResult<Channel extends DesktopRequestChannel> = Awaited<ReturnType<DesktopApi[DesktopChannelMethod<Channel>]>>;
