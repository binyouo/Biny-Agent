import { WindowCapture } from "./components/capture/WindowCapture.js";
import { ChatResponseContext } from "./chatResponseSettings.js";
import { ComposerDraftState } from "./components/composer/composerDraft.js";
import type { ChatResponseSettings } from "../../../config/schema.js";
import { useThreadBrief } from "./threadBrief/context.js";
import { hasSubmittedUserMessage } from "./chatModel.js";
import { skillActivities } from "./skillActivity.js";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AgentCapabilitySelection, SessionToolSelection } from "../../../agent/capabilitySelection.js";
import type { ContextBudgetStatus } from "../../../agent/context/types.js";
import type { PermissionResult } from "../../../permission/PermissionManager.js";
import { defaultChatPersonalizationOverride, formatPersonalizationState, memoryPolicyPatch, mergeChatPersonalizationOverride,
  resolveChatPersonalization } from "../../../personalization/index.js";
import { activeRun, pendingPermission } from "../../../runtime/agentEvents.js";
import type {
  DesktopActiveView,
  DesktopAttachment,
  DesktopChatPersonalizationOverride,
  DesktopGitBranch,
  DesktopMenuAction,
  DesktopProject,
  DesktopQuickChatSettings,
  DesktopRuntimeMutation,
  DesktopSessionDocument,
  DesktopSessionMenuAction,
  DesktopSessionWriterConflict,
  DesktopSessionSummary,
  DesktopSessionMetadataReceipt,
  DesktopSessionTreePage,
  DesktopRunReceipt,
  DesktopSettingsCloseRequest,
  DesktopSettingsCloseResponse,
  DesktopSettingsSnapshot,
  DesktopSkillCatalogEntry,
  DesktopToolCatalogEntry,
  DesktopSlashResult,
  DesktopWorkspaceDirectory,
  DesktopWorkspaceSnapshot
} from "../../protocol.js";
import { DEFAULT_FILE_PANEL_WIDTH } from "../../filePanelSizing.js";
import { DEFAULT_SIDEBAR_WIDTH } from "../../sidebarSizing.js";
import { AppearanceProvider } from "./AppearanceProvider.js";
import { useDesktopAppearance } from "./useDesktopAppearance.js";
import { createInspectorSessionProjector } from "./app/inspectorSessionProjection.js";
import type { TimelineTurn } from "./sessionTimeline.js";
import { splitAttachmentReferences } from "../../attachmentReferences.js";
import { desktopApiVersionMismatchMessage, errorMessage, readDesktopSession } from "./app/desktopApi.js";
import {
  applyProjectOrder,
  eventsBeforeUserMessage,
  eventsThroughUserMessage,
  mergeProject,
  mergeProjectSessionPage,
  replaceProjectSessions,
  replaceProjectSessionRoots,
  syntheticSession
} from "./app/desktopState.js";
import { createSessionTreePageLifetime, type LoadedSessionTreePage } from "./app/sessionTreePageLifetime.js";
import { applyRuntimeControlReceipt, readRuntimeControlReceipt, taskCancellationNeedsGraphRefresh } from "./app/runtimeControlProjection.js";
import { useSessionRootPages } from "./app/useSessionRootPages.js";
import { useDesktopEventBridge } from "./app/useDesktopEventBridge.js";
import { useCompactionCommand } from "./app/useCompactionCommand.js";
import type { RecipeNotice, SkillExtractionCardState } from "./app/useDesktopEventBridge.js";
import { useSessionTimeline } from "./app/useSessionTimeline.js";
import { useDesktopSettingsActions } from "./app/useDesktopSettingsActions.js";
import { useSidebarLayout } from "./app/useSidebarLayout.js";
import { Composer, type ComposerHandle, type ComposerMemoryState } from "./components/Composer.js";
import { WorkspaceContextBar } from "./components/project/WorkspaceContextBar.js";
const NewProjectDialog = lazy(() => import("./components/project/NewProjectDialog.js").then(module => ({ default: module.NewProjectDialog })));
const RemoteProjectDialog = lazy(() => import("./components/project/RemoteProjectDialog.js").then(module => ({ default: module.RemoteProjectDialog })));
import { resolveSessionContextUsage, type ContextUsage } from "./usagePresentation.js";
import { DesktopShell } from "./components/DesktopShell.js";
import { notePersonalTyping } from "./components/personal/personalTyping.js";
import { Sidebar } from "./components/Sidebar.js";
import { Workspace, type PendingPrompt } from "./components/Workspace.js";
import { pendingApprovalItems } from "./components/workspace/PendingApprovalsBanner.js";
import { DesktopToast } from "./components/overlays/DesktopToast.js";
import { SlashResultOverlay } from "./components/overlays/SlashResultOverlay.js";
import type { SettingsTab } from "./components/settings/SettingsOverlay.js";
const RenameOverlay = lazy(() => import("./components/overlays/RenameOverlay.js").then(module => ({ default: module.RenameOverlay })));
const SearchOverlay = lazy(() => import("./components/overlays/SearchOverlay.js").then(module => ({ default: module.SearchOverlay })));
const MessageReferencesDialog = lazy(() => import("./components/overlays/MessageReferencesDialog.js").then(module => ({ default: module.MessageReferencesDialog })));
const DateReferenceDetailDialog = lazy(() => import("./components/overlays/DateReferenceDetailDialog.js").then(module => ({ default: module.DateReferenceDetailDialog })));
const SettingsOverlay = lazy(() => import("./components/settings/SettingsOverlay.js").then(module => ({ default: module.SettingsOverlay })));
import { warmSettingsSnapshot } from "./components/settings/SettingsDraftProvider.js";
import { settingsPageNeedsSnapshot } from "./components/settings/settingsData.js";
import { useWorkspaceInspector } from "./components/workspace/useWorkspaceInspector.js";
import { RenderingPreviewContext } from "./components/RenderingPreviewContext.js";
import { sessionGoalSlashFeedback } from "./components/workspace/sessionGoalControl.js";
import { parseBinyDeepLink, setDeepLinkHandler } from "./deepLinks.js";
const QuickChatApp = lazy(() => import("./quickchat/QuickChatApp.js").then(module => ({ default: module.QuickChatApp })));
import { desktopWorktreeView } from "./worktreePresentation.js";
import { PersonalRoutinesPage, PersonalRunningButton, PersonalTodayPage, PersonalViewSwitch, type PersonalView } from "./components/personal/PersonalPages.js";
import { ProjectTaskCardsContext, type ProjectTaskCardsValue } from "./components/personal/projectTaskCardsContext.js";
import { usePersonalOverview } from "./components/personal/usePersonalOverview.js";
import { ReactionsContext, useMessageReactions } from "./components/chat/messageReactionsContext.js";
import { personalDayContent } from "./components/personal/personalText.js";

interface RenameTarget {
  kind: "project" | "session";
  projectId: string;
  sessionId?: string;
  title: string;
  metadataRevision?: string;
}

function readLastFastMode(): boolean {
  try { return window.localStorage.getItem("biny.lastFastMode") === "true"; }
  catch { return false; }
}

interface DesktopNavigationTarget {
  projectId: string;
  sessionId?: string;
}

const EMPTY_MODELS: DesktopWorkspaceSnapshot["models"] = [];
const EMPTY_QUEUED_MESSAGES: NonNullable<NonNullable<DesktopWorkspaceSnapshot["runtime"]>["queuedMessages"]> = [];
const DEFAULT_CAPABILITY_DEFAULTS: DesktopWorkspaceSnapshot["capabilityDefaults"] = { tools: "auto", skills: "auto" };

export function App({ settingsEnabled = true }: { settingsEnabled?: boolean }): React.JSX.Element {
  if (window.location.hash === "#/quick-chat") return <Suspense fallback={null}><QuickChatApp /></Suspense>;
  return <DesktopApp settingsEnabled={settingsEnabled} />;
}

function DesktopApp({ settingsEnabled }: { settingsEnabled: boolean }): React.JSX.Element {
  const [version, setVersion] = useState("0.1.0");
  const [personalWorkspacePath, setPersonalWorkspacePath] = useState<string>();
  /** 当前主对话：它可以在任意项目里，侧栏顶部入口和个人助手视图据此判断。 */
  const [personalMain, setPersonalMain] = useState<{ projectId: string; sessionId: string }>();
  const [projects, setProjects] = useState<DesktopProject[]>([]);
  const [sidebarSessions, setSidebarSessions] = useState<DesktopSessionSummary[]>([]);
  const [workspace, setWorkspace] = useState<DesktopWorkspaceSnapshot>();
  const [sessionTreePages] = useState(createSessionTreePageLifetime);
  const { states: sessionRootPages, adopt: adoptSessionRootPage, reset: resetSessionRootPages, invalidate: invalidateSessionRootPage, load: loadProjectSessions, loadedIds: loadedRootIds } = useSessionRootPages(sessionTreePages, sidebarSessions, setSidebarSessions);
  useEffect(() => () => sessionTreePages.replaceAll(), [sessionTreePages]);
  const [composerCatalog, setComposerCatalog] = useState<{
    projectId: string; skills: DesktopSkillCatalogEntry[]; tools: DesktopToolCatalogEntry[];
  }>();
  // 已加载目录也属于原工作区；切换后的首帧不能把旧选项交给新 Composer。
  const { skills: composerSkills, tools: composerTools } = useMemo(() => (
    composerCatalog?.projectId === workspace?.project.id && composerCatalog
      ? composerCatalog : { skills: [], tools: [] }
  ), [composerCatalog, workspace?.project.id]);
  const skillDescriptions = useMemo(() => new Map(composerSkills.map((skill) => [skill.name, skill.description])), [composerSkills]);
  const skillLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const skill of composerSkills) {
      labels.set(skill.id, skill.name);
      labels.set(skill.ref, skill.name);
      labels.set(skill.name, skill.name);
    }
    return labels;
  }, [composerSkills]);
  const [composerCatalogNonce, setComposerCatalogNonce] = useState({ skills: 0, tools: 0 });
  const [document, setDocument] = useState<DesktopSessionDocument>();
  const documentRef = useRef<DesktopSessionDocument | undefined>(undefined);
  const [writerConflict, setWriterConflict] = useState<DesktopSessionWriterConflict>();
  const [selectedSessionId, setSelectedSessionId] = useState<string>();
  const [lastFastMode, setLastFastMode] = useState(readLastFastMode);
  const [fastModeOverride, setFastModeOverride] = useState<{ sessionId?: string; value: boolean }>();
  /** 尚未写回目录的工具选择，按输入框归属（项目:会话或项目:draft）区分。 */
  const [toolSelectionOverride, setToolSelectionOverride] = useState<{ key: string; value: SessionToolSelection }>();
  const toolSelectionWrites = useRef<Promise<void>>(Promise.resolve());
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(true);
  const [filePanelWidth, setFilePanelWidth] = useState(DEFAULT_FILE_PANEL_WIDTH);
  const [filePanelResizing, setFilePanelResizing] = useState(false);
  const [chatResponse, setChatResponse] = useState<ChatResponseSettings>();
  const [appearanceError, setAppearanceError] = useState<string>();
  const appearance = useDesktopAppearance(setAppearanceError);
  const { themePreference, fontPreference } = appearance.snapshot;
  const { changeThemePreference, changeFontPreference, bootstrap: bootstrapAppearance, adopt: adoptAppearance } = appearance;
  const [focusToken, setFocusToken] = useState(0);
  const [composerDrafts] = useState(() => new Map<string, ComposerDraftState>());
  const [composerDraft, setComposerDraft] = useState<string>();
  const composerRef = useRef<ComposerHandle>(null);
  const draftWidgetPrompt = useCallback((text: string) => composerRef.current?.appendText(text), []);
  const [pendingPrompt, setPendingPrompt] = useState<PendingPrompt>();
  const [draftProjectId, setDraftProjectId] = useState<string>();
  const draftTargetVersion = useRef(0);
  const [heroStart, setHeroStart] = useState(false);
  const [projectBranches, setProjectBranches] = useState<DesktopGitBranch[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [remoteProjectOpen, setRemoteProjectOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [quickChatSettings, setQuickChatSettings] = useState<DesktopQuickChatSettings>();
  const [settingsTargetTab, setSettingsTargetTab] = useState<SettingsTab>();
  const [temporalSourceTarget, setTemporalSourceTarget] = useState<{ sessionId: string; messageId: string }>();
  const [messageReferencesTarget, setMessageReferencesTarget] = useState<{ projectId: string; uri: string }>();
  const messageReferencesRequestRef = useRef(0);
  const referenceOpenRequestRef = useRef(0);
  useEffect(() => () => { referenceOpenRequestRef.current += 1; }, []);
  const [dateReferenceUri, setDateReferenceUri] = useState<string>();
  const [settingsCloseRequest, setSettingsCloseRequest] = useState<DesktopSettingsCloseRequest>();
  const browserSelectionPending = useRef<string | undefined>(undefined);
  const [pendingBrowserProject, setPendingBrowserProject] = useState<string>();
  const [pendingPreviewBrowser, setPendingPreviewBrowser] = useState<{ projectId: string; sessionId?: string; request: number }>();
  const [runtimePanelOpen, setRuntimePanelOpen] = useState(false);
  const [contextBudget, setContextBudget] = useState<ContextBudgetStatus>();
  const [pendingSessionMemory, setPendingSessionMemory] = useState<DesktopChatPersonalizationOverride>();
  const [memoryToggleBusy, setMemoryToggleBusy] = useState(false);
  const [renameTarget, setRenameTarget] = useState<RenameTarget>();
  const [slashResult, setSlashResult] = useState<DesktopSlashResult>();
  const [toast, setToast] = useState<string>();
  const [warning, setWarning] = useState<string>();
  const [recipeNotices, setRecipeNotices] = useState<RecipeNotice[]>([]);
  const dismissedRecipeIdsRef = useRef(new Set<string>());
  const [skillExtraction, setSkillExtraction] = useState<SkillExtractionCardState>();
  const selectedRef = useRef<string | undefined>(undefined);
  const projectRef = useRef<string | undefined>(undefined);
  const permissionModeRequestRef = useRef(0);
  const memoryToggleRequestRef = useRef(0);
  const loadRequestRef = useRef(0);
  const [pendingNavigation, setPendingNavigationState] = useState<DesktopNavigationTarget>();
  const pendingNavigationRef = useRef<DesktopNavigationTarget | undefined>(undefined);
  const setPendingNavigation = useCallback((target: DesktopNavigationTarget | undefined): void => {
    pendingNavigationRef.current = target;
    setPendingNavigationState(target);
  }, []);
  const projectRemovalRef = useRef(new Map<string, object>());
  const branchRequestRef = useRef(0);
  const branchProjectRef = useRef<string | undefined>(undefined);
  const menuActionRef = useRef<(action: DesktopMenuAction) => void>(() => undefined);

  const {
    layout: sidebarLayout,
    drawerHandlers: sidebarPeekDrawerHandlers,
    drawerRef: sidebarPeekDrawerRef,
    resizeHandlers: sidebarResizeHandlers,
    triggerHandlers: sidebarPeekTriggerHandlers,
    setExpandedWidth: setSidebarExpandedWidth,
    toggle: toggleSidebar
  } = useSidebarLayout();

  const openSettings = useCallback((targetTab?: SettingsTab): void => {
    if (!settingsEnabled) return;
    if (targetTab && settingsPageNeedsSnapshot(targetTab)) warmSettingsSnapshot(projectRef.current, selectedRef.current);
    setSettingsTargetTab(targetTab);
    setSettingsOpen(true);
  }, [settingsEnabled]);

  const closeSettings = useCallback((): void => {
    setSettingsOpen(false);
    setSettingsTargetTab(undefined);
  }, []);

  const resolveSettingsCloseRequest = useCallback(async (
    requestId: string,
    response: DesktopSettingsCloseResponse
  ): Promise<void> => {
    try {
      await window.biny.respondSettingsCloseRequest(requestId, response);
    } finally {
      setSettingsCloseRequest((current) => current?.requestId === requestId ? undefined : current);
    }
  }, []);

  const openSearch = useCallback((): void => {
    setSearchOpen(true);
  }, []);

  const closeSearch = useCallback((): void => {
    setSearchOpen(false);
  }, []);

  useEffect(() => {
    documentRef.current = document;
  }, [document]);

  useEffect(() => {
    selectedRef.current = selectedSessionId;
    projectRef.current = workspace?.project.id;
  }, [selectedSessionId, workspace?.project.id]);

  useEffect(() => {
    if (selectedSessionId !== undefined) setHeroStart(false);
  }, [selectedSessionId]);

  useEffect(() => {
    dismissedRecipeIdsRef.current.clear();
    setRecipeNotices([]);
    setSkillExtraction(undefined);
  }, [selectedSessionId, workspace?.project.id]);

  useEffect(() => {
    const projectId = workspace?.project.id;
    const sessionId = selectedSessionId;
    if (!projectId || !sessionId) return;
    let cancelled = false;
    void window.biny.recipeSuggestions(projectId, sessionId).then((recipes) => {
      if (cancelled) return;
      setRecipeNotices((current) => {
        if (cancelled) return current;
        const seen = new Set(current.map((notice) => notice.id));
        return [...current, ...recipes.filter((recipe) => !seen.has(recipe.id) && !dismissedRecipeIdsRef.current.has(recipe.id)).map((recipe) => ({ ...recipe, sessionId }))];
      });
    }).catch((error: unknown) => {
      if (!cancelled) setWarning(errorMessage(error));
    });
    return () => { cancelled = true; };
  }, [selectedSessionId, workspace?.project.id]);

  const selectedSession = workspace?.sessions.find((session) => session.id === selectedSessionId)
    ?? (document?.session.id === selectedSessionId ? document?.session : undefined);
  const composerFastMode = fastModeOverride !== undefined && fastModeOverride.sessionId === selectedSessionId
    ? fastModeOverride.value
    : selectedSession?.fastMode ?? lastFastMode;
  const composerProject = selectedSessionId === undefined && draftProjectId
    ? projects.find((project) => project.id === draftProjectId) ?? workspace?.project
    : workspace?.project;
  const composerKey = `${composerProject?.id ?? "none"}:${selectedSessionId ?? "draft"}`;
  const activeDraft = ComposerDraftState.forKey(composerDrafts, composerKey);
  const composerToolSelection = toolSelectionOverride?.key === composerKey ? toolSelectionOverride.value : selectedSession?.toolSelection;
  const latestSessionsRef = useRef(workspace?.sessions);
  useLayoutEffect(() => { latestSessionsRef.current = workspace?.sessions; });
  const draftMemoryOverride = useSyncExternalStore(activeDraft.subscribe, activeDraft.getMemoryOverride, activeDraft.getMemoryOverride);
  useLayoutEffect(() => {
    branchProjectRef.current = composerProject?.id;
    return () => { branchProjectRef.current = undefined; };
  }, [composerProject?.id]);
  const composerResourceRevision = workspace?.sessionRuntimes?.[selectedSessionId ?? ""]?.resourceReadiness?.revision
    ?? workspace?.runtime?.resourceReadiness?.revision;

  useEffect(() => {
    let active = true;
    const projectId = workspace?.project.id;
    if (!projectId) {
      setComposerCatalog(undefined);
      return;
    }
    void Promise.all([window.biny.skillCatalog(projectId), window.biny.skillSettings(projectId)])
      .then(([catalog, settings]) => {
        if (!active) return;
        const enabledById = new Map(settings.activations.map(activation => [activation.id, activation.enabled]));
        setComposerCatalog(current => ({ projectId,
          skills: catalog.skills.filter(skill => enabledById.get(skill.id) !== false),
          tools: current?.projectId === projectId ? current.tools : [] }));
      }).catch(error => { if (active) setWarning(`无法加载技能补全：${errorMessage(error)}`); });
    return () => { active = false; };
  }, [composerCatalogNonce.skills, workspace?.project.id, composerResourceRevision]);

  useEffect(() => {
    let active = true;
    const projectId = workspace?.project.id;
    if (!projectId) return;
    void window.biny.toolCatalog(projectId).then(tools => {
      if (!active) return;
      setComposerCatalog(current => ({ projectId, tools,
        skills: current?.projectId === projectId ? current.skills : [] }));
    }).catch(error => { if (active) setWarning(`无法加载工具目录：${errorMessage(error)}`); });
    return () => { active = false; };
  }, [composerCatalogNonce.tools, workspace?.project.id, composerResourceRevision]);

  const refreshComposerCatalog = useCallback((scope: "skills" | "tools" | "all" = "all", projectId?: string): void => {
    if (projectId !== undefined && projectId !== projectRef.current) return;
    setComposerCatalogNonce(current => ({
      skills: current.skills + (scope !== "tools" ? 1 : 0),
      tools: current.tools + (scope !== "skills" ? 1 : 0)
    }));
  }, []);

  const mergeWorkspaceProject = useCallback((snapshot: DesktopWorkspaceSnapshot): void => {
    sessionTreePages.replaceProject(snapshot.project.id, snapshot.sessions);
    adoptSessionRootPage(snapshot);
    setProjects((current) => mergeProject(current, snapshot.project));
    setSidebarSessions((current) => snapshot.sessionPage
      ? replaceProjectSessionRoots(current, snapshot.project.id, snapshot.sessionPage.sessions, snapshot.sessions, loadedRootIds(snapshot.project.id))
      : replaceProjectSessions(current, snapshot.project.id, snapshot.sessions));
    setWorkspace(snapshot);
  }, [adoptSessionRootPage, loadedRootIds, sessionTreePages]);

  const mergeProjectSnapshot = useCallback((snapshot: DesktopWorkspaceSnapshot): void => {
    sessionTreePages.replaceProject(snapshot.project.id, snapshot.sessions);
    adoptSessionRootPage(snapshot);
    setProjects((current) => mergeProject(current, snapshot.project));
    setSidebarSessions((current) => snapshot.sessionPage
      ? replaceProjectSessionRoots(current, snapshot.project.id, snapshot.sessionPage.sessions, snapshot.sessions, loadedRootIds(snapshot.project.id))
      : replaceProjectSessions(current, snapshot.project.id, snapshot.sessions));
    if (projectRef.current === snapshot.project.id) setWorkspace(snapshot);
  }, [adoptSessionRootPage, loadedRootIds, sessionTreePages]);

  const mergeSessionCatalog = useCallback((page: DesktopSessionTreePage): void => {
    if (page.revisionChanged) throw new Error("会话列表已更新，请重新加载重试。");
    const sessions = [...new Map([...page.sessions, ...(page.pinnedSessions ?? []), ...(page.supplementalSessions ?? [])]
      .map(session => [session.id, session])).values()];
    sessionTreePages.replaceProject(page.projectId, sessions);
    adoptSessionRootPage({ project: { id: page.projectId }, sessions, sessionPage: page });
    setSidebarSessions(current => replaceProjectSessionRoots(current, page.projectId, page.sessions, sessions, loadedRootIds(page.projectId)));
    setWorkspace(current => current?.project.id === page.projectId ? { ...current, sessions, sessionPage: page } : current);
  }, [adoptSessionRootPage, loadedRootIds, sessionTreePages]);

  const readSessionCatalog = useCallback(async (projectId: string, sessionIds: string[]): Promise<(allowPublish?: boolean) => void> => {
    const ownsProject = sessionTreePages.captureCatalogProject(projectId);
    const isCurrent = sessionTreePages.captureCatalogPublication(projectId);
    const read = (ids: string[]): Promise<DesktopSessionTreePage> => window.biny.listSessionTreePage(projectId, {
      limit: 32, includeArchived: true, includePinnedSessions: true,
      sessionIds: ids
    });
    const page = await read([...new Set([...sessionTreePages.loadedSessionIds(projectId), ...sessionIds])]);
    return (allowPublish = true) => {
      if (!ownsProject()) return;
      if (!allowPublish || !isCurrent()) {
        for (const sessionId of sessionIds.length ? sessionIds : [undefined]) {
          sessionTreePages.refreshCatalog(projectId, read, mergeSessionCatalog, error => setWarning(errorMessage(error)), sessionId);
        }
        return;
      }
      mergeSessionCatalog(page);
    };
  }, [mergeSessionCatalog, sessionTreePages]);

  const threadBriefState = useThreadBrief();
  const briefProjectIds = threadBriefState?.snapshot?.projects.map((project) => project.projectId).sort().join("\0") ?? "";
  useEffect(() => {
    let cancelled = false;
    for (const projectId of briefProjectIds.split("\0").filter(Boolean)) {
      void readSessionCatalog(projectId, []).then((publish) => {
        if (!cancelled) publish();
      }).catch(() => undefined);
    }
    return () => { cancelled = true; };
  }, [briefProjectIds, readSessionCatalog]);

  const loadProjectBranches = useCallback(async (projectId: string): Promise<void> => {
    if (branchProjectRef.current !== projectId) return;
    const request = branchRequestRef.current + 1;
    branchRequestRef.current = request;
    setBranchesLoading(true);
    try {
      const branches = await window.biny.listProjectBranches(projectId);
      if (branchProjectRef.current === projectId && branchRequestRef.current === request) setProjectBranches(branches);
    } catch (error) {
      if (branchProjectRef.current === projectId && branchRequestRef.current === request) {
        setProjectBranches([]);
        setWarning(errorMessage(error));
      }
    } finally {
      if (branchProjectRef.current === projectId && branchRequestRef.current === request) setBranchesLoading(false);
    }
  }, []);

  useEffect(() => {
    const projectId = composerProject?.id;
    branchRequestRef.current += 1;
    if (!projectId) {
      setProjectBranches([]);
      setBranchesLoading(false);
      return;
    }
    setProjectBranches([]);
    void loadProjectBranches(projectId);
  }, [composerProject?.id, loadProjectBranches]);

  const [planProjection, setPlanProjection] = useState<import("../../protocol.js").DesktopPlanProjection>();
  const projectionRequest = useRef(0);
  const refreshPlans = useCallback(async (): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (!projectId || !sessionId) return;
    const request = ++projectionRequest.current;
    const projection = await window.biny.planProjection(projectId, sessionId);
    if (request !== projectionRequest.current || selectedRef.current !== sessionId || projectRef.current !== projectId) return;
    setPlanProjection(projection);
  }, []);

  const runtimeProjectionRequest = useRef(0);
  const refreshRuntimeProjection = useCallback(async (): Promise<void> => {
    const projectId = projectRef.current;
    if (!projectId) return;
    const navigationRequest = loadRequestRef.current;
    const request = ++runtimeProjectionRequest.current;
    const runtimeProjection = await window.biny.runtimeProjection(projectId);
    setWorkspace((current) => current?.project.id === projectId
      && projectRef.current === projectId && loadRequestRef.current === navigationRequest
      && runtimeProjectionRequest.current === request ? { ...current, runtimeProjection } : current);
  }, []);
  const mutateRuntime = useCallback(async (operation: DesktopRuntimeMutation, payload: Record<string, unknown>): Promise<void> => {
    const projectId = projectRef.current;
    if (!projectId) throw new Error("当前没有打开的项目。");
    const navigationRequest = loadRequestRef.current;
    const projectionRequestAtStart = runtimeProjectionRequest.current;
    const goalRequestIsCurrent = (): boolean => projectRef.current === projectId && selectedRef.current === payload.sessionId && loadRequestRef.current === navigationRequest;
    let result: unknown;
    try {
      result = await window.biny.runtimeMutation(projectId, operation, payload);
    } catch (error) {
      if (operation.startsWith("session.goal.") && goalRequestIsCurrent()) {
        try { await refreshPlans(); }
        catch (refreshError) { if (goalRequestIsCurrent()) setWarning(errorMessage(refreshError)); }
      }
      throw error;
    }
    if (operation === "task.cancel" || operation === "graph.pause" || operation === "graph.resume") {
      if (projectRef.current !== projectId || loadRequestRef.current !== navigationRequest) return;
      const receipt = readRuntimeControlReceipt(operation, payload, result);
      const refreshRequested = runtimeProjectionRequest.current !== projectionRequestAtStart;
      runtimeProjectionRequest.current += 1;
      setWorkspace((current) => {
        if (current?.project.id !== projectId || projectRef.current !== projectId || loadRequestRef.current !== navigationRequest) return current;
        const runtimeProjection = applyRuntimeControlReceipt(current.runtimeProjection, receipt);
        return runtimeProjection === current.runtimeProjection ? current : { ...current, runtimeProjection };
      });
      if (refreshRequested || operation === "task.cancel" && taskCancellationNeedsGraphRefresh(workspace?.runtimeProjection, payload.taskRunId)) await refreshRuntimeProjection();
      return;
    }
    if (operation.startsWith("session.goal.")) {
      if (goalRequestIsCurrent()) await refreshPlans();
    } else if (operation.startsWith("plan.")) await refreshPlans();
    else await refreshRuntimeProjection();
  }, [refreshRuntimeProjection, refreshPlans, workspace?.runtimeProjection]);

  const reportRuntimeError = useCallback((error: unknown): void => {
    setWarning(errorMessage(error));
  }, []);

  const loadEarlierHistory = useCallback(async (targetId?: string): Promise<boolean> => {
    const source = documentRef.current;
    if (!source?.earlierCursor) return false;
    const { projectId, id } = source.session;
    const navigation = loadRequestRef.current;
    const pages: DesktopSessionDocument["events"][] = [];
    let cursor: string | undefined = source.earlierCursor;
    try {
      while (cursor) {
        const page = await window.biny.readEarlierHistory(projectId, id, cursor);
        if (navigation !== loadRequestRef.current || source.earlierCursor !== documentRef.current?.earlierCursor) return false;
        pages.push(page.events);
        cursor = page.earlierCursor;
        if (!targetId || page.events.some(event => event.type === "user_message" && event.messageId === targetId)) break;
        if (!cursor) throw new Error("未在当前会话找到原消息。");
      }
      const prefix = pages.reverse().flat();
      setDocument(current => current?.session.projectId === projectId && current.session.id === id && current.earlierCursor === source.earlierCursor
        ? { ...current, events: [...prefix, ...current.events], earlierCursor: cursor }
        : current);
      return true;
    } catch (error) {
      if (navigation === loadRequestRef.current) reportRuntimeError(error);
      return false;
    }
  }, [reportRuntimeError]);

  const loadSessionChildren = useCallback(async (
    projectId: string,
    parentSessionId: string,
    cursor?: string
  ): Promise<LoadedSessionTreePage> => {
    const isCurrent = sessionTreePages.capture(projectId, parentSessionId);
    const options = { parentSessionId, limit: 32, includeArchived: true };
    let page = await window.biny.listSessionTreePage(projectId, { ...options, cursor });
    if (!isCurrent()) throw new Error("会话列表已更新，请重新展开或加载更多重试。");
    const reset = page.revisionChanged === true;
    if (reset) {
      page = await window.biny.listSessionTreePage(projectId, { ...options, includePinnedSessions: true });
      if (!isCurrent() || page.revisionChanged) throw new Error("会话列表已更新，请重新展开或加载更多重试。");
    }
    const resetSessionIds = reset ? sessionTreePages.restart(projectId, parentSessionId, page.sessions, page.pinnedSessions) : undefined;
    const removed = new Set(resetSessionIds);
    const restoredPins = reset ? (page.pinnedSessions ?? []).filter((session) => removed.has(session.id)) : [];
    sessionTreePages.observe(projectId, reset ? restoredPins : page.sessions);
    setSidebarSessions((current) => mergeProjectSessionPage(
      reset ? current.filter((session) => session.projectId !== projectId || !removed.has(session.id)) : current,
      projectId,
      [...page.sessions, ...restoredPins]
    ));
    return reset ? { ...page, resetSessionIds } : page;
  }, [sessionTreePages]);

  const reportEventError = useCallback((error: unknown): void => {
    setWarning(errorMessage(error));
  }, []);

  const {
    addMemoryEntry,
    archiveMemoryEntry,
    loadArchivedMemory,
    runMemorySleep,
    memorySleepStatus,
    memorySleepRuns,
    previewMemorySleep,
    cancelMemorySleep,
    cancelMemoryEmbeddingDownload,
    cancelMemoryEmbeddingRebuild,
    cancelModelLogin,
    clearMemory,
    deleteMemoryEntry,
    deleteMemoryEmbeddingModel,
    downloadMemoryEmbeddingModel,
    fetchModelCatalog,
    loadCookieJarStatus,
    loadMemoryStats,
    loadMemoryEntries,
    loadMemoryEmbeddingStatus,
    openBrowser,
    readModelApiKey,
    rebuildMemoryEmbeddingIndex,
    searchMemory,
    startModelLogin,
    switchModel,
    testModelConfiguration,
    updateMemoryEntry
  } = useDesktopSettingsActions({
    projectIdRef: projectRef,
    setWorkspace
  });

  const openSession = useCallback(async (
    projectId: string,
    sessionId: string,
    showLoader = true,
    activeRequest?: number,
    nextWorkspace?: DesktopWorkspaceSnapshot | Promise<DesktopWorkspaceSnapshot>,
    activeView: DesktopActiveView = "chat",
    beforeAdopt?: () => boolean
  ): Promise<boolean> => {
    const projectLifetime = projectRemovalRef.current.get(projectId);
    const request = activeRequest ?? loadRequestRef.current + 1;
    if (activeRequest === undefined) {
      loadRequestRef.current = request;
      setPendingNavigation(undefined);
    }
    if (loadRequestRef.current !== request || projectRemovalRef.current.get(projectId) !== projectLifetime) return false;
    memoryToggleRequestRef.current += 1;
    setMemoryToggleBusy(false);
    if (showLoader) setLoading(true);
    try {
      const { document: nextDocument, workspace: resolvedWorkspace } = await readDesktopSession(window.biny, projectId, sessionId, nextWorkspace);
      if (loadRequestRef.current !== request || projectRemovalRef.current.get(projectId) !== projectLifetime) return false;
      if (beforeAdopt?.() === false) return false;
      if (resolvedWorkspace) {
        if (projectRef.current !== resolvedWorkspace.project.id) {
          permissionModeRequestRef.current += 1;
        }
        projectRef.current = resolvedWorkspace.project.id;
        mergeWorkspaceProject(resolvedWorkspace);
      }
      setRuntimePanelOpen(activeView === "runtime");
      selectedRef.current = sessionId;
      setSelectedSessionId(sessionId);
      setDraftProjectId(undefined);
      setPendingSessionMemory(undefined);
      setContextBudget(undefined);
      setDocument(nextDocument);
      setWriterConflict(nextDocument.writerConflict);
      sessionTreePages.observe(projectId, [nextDocument.session]);
      setSidebarSessions((current) => mergeProjectSessionPage(current, projectId, [nextDocument.session]));
      setWorkspace((current) => current?.project.id === projectId
        ? {
            ...current,
            runtime: nextDocument.runtimeSnapshot ?? current.runtime,
            sessionRuntimes: nextDocument.runtimeSnapshot
              ? { ...current.sessionRuntimes, [sessionId]: nextDocument.runtimeSnapshot }
              : current.sessionRuntimes,
            selectedSessionId: sessionId,
            sessions: mergeProjectSessionPage(current.sessions, projectId, [nextDocument.session])
          }
        : current);
      void window.biny.commitSelection(projectId, sessionId, activeView).catch((error) => setWarning(errorMessage(error)));
      return true;
    } catch (error) {
      if (loadRequestRef.current !== request || projectRemovalRef.current.get(projectId) !== projectLifetime) return false;
      throw error;
    } finally {
      if (showLoader && loadRequestRef.current === request) setLoading(false);
    }
  }, [mergeWorkspaceProject, sessionTreePages, setPendingNavigation]);

  const adoptWorkspace = useCallback(async (
    snapshot: DesktopWorkspaceSnapshot,
    preferredSessionId?: string,
    activeRequest?: number
  ): Promise<boolean> => {
    const request = activeRequest ?? loadRequestRef.current + 1;
    if (activeRequest === undefined) {
      loadRequestRef.current = request;
      setPendingNavigation(undefined);
    }
    if (loadRequestRef.current !== request) return false;
    if (preferredSessionId) return await openSession(snapshot.project.id, preferredSessionId, true, request, snapshot);
    if (projectRef.current !== snapshot.project.id) {
      permissionModeRequestRef.current += 1;
    }
    memoryToggleRequestRef.current += 1;
    setMemoryToggleBusy(false);
    setRuntimePanelOpen(false);
    projectRef.current = snapshot.project.id;
    selectedRef.current = undefined;
    mergeWorkspaceProject(snapshot);
    setSelectedSessionId(undefined);
    setDraftProjectId(undefined);
    setPendingSessionMemory(undefined);
    setDocument(undefined);
    setWriterConflict(undefined);
    setContextBudget(undefined);
    setComposerDraft(undefined);
    setLoading(false);
    void window.biny.commitSelection(snapshot.project.id, undefined, "chat").catch((error) => setWarning(errorMessage(error)));
    return true;
  }, [mergeWorkspaceProject, openSession, setPendingNavigation]);

  const openNavigationTarget = useCallback(async (target: DesktopNavigationTarget, isolation?: "shared" | "worktree"): Promise<boolean> => {
    const projectLifetime = projectRemovalRef.current.get(target.projectId);
    const request = loadRequestRef.current + 1;
    loadRequestRef.current = request;
    setPendingNavigation(target);
    const startingCurrentDraft = target.sessionId === undefined && target.projectId === projectRef.current;
    if (startingCurrentDraft) {
      setRuntimePanelOpen(false);
      selectedRef.current = undefined;
      setSelectedSessionId(undefined);
      memoryToggleRequestRef.current += 1;
      setMemoryToggleBusy(false);
      setPendingSessionMemory(undefined);
      setDocument(undefined);
      setWriterConflict(undefined);
      setContextBudget(undefined);
      setWorkspace((current) => current?.project.id === target.projectId
        ? { ...current, selectedSessionId: undefined }
        : current);
      setLoading(false);
    } else {
      setRuntimePanelOpen(false);
      setLoading(true);
    }
    try {
      if (target.sessionId === undefined) {
        const snapshot = startingCurrentDraft && isolation !== "worktree"
          ? await window.biny.startDraft(target.projectId, isolation, true)
          : await window.biny.startDraft(target.projectId, isolation);
        if (loadRequestRef.current !== request || projectRemovalRef.current.get(target.projectId) !== projectLifetime) return false;
        if (snapshot === undefined) {
          setDraftProjectId(undefined);
          setComposerDraft(undefined);
          setWorkspace(current => current?.project.id === target.projectId ? { ...current, runtime: undefined, runtimeError: undefined } : current);
          void window.biny.commitSelection(target.projectId, undefined, "chat").catch((error) => setWarning(errorMessage(error)));
          setFocusToken((value) => value + 1);
          return true;
        }
        const adopted = await adoptWorkspace(snapshot, undefined, request);
        if (adopted) setFocusToken((value) => value + 1);
        return adopted;
      }
      if (target.projectId === projectRef.current) {
        return await openSession(target.projectId, target.sessionId, false, request);
      }
      return await openSession(target.projectId, target.sessionId, false, request, window.biny.selectProject(target.projectId));
    } catch (error) {
      if (loadRequestRef.current !== request || projectRemovalRef.current.get(target.projectId) !== projectLifetime) return false;
      throw error;
    } finally {
      if (loadRequestRef.current === request) {
        setLoading(false);
        setPendingNavigation(undefined);
      }
    }
  }, [adoptWorkspace, openSession, setPendingNavigation]);

  useEffect(() => {
    let active = true;
    void window.biny.bootstrap().then(async (bootstrap) => {
      if (!active) return;
      setVersion(bootstrap.version);
      setPersonalWorkspacePath(bootstrap.personalWorkspacePath);
      setPersonalMain(bootstrap.personalMain);
      setQuickChatSettings(bootstrap.quickChatSettings);
      setProjects(bootstrap.projects);
      sessionTreePages.replaceAll(bootstrap.sidebarSessions, bootstrap.projects.map(project => project.id));
        resetSessionRootPages(bootstrap.workspace);
      setSidebarSessions(bootstrap.sidebarSessions);
      setSidebarExpandedWidth(bootstrap.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH);
      setFilePanelWidth(bootstrap.filePanelWidth ?? DEFAULT_FILE_PANEL_WIDTH);
      bootstrapAppearance(bootstrap);
      setChatResponse(bootstrap.chatResponse);
      setRuntimePanelOpen(bootstrap.activeView === "runtime" && Boolean(bootstrap.workspace));
      if (!bootstrap.selectedSessionId) setHeroStart(true);
      if (bootstrap.workspace) {
        mergeWorkspaceProject(bootstrap.workspace);
        const nextSessionId = bootstrap.selectedSessionId;
        if (nextSessionId) {
          await openSession(
            bootstrap.workspace.project.id,
            nextSessionId,
            true,
            undefined,
            undefined,
            bootstrap.activeView
          );
        }
        else setLoading(false);
      } else {
        setLoading(false);
      }
    }).catch((error) => {
      if (!active) return;
      setLoading(false);
      setWarning(`Biny 启动失败：${errorMessage(error)}`);
    }).finally(() => {
      if (active) setStarting(false);
    });
    return () => { active = false; };
  }, [bootstrapAppearance, mergeWorkspaceProject, openSession, resetSessionRootPages, sessionTreePages, setSidebarExpandedWidth]);

  const [generationError, setGenerationError] = useState<string>();
  const resumeFlightRef = useRef(false);
  const clearGenerationError = useCallback((): void => {
    setGenerationError(undefined);
  }, []);
  useEffect(clearGenerationError, [clearGenerationError, selectedSessionId, workspace?.project.id]);
  const compactionCommand = useCompactionCommand({
    projectId: selectedSessionId === undefined ? draftProjectId ?? workspace?.project.id : workspace?.project.id,
    sessionId: selectedSessionId,
    execute: executeCompactionCommand
  });
  const failCompaction = compactionCommand.fail;
  const startCompaction = compactionCommand.start;
  const runCompaction = compactionCommand.run;
  const reportCompactionStarted = useCallback((runId: string): void => {
    const projectId = selectedRef.current === undefined ? draftProjectId ?? projectRef.current : projectRef.current;
    if (projectId) startCompaction(projectId, selectedRef.current, runId);
  }, [draftProjectId, startCompaction]);
  const reportCompactionFailure = useCallback((error: string, cancelled: boolean, runId?: string): void => {
    const projectId = selectedRef.current === undefined ? draftProjectId ?? projectRef.current : projectRef.current;
    if (projectId) failCompaction(projectId, selectedRef.current, error, cancelled, runId);
  }, [draftProjectId, failCompaction]);

  useEffect(() => { void refreshPlans().catch(reportEventError); }, [selectedSessionId, workspace?.project.id, refreshPlans, reportEventError]);

  const invalidateProjectRefresh = useDesktopEventBridge({
    onRuntimeProjectionChanged: refreshPlans,
    activeProjectIdRef: projectRef,
    selectedSessionIdRef: selectedRef,
    documentRef,
    readSessionCatalog,
    onError: reportEventError,
    setContextBudget,
    setDocument,
    setRecipeNotices,
    setSkillExtraction,
    setWriterConflict,
    setSidebarSessions,
    setWorkspace,
    onGenerationStarted: clearGenerationError,
    onGenerationError: setGenerationError,
    onCompactionStarted: reportCompactionStarted,
    onCompactionFailed: reportCompactionFailure
  });

  useEffect(() => window.biny.onSessionHandoff((target) => {
    void openNavigationTarget(target).catch((error) => setWarning(errorMessage(error)));
  }), [openNavigationTarget]);

  useEffect(() => window.biny.onMenuAction((action) => menuActionRef.current(action)), []);

  useEffect(() => window.biny.onSettingsCloseRequest((request) => {
    if (!settingsEnabled) return;
    setSettingsCloseRequest(request);
    setSettingsOpen(true);
  }), [settingsEnabled]);

  const openProject = useCallback(async (): Promise<void> => {
    const request = ++loadRequestRef.current;
    setPendingNavigation(undefined);
    setLoading(false);
    try {
      const snapshot = await window.biny.openProject();
      if (snapshot) {
        setProjects((current) => current.some((project) => project.id === snapshot.project.id)
          ? current : mergeProject(current, snapshot.project));
        if (loadRequestRef.current === request) await adoptWorkspace(snapshot);
      }
    } catch (error) {
      if (loadRequestRef.current === request) setWarning(errorMessage(error));
    }
  }, [adoptWorkspace]);

  const createEmptyProject = useCallback((): void => {
    setNewProjectOpen(true);
  }, []);

  const openRemoteProject = useCallback(async (hostId: string, remotePath: string): Promise<void> => {
    const request = ++loadRequestRef.current;
    setPendingNavigation(undefined);
    setLoading(false);
    const snapshot = await window.biny.remoteHostOpenProject(hostId, remotePath);
    setProjects((current) => current.some((project) => project.id === snapshot.project.id)
      ? current : mergeProject(current, snapshot.project));
    if (loadRequestRef.current === request) await adoptWorkspace(snapshot);
  }, [adoptWorkspace]);

  const submitNewProject = useCallback(async (siteUrl?: string): Promise<void> => {
    const request = ++loadRequestRef.current;
    setPendingNavigation(undefined);
    setLoading(false);
    const snapshot = await window.biny.createEmptyProject(siteUrl);
    if (snapshot) {
      setProjects((current) => current.some((project) => project.id === snapshot.project.id)
        ? current : mergeProject(current, snapshot.project));
      if (loadRequestRef.current === request && await adoptWorkspace(snapshot)) setFocusToken((value) => value + 1);
    }
  }, [adoptWorkspace]);

  const selectProject = useCallback(async (projectId: string): Promise<void> => {
    if (projectId === projectRef.current) {
      loadRequestRef.current += 1;
      setPendingNavigation(undefined);
      setLoading(false);
      setDraftProjectId(undefined);
      return;
    }
    setComposerDraft(undefined);
    setDraftProjectId(undefined);
    const projectLifetime = projectRemovalRef.current.get(projectId);
    const request = loadRequestRef.current + 1;
    loadRequestRef.current = request;
    setPendingNavigation({ projectId });
    if (!projectRef.current) setLoading(true);
    try {
      const snapshot = await window.biny.selectProject(projectId);
      if (loadRequestRef.current === request && projectRemovalRef.current.get(projectId) === projectLifetime) await adoptWorkspace(snapshot, undefined, request);
    } catch (error) {
      if (loadRequestRef.current === request && projectRemovalRef.current.get(projectId) === projectLifetime) setWarning(errorMessage(error));
    } finally {
      if (loadRequestRef.current === request) {
        setLoading(false);
        setPendingNavigation(undefined);
      }
    }
  }, [adoptWorkspace, setPendingNavigation]);

  const selectComposerProject = useCallback((projectId: string): void => {
    if (selectedRef.current === undefined) {
      if (projectId === (draftProjectId ?? projectRef.current)) return;
      draftTargetVersion.current += 1;
      setComposerDraft(undefined);
      setDraftProjectId(projectId === projectRef.current ? undefined : projectId);
      return;
    }
    void selectProject(projectId);
  }, [draftProjectId, selectProject]);

  const switchProjectBranch = useCallback(async (projectId: string, branchName: string): Promise<void> => {
    try {
      const snapshot = await window.biny.switchProjectBranch(projectId, branchName);
      mergeProjectSnapshot(snapshot);
      setContextBudget(undefined);
      await loadProjectBranches(projectId);
      setToast(`已切换到分支 ${branchName}`);
    } catch (error) {
      setWarning(errorMessage(error));
    }
  }, [loadProjectBranches, mergeProjectSnapshot]);

  const createProjectBranch = useCallback(async (projectId: string, branchName: string): Promise<void> => {
    try {
      const snapshot = await window.biny.createProjectBranch(projectId, branchName);
      mergeProjectSnapshot(snapshot);
      setContextBudget(undefined);
      await loadProjectBranches(projectId);
      setToast(`已创建并检出分支 ${branchName}`);
    } catch (error) {
      setWarning(errorMessage(error));
      throw error;
    }
  }, [loadProjectBranches, mergeProjectSnapshot]);

  const newTask = useCallback(async (targetProjectId = projectRef.current, topLevel = false, isolation?: "shared" | "worktree"): Promise<void> => {
    setRuntimePanelOpen(false);
    setHeroStart(topLevel);
    const projectId = targetProjectId;
    if (!projectId) {
      await openProject();
      return;
    }
    const target: DesktopNavigationTarget = { projectId, sessionId: undefined };
    try {
      await openNavigationTarget(target, isolation);
    } catch (error) {
      setWarning(errorMessage(error));
    }
  }, [openNavigationTarget, openProject]);

  const openRuntimePanel = useCallback((): void => {
    if (!projectRef.current) {
      setWarning("请先打开项目，再查看自动化与后台运行。");
      return;
    }
    loadRequestRef.current += 1;
    setPendingNavigation(undefined);
    setSearchOpen(false);
    setLoading(false);
    setRuntimePanelOpen(true);
    void window.biny.setActiveView("runtime").catch((error) => setWarning(errorMessage(error)));
  }, [setPendingNavigation]);

  const changeRuntimePanelOpen = useCallback((open: boolean): void => {
    setRuntimePanelOpen(open);
    void window.biny.setActiveView(open ? "runtime" : "chat").catch((error) => setWarning(errorMessage(error)));
  }, []);

  const navigateToSession = useCallback(async (projectId: string, sessionId: string): Promise<boolean> => {
    if (projectId === projectRef.current && sessionId === selectedRef.current && !runtimePanelOpen) {
      loadRequestRef.current += 1;
      setPendingNavigation(undefined);
      setLoading(false);
      return true;
    }

    const target: DesktopNavigationTarget = { projectId, sessionId };
    try {
      return await openNavigationTarget(target);
    } catch (error) {
      setWarning(errorMessage(error));
      return false;
    }
  }, [openNavigationTarget, runtimePanelOpen, setPendingNavigation]);

  useEffect(() => {
    if (!temporalSourceTarget || document?.session.id !== temporalSourceTarget.sessionId) return;
    const source = [...globalThis.document.querySelectorAll<HTMLElement>("[data-message-id]")]
      .find((element) => element.dataset.messageId === temporalSourceTarget.messageId);
    if (!source) return;
    source.scrollIntoView({ block: "center" });
    source.focus({ preventScroll: true });
    setTemporalSourceTarget(undefined);
  }, [document, temporalSourceTarget]);

  const mergeSessionMetadata = useCallback((receipt: DesktopSessionMetadataReceipt, expectedRevision?: string): void => {
    const merge = (session: DesktopSessionSummary): DesktopSessionSummary => session.projectId === receipt.projectId
      && session.id === receipt.sessionId
      && (session.metadataRevision === expectedRevision || session.metadataRevision === receipt.metadata.metadataRevision)
      ? { ...session, ...receipt.metadata } : session;
    invalidateProjectRefresh(receipt.projectId);
    sessionTreePages.observe(receipt.projectId, []);
    setSidebarSessions(current => current.map(merge));
    setWorkspace(current => current?.project.id === receipt.projectId ? { ...current, sessions: current.sessions.map(merge) } : current);
    setDocument(current => {
      if (!current) return current;
      const session = merge(current.session);
      return session === current.session ? current : { ...current, session };
    });
  }, [invalidateProjectRefresh, sessionTreePages]);

  useEffect(() => {
    let active = true;
    let documentGeneration = 0;
    let settingsGeneration = 0;
    const unsubscribe = window.biny.onApplicationImportsChanged?.(change => {
      for (const { projectId, sessionIds: importedIds } of change.projects) {
        invalidateProjectRefresh(projectId);
        for (const sessionId of importedIds) sessionTreePages.refreshCatalog(projectId,
          sessionIds => window.biny.listSessionTreePage(projectId, { limit: 32, includeArchived: true, includePinnedSessions: true, sessionIds }),
          mergeSessionCatalog, error => { if (active) setWarning(errorMessage(error)); }, sessionId);
      }
      if (change.mcpChanged) refreshComposerCatalog("tools");
      const source = documentRef.current;
      const projectId = projectRef.current;
      const sessionId = selectedRef.current;
      const navigation = loadRequestRef.current;
      if (source && projectId && sessionId && change.projects.some(project => project.projectId === projectId && project.sessionIds.includes(sessionId))) {
        const request = ++documentGeneration;
        void window.biny.openSession(projectId, sessionId).then(next => {
          if (!active || request !== documentGeneration || navigation !== loadRequestRef.current
            || projectRef.current !== projectId || selectedRef.current !== sessionId) return;
          setDocument(current => current?.session.projectId === projectId && current.session.id === sessionId
            && current.events === source.events && current.liveEvents === source.liveEvents
            ? { ...next, session: current.session } : current);
        }).catch(error => {
          if (active && request === documentGeneration && navigation === loadRequestRef.current
            && projectRef.current === projectId && selectedRef.current === sessionId) setWarning(errorMessage(error));
        });
      }
      if (change.settingsChanged && projectId) {
        const request = ++settingsGeneration;
        const ownsProject = sessionTreePages.captureCatalogProject(projectId);
        void window.biny.refreshProject(projectId).then(snapshot => {
          if (!active || request !== settingsGeneration || !ownsProject()) return;
          setWorkspace(current => current?.project.id === projectId ? { ...current,
            memory: snapshot.memory, permissionMode: snapshot.permissionMode, capabilityDefaults: snapshot.capabilityDefaults,
            models: snapshot.models, pickerModels: snapshot.pickerModels, selectedModel: snapshot.selectedModel,
            connections: snapshot.connections, requiresModelConfiguration: snapshot.requiresModelConfiguration
          } : current);
        }).catch(error => { if (active && request === settingsGeneration) setWarning(errorMessage(error)); });
      }
    });
    return () => { active = false; unsubscribe?.(); };
  }, [invalidateProjectRefresh, mergeSessionCatalog, refreshComposerCatalog, sessionTreePages]);

  const changeFastMode = useCallback(async (fastMode: boolean): Promise<void> => {
    setLastFastMode(fastMode);
    try { window.localStorage.setItem("biny.lastFastMode", String(fastMode)); }
    catch {}
    const pending = { sessionId: selectedSession?.id, value: fastMode };
    setFastModeOverride(pending);
    if (!selectedSession) return;
    const ownsProject = sessionTreePages.captureCatalogProject(selectedSession.projectId);
    try {
      const receipt = await window.biny.setSessionFastMode(selectedSession.projectId, selectedSession.id, fastMode, selectedSession.metadataRevision);
      if (ownsProject()) mergeSessionMetadata(receipt, selectedSession.metadataRevision);
    } catch (error) {
      if (ownsProject()) setWarning(errorMessage(error));
    } finally {
      setFastModeOverride(current => current === pending ? undefined : current);
    }
  }, [mergeSessionMetadata, selectedSession, sessionTreePages]);

  /** 按调用顺序串行写回；工具选择不做修订号校验，后写覆盖先写。 */
  const persistToolSelection = useCallback((projectId: string, sessionId: string, value: SessionToolSelection): Promise<void> => {
    const write = toolSelectionWrites.current.then(async () => {
      const revision = latestSessionsRef.current?.find((session) => session.id === sessionId)?.metadataRevision;
      const receipt = await window.biny.setSessionToolSelection(projectId, sessionId, value);
      mergeSessionMetadata(receipt, revision);
    });
    toolSelectionWrites.current = write.catch(() => undefined);
    return write;
  }, [mergeSessionMetadata]);

  const changeToolSelection = useCallback((value: SessionToolSelection): void => {
    const pending = { key: composerKey, value };
    setToolSelectionOverride(pending);
    if (!selectedSession) return;
    const ownsProject = sessionTreePages.captureCatalogProject(selectedSession.projectId);
    void persistToolSelection(selectedSession.projectId, selectedSession.id, value)
      .catch((error: unknown) => { if (ownsProject()) setWarning(`工具选择未能保存：${errorMessage(error)}`); })
      .finally(() => setToolSelectionOverride((current) => current === pending ? undefined : current));
  }, [composerKey, persistToolSelection, selectedSession, sessionTreePages]);

  const toggleSessionPinned = useCallback(async (session: DesktopSessionSummary, pinned = !session.pinned): Promise<void> => {
    const ownsProject = sessionTreePages.captureCatalogProject(session.projectId);
    try {
      await window.biny.pinSession(session.projectId, session.id, pinned, session.metadataRevision);
      invalidateProjectRefresh(session.projectId);
      if (ownsProject()) {
        sessionTreePages.refreshCatalog(
          session.projectId,
          sessionIds => window.biny.listSessionTreePage(session.projectId, { limit: 32, includeArchived: true, includePinnedSessions: true, sessionIds }),
          mergeSessionCatalog,
          error => setWarning(`置顶状态已保存，但会话列表刷新失败：${errorMessage(error)}`),
          session.id
        );
      }
    } catch (error) {
      setWarning(errorMessage(error));
    }
  }, [invalidateProjectRefresh, mergeSessionCatalog, sessionTreePages]);

  const deleteSidebarSessions = useCallback(async (sessions: DesktopSessionSummary[], confirm = true, onStarted?: () => void) => {
    const targets = sessions.map(session => ({ projectId: session.projectId, sessionId: session.id }));
    const clearDeletedSelection = (keys: Set<string>): void => {
      if (!keys.has(`${projectRef.current}\0${selectedRef.current}`)) return;
      selectedRef.current = undefined;
      setSelectedSessionId(undefined);
      setDocument(undefined);
      setWriterConflict(undefined);
      setContextBudget(undefined);
      setWorkspace(current => current ? { ...current, selectedSessionId: undefined } : current);
    };
    const result = await window.biny.deleteSessions(targets, confirm, () => {
      onStarted?.();
      clearDeletedSelection(new Set(targets.map(target => `${target.projectId}\0${target.sessionId}`)));
    });
    if (result.cancelled) return result;
    const deleted = new Set(result.deleted.map(target => `${target.projectId}\0${target.sessionId}`));
    for (const projectId of new Set(result.deleted.map(target => target.projectId))) {
      const retainedIds = sessionTreePages.loadedSessionIds(projectId).filter(id => !deleted.has(`${projectId}\0${id}`));
      sessionTreePages.replaceProject(projectId, []);
      invalidateSessionRootPage(projectId);
      invalidateProjectRefresh(projectId);
      void readSessionCatalog(projectId, retainedIds).then(publish => publish()).catch(error => setWarning(errorMessage(error)));
    }
    setSidebarSessions(current => current.filter(session => !deleted.has(`${session.projectId}\0${session.id}`)));
    setWorkspace(current => current ? { ...current, sessions: current.sessions.filter(session => !deleted.has(`${session.projectId}\0${session.id}`)) } : current);
    clearDeletedSelection(deleted);
    if (result.failures.length) setWarning(result.failures.map(failure => {
      const title = sessions.find(session => session.projectId === failure.projectId && session.id === failure.sessionId)?.title ?? failure.sessionId;
      return `${title}：${failure.error}`;
    }).join("\n"));
    return result;
  }, [invalidateProjectRefresh, invalidateSessionRootPage, readSessionCatalog, sessionTreePages]);

  const runSessionAction = useCallback(async (session: DesktopSessionSummary, action: DesktopSessionMenuAction): Promise<void> => {
    try {
      if (action === "rename") {
        setRenameTarget({ kind: "session", projectId: session.projectId, sessionId: session.id, title: session.title, metadataRevision: session.metadataRevision });
        return;
      }
      if (action === "pin" || action === "unpin") {
        await toggleSessionPinned(session, action === "pin");
        return;
      }
      if (action === "archive" || action === "unarchive") {
        const ownsProject = sessionTreePages.captureCatalogProject(session.projectId);
        await window.biny.archiveSession(session.projectId, session.id, action === "archive", session.metadataRevision);
        invalidateProjectRefresh(session.projectId);
        if (ownsProject()) {
          sessionTreePages.refreshCatalog(
            session.projectId,
            sessionIds => window.biny.listSessionTreePage(session.projectId, { limit: 32, includeArchived: true, includePinnedSessions: true, sessionIds }),
            mergeSessionCatalog,
            error => setWarning(`归档状态已保存，但会话列表刷新失败：${errorMessage(error)}`),
            session.id
          );
        }
        return;
      }
      if (action === "export-bundle" || action === "export-claude") {
        await window.biny.exportSession(session.projectId, session.id, action === "export-claude" ? "claude" : "biny");
        return;
      }
      if (action === "duplicate") {
        let snapshot = await window.biny.duplicateSession(session.projectId, session.id);
        if (projectRef.current !== session.projectId) {
          snapshot = await window.biny.selectProject(session.projectId);
        }
        await adoptWorkspace(snapshot, snapshot.selectedSessionId);
        return;
      }
      if (action === "set-main") {
        setPersonalMain(await window.biny.personalSetMain(session.projectId, session.id));
        setToast("已设为主对话，之前的主对话在设置的「个人助手」里");
        return;
      }
      if (action === "delete") await deleteSidebarSessions([session]);
    } catch (error) {
      setWarning(errorMessage(error));
    }
  }, [adoptWorkspace, deleteSidebarSessions, invalidateProjectRefresh, mergeSessionCatalog, sessionTreePages, toggleSessionPinned]);

  const importSessionIntoProject = useCallback(async (projectId: string): Promise<void> => {
    const projectLifetime = projectRemovalRef.current.get(projectId);
    let request = ++loadRequestRef.current;
    setPendingNavigation(undefined);
    setLoading(false);
    try {
      if (projectRef.current !== projectId) {
        const snapshot = await window.biny.selectProject(projectId);
        if (loadRequestRef.current !== request || projectRemovalRef.current.get(projectId) !== projectLifetime) return;
        request = ++loadRequestRef.current;
        if (!await adoptWorkspace(snapshot, undefined, request)) return;
      }
      if (loadRequestRef.current === request && projectRemovalRef.current.get(projectId) === projectLifetime) openSettings("导入");
    } catch (error) {
      if (loadRequestRef.current === request && projectRemovalRef.current.get(projectId) === projectLifetime) setWarning(errorMessage(error));
    }
  }, [adoptWorkspace, openSettings]);

  useEffect(() => {
    menuActionRef.current = (action) => {
      if (action === "new-task") void newTask(undefined, true);
      if (action === "open-project") void openProject();
      if (action === "search") openSearch();
      if (action === "settings") openSettings();
      if (action === "activity-settings") openSettings("Computer History");
      if (action === "toggle-sidebar") toggleSidebar();
      if (action === "focus-composer") setFocusToken((value) => value + 1);
    };
  }, [newTask, openProject, openSearch, openSettings, toggleSidebar]);

  const sendPrompt = useCallback(async (input: string, attachments: DesktopAttachment[], delivery?: "steer" | "queue", idempotencyKey?: string, capabilitySelection?: AgentCapabilitySelection, fastMode?: boolean, expectedRunId?: string, submittedDraft?: ComposerDraftState): Promise<DesktopRunReceipt> => {
    const activeProjectId = projectRef.current;
    const projectId = selectedRef.current === undefined
      ? draftProjectId ?? activeProjectId
      : activeProjectId;
    if (!projectId) throw new Error("请先打开一个项目。");
    const switchingDraftProject = projectId !== activeProjectId;
    const navigationRequest = loadRequestRef.current;
    const projectLifetime = projectRemovalRef.current.get(projectId);
    const previousSessionId = selectedRef.current;
    const targetVersion = draftTargetVersion.current;
    const isCurrent = (): boolean => loadRequestRef.current === navigationRequest
      && projectRemovalRef.current.get(projectId) === projectLifetime
      && (previousSessionId !== undefined || draftTargetVersion.current === targetVersion);
    setComposerDraft(undefined);
    const draftKey = `${projectId}:draft`;
    const sendingDraft = previousSessionId === undefined ? composerDrafts.get(draftKey) : undefined;
    const sentMemory = sendingDraft?.getMemoryOverride();
    const draftToolSelection = previousSessionId === undefined && toolSelectionOverride?.key === `${projectId}:draft`
      ? toolSelectionOverride.value : undefined;
    const receipt = await window.biny.sendPrompt(
      projectId,
      switchingDraftProject ? undefined : selectedRef.current,
      input,
      attachments,
      delivery,
      sentMemory,
      idempotencyKey,
      undefined,
      capabilitySelection,
      fastMode,
      expectedRunId
    );
    if (sentMemory && sendingDraft?.getMemoryOverride() === sentMemory) sendingDraft.update({ memoryOverride: undefined });
    // 新会话第一条消息之前在草稿里改过的工具选择，随会话创建写回目录。
    if (draftToolSelection) {
      const pending = { key: `${projectId}:${receipt.sessionId}`, value: draftToolSelection };
      setToolSelectionOverride(pending);
      void persistToolSelection(projectId, receipt.sessionId, draftToolSelection)
        .catch((error: unknown) => setWarning(`工具选择未能保存：${errorMessage(error)}`))
        .finally(() => setToolSelectionOverride((current) => current === pending ? undefined : current));
    }
    // 新输入已被 Runtime 接收，旧断点不再是当前会话可继续的任务。
    setDocument((current) => current?.session.id === receipt.sessionId && current.recovery
      ? { ...current, recovery: undefined }
      : current);
    if (!isCurrent()) return receipt;
    const adoptSentDraft = (): boolean => {
      if (!isCurrent()) return false;
      const sessionKey = `${projectId}:${receipt.sessionId}`;
      if (submittedDraft && submittedDraft === sendingDraft && composerDrafts.get(draftKey) === submittedDraft && !composerDrafts.has(sessionKey)) {
        composerDrafts.set(sessionKey, sendingDraft);
        composerDrafts.delete(draftKey);
      }
      return true;
    };
    if (switchingDraftProject) {
      try {
        const snapshot = await window.biny.selectProject(projectId);
        if (!isCurrent()) return receipt;
        const opened = await openSession(projectId, receipt.sessionId, false, navigationRequest, snapshot, "chat", adoptSentDraft);
        if (!opened || !isCurrent()) return receipt;
      } catch (error) {
        if (!isCurrent()) return receipt;
        setWarning(`消息已发送，但无法切换到目标文件夹：${errorMessage(error)}`);
        return receipt;
      }
      return receipt;
    }
    if (!adoptSentDraft()) return receipt;
    setSelectedSessionId(receipt.sessionId);
    setDraftProjectId(undefined);
    setPendingSessionMemory(undefined);
    if (!document || document.session.id !== receipt.sessionId) {
      const summary = workspace?.sessions.find((session) => session.id === receipt.sessionId) ?? syntheticSession(projectId, receipt.sessionId, input);
      setDocument({ session: summary, events: [], liveEvents: [] });
    }
    return receipt;
  }, [composerDrafts, document, draftProjectId, openSession, persistToolSelection, toolSelectionOverride, workspace?.sessions]);

  const retryRuntime = useCallback(async (): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (!projectId) return;
    const request = loadRequestRef.current;
    if (typeof window.biny.retryRuntime !== "function") throw new Error(desktopApiVersionMismatchMessage);
    const result = await window.biny.retryRuntime(projectId, sessionId);
    if (loadRequestRef.current !== request || projectRef.current !== projectId || selectedRef.current !== sessionId) return;
    mergeProjectSnapshot(result.workspace);
    setDocument(result.document);
    setWriterConflict(result.document?.writerConflict);
    setGenerationError(result.workspace.runtimeError?.message);
  }, [mergeProjectSnapshot]);

  const refreshRuntimeFailure = useCallback(async (projectId: string, sessionId?: string): Promise<void> => {
    const request = loadRequestRef.current;
    const [snapshot, nextDocument] = await Promise.all([
      window.biny.refreshProject(projectId),
      sessionId === undefined ? undefined : window.biny.openSession(projectId, sessionId)
    ]);
    if (loadRequestRef.current !== request || projectRef.current !== projectId || selectedRef.current !== sessionId) return;
    mergeProjectSnapshot(snapshot);
    if (nextDocument) {
      setDocument(nextDocument);
      setWriterConflict(nextDocument.writerConflict);
    }
  }, [mergeProjectSnapshot]);

  const continueInterrupted = useCallback(async (): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (!projectId || !sessionId || resumeFlightRef.current) return;
    const request = loadRequestRef.current;
    const isCurrent = (): boolean => loadRequestRef.current === request
      && projectRef.current === projectId && selectedRef.current === sessionId;
    resumeFlightRef.current = true;
    try {
      const receipt = await window.biny.resumeInterruptedTurn(projectId, sessionId);
      if (!isCurrent()) return;
      if (receipt) {
        setGenerationError(undefined);
        setDocument((current) => current?.session.id === sessionId ? { ...current, recovery: undefined } : current);
      } else {
        await openSession(projectId, sessionId, false);
      }
    } catch (error) {
      if (isCurrent()) {
        await refreshRuntimeFailure(projectId, sessionId).catch(() => undefined);
      }
      throw error;
    } finally {
      resumeFlightRef.current = false;
    }
  }, [openSession, refreshRuntimeFailure]);
  const continueInterruptedFromTimeline = useCallback(async (): Promise<void> => {
    await continueInterrupted().catch((error: unknown) => { setGenerationError(errorMessage(error)); });
  }, [continueInterrupted]);

  const sendPromptWithTransition = useCallback(async (input: string, attachments: DesktopAttachment[], delivery?: "steer" | "queue", idempotencyKey?: string, capabilitySelection?: AgentCapabilitySelection, fastMode?: boolean, expectedRunId?: string, submittedDraft?: ComposerDraftState): Promise<void> => {
    if (loading) throw new Error("会话正在加载，请稍后发送。");
    setGenerationError(undefined);
    const pendingProjectId = selectedRef.current === undefined ? draftProjectId ?? projectRef.current : projectRef.current;
    const pendingId = idempotencyKey ?? globalThis.crypto.randomUUID();
    const pendingSessionId = selectedRef.current;
    if (pendingProjectId && !delivery) {
      setPendingPrompt({
        id: pendingId,
        projectId: pendingProjectId,
        sessionId: selectedRef.current,
        messageId: pendingId,
        text: input,
        attachments
      });
    }
    try {
      const receipt = await sendPrompt(input, attachments, delivery, pendingId, capabilitySelection, fastMode, expectedRunId, submittedDraft);
      if (pendingProjectId) {
        setPendingPrompt((current) => current?.id === pendingId
          ? { ...current, sessionId: receipt.sessionId, messageId: receipt.messageId }
          : current);
      }
    } catch (error) {
      if (pendingProjectId) setPendingPrompt((current) => current?.id === pendingId ? undefined : current);
      if (pendingProjectId && projectRef.current === pendingProjectId && selectedRef.current === pendingSessionId) {
        await refreshRuntimeFailure(pendingProjectId, pendingSessionId).catch(() => undefined);
      }
      throw error;
    }
  }, [draftProjectId, loading, refreshRuntimeFailure, sendPrompt]);

  const runSlashCommand = useCallback(async (command: string): Promise<void> => {
    const projectId = selectedRef.current === undefined ? draftProjectId ?? projectRef.current : projectRef.current;
    if (!projectId) throw new Error("请先打开一个项目。");
    const [name, action] = command.trim().split(/\s+/u);
    if (name === "/compact") {
      setSlashResult(undefined);
      await runCompaction(projectId, selectedRef.current, command);
      return;
    }
    const previousSessionId = selectedRef.current;
    if (name === "/memories" && previousSessionId === undefined) {
      const memory = workspace?.memory;
      if (!memory) throw new Error("当前记忆策略尚未载入。");
      const patch = memoryPolicyPatch(action);
      const current = draftMemoryOverride ?? defaultChatPersonalizationOverride;
      const override = patch ? mergeChatPersonalizationOverride(current, patch) : current;
      if (patch) activeDraft.update({ memoryOverride: override });
      const content = formatPersonalizationState({ override, resolved: resolveChatPersonalization(memory, override) });
      setSlashResult({ command: name, title: "Memories", content });
      return;
    }
    const navigationRequest = loadRequestRef.current;
    const projectLifetime = projectRemovalRef.current.get(projectId);
    const isCurrent = (): boolean => loadRequestRef.current === navigationRequest
      && projectRemovalRef.current.get(projectId) === projectLifetime;

    try {
      const result = await window.biny.runSlashCommand(projectId, previousSessionId, command);
      if (!isCurrent()) return;
      if (result.chatMetadata) mergeSessionMetadata(result.chatMetadata.receipt, result.chatMetadata.previousRevision);
      if (result.sessionGoal) {
        if (previousSessionId === undefined && result.sessionId !== undefined) {
          const snapshot = await window.biny.refreshProject(projectId);
          if (!isCurrent()) return;
          const opened = await openSession(projectId, result.sessionId, false, navigationRequest, snapshot);
          if (!opened || !isCurrent()) return;
        }
        await refreshPlans();
      }
      const feedback = sessionGoalSlashFeedback(result, isCurrent());
      if (feedback.result) setSlashResult(feedback.result);
      if (feedback.notice) {
        setSlashResult(undefined);
        setToast(feedback.notice);
      }
    } catch (error) {
      if (!isCurrent()) return;
      throw error;
    }
  }, [activeDraft, draftMemoryOverride, draftProjectId, mergeSessionMetadata, refreshPlans, openSession, runCompaction, workspace?.memory]);

  const editPrompt = useCallback(async (
    input: string,
    attachments: DesktopAttachment[],
    sessionId: string,
    userMessageIndex: number,
    userMessageId?: string,
    idempotencyKey?: string
  ): Promise<void> => {
    const projectId = projectRef.current;
    if (!projectId) throw new Error("请先打开一个项目。");
    if (selectedRef.current !== sessionId) throw new Error("请回到原消息所在的会话后再提交编辑。");
    const navigationRequest = loadRequestRef.current;
    const isCurrentScope = (): boolean => loadRequestRef.current === navigationRequest
      && projectRef.current === projectId && selectedRef.current === sessionId;
    const previousDocument = documentRef.current;
    if (previousDocument?.earlierCursor && !userMessageId) throw new Error("这条历史消息缺少版本 ID，无法在原会话中编辑。");
    const edit = window.biny.editPrompt;
    if (typeof edit !== "function") throw new Error(desktopApiVersionMismatchMessage);
    if (previousDocument?.session.id === sessionId) {
      const prefixEvents = eventsThroughUserMessage(previousDocument.events, userMessageIndex);
      setDocument((current) => current?.session.id === sessionId
        ? { ...current, events: prefixEvents, liveEvents: [] }
        : current);
    }
    let receipt: Awaited<ReturnType<typeof edit>>;
    try {
      receipt = await edit(projectId, sessionId, userMessageId ?? userMessageIndex, input, attachments, idempotencyKey);
    } catch (error) {
      if (isCurrentScope()) {
        if (previousDocument) setDocument(previousDocument);
        await refreshRuntimeFailure(projectId, sessionId).catch(() => undefined);
      }
      throw error;
    }
    if (!isCurrentScope()) return;
    setSelectedSessionId(receipt.sessionId);
    const sourceSummary = workspace?.sessions.find((session) => session.id === sessionId) ?? previousDocument?.session;
    const summary = sourceSummary
      ? { ...sourceSummary, id: receipt.sessionId, fileName: `${receipt.sessionId}.jsonl`, status: "running" as const, updatedAt: new Date().toISOString() }
      : syntheticSession(projectId, receipt.sessionId, input);
    const prefixEvents = previousDocument?.session.id === sessionId
      ? eventsBeforeUserMessage(previousDocument.events, userMessageIndex)
      : [];
    setDocument({ session: summary, events: prefixEvents, liveEvents: [], earlierCursor: previousDocument?.earlierCursor });
  }, [refreshRuntimeFailure, workspace?.sessions]);

  const [editingMessage, setEditingMessage] = useState<{ turnId: string; userMessageIndex: number; userMessageId?: string; value: string; nonce: number; attachments: NonNullable<TimelineTurn["userAttachments"]> }>();
  const editUserMessage = useCallback(async (input: string, userMessageIndex: number, idempotencyKey?: string): Promise<void> => {
    const sessionId = selectedRef.current;
    if (!sessionId) {
      throw new Error("当前消息还没有可编辑的会话。");
    }
    const current = editingMessage;
    const attachments = current?.userMessageIndex === userMessageIndex ? current.attachments : [];
    await editPrompt(input, attachments.map((attachment) => ({ ...attachment, size: attachment.size ?? 0 })), sessionId, userMessageIndex, current?.userMessageId, idempotencyKey);
  }, [editPrompt, editingMessage]);

  const [editInFlight, setEditInFlight] = useState<{ turnId: string; user: string; userMessageIndex?: number }>();
  const requestEditMessage = useCallback((turn: TimelineTurn): void => {
    if (turn.userMessageIndex === undefined) return;
    setEditingMessage({
      turnId: turn.id,
      userMessageIndex: turn.userMessageIndex,
      userMessageId: turn.userMessageId,
      value: splitAttachmentReferences(turn.user).text,
      nonce: Date.now(),
      attachments: turn.userAttachments ?? []
    });
    setFocusToken((value) => value + 1);
  }, []);
  const submitEditedMessage = useCallback(async (value: string): Promise<void> => {
    const current = editingMessage;
    if (!current) return;
    const navigationRequest = loadRequestRef.current;
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    const isCurrentScope = (): boolean => loadRequestRef.current === navigationRequest
      && projectRef.current === projectId && selectedRef.current === sessionId;
    const pending = { turnId: current.turnId, user: value, userMessageIndex: current.userMessageIndex };
    setGenerationError(undefined);
    setEditInFlight(pending);
    try {
      await editUserMessage(value, current.userMessageIndex, globalThis.crypto.randomUUID());
      if (!isCurrentScope()) return;
      setEditingMessage((active) => active === current ? undefined : active);
    } catch (error) {
      setEditInFlight((active) => active === pending ? undefined : active);
      if (!isCurrentScope()) return;
      throw error;
    }
  }, [editingMessage, editUserMessage]);
  const cancelEditMessage = useCallback((): void => {
    setEditingMessage(undefined);
    setEditInFlight(undefined);
  }, []);
  const composerEditingMessage = useMemo(
    () => editingMessage ? { nonce: editingMessage.nonce, value: editingMessage.value } : undefined,
    [editingMessage]
  );
  useEffect(() => {
    setEditingMessage(undefined);
    setEditInFlight(undefined);
  }, [selectedSessionId, workspace?.project.id]);

  const createBranch = useCallback(async (): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (!projectId || !sessionId) {
      setWarning("当前草稿还没有可创建的分支");
      return;
    }

    const request = loadRequestRef.current;
    try {
      const snapshot = await window.biny.duplicateSession(projectId, sessionId);
      if (loadRequestRef.current !== request || projectRef.current !== projectId || selectedRef.current !== sessionId) return;
      await adoptWorkspace(snapshot, snapshot.selectedSessionId);
      setToast("已创建会话分支");
    } catch (error) {
      if (loadRequestRef.current === request && projectRef.current === projectId && selectedRef.current === sessionId) setWarning(errorMessage(error));
      throw error;
    }
  }, [adoptWorkspace]);

  const settingsCommitted = useCallback((snapshot: DesktopSettingsSnapshot, scope?: "models" | "model-config" | "preferences" | "settings", appliedFields?: string[]): void => {
    if (scope === "models") return;
    if (scope === "model-config") {
      invalidateProjectRefresh(snapshot.projectId);
      setWorkspace(current => {
        if (current?.project.id !== snapshot.projectId) return current;
        const selectedModel = snapshot.models.selectedModel;
        const pickerModels = snapshot.models.configured
          .filter(model => model.source === "configured" && model.available && model.showInPicker !== false)
          .sort((left, right) => Number(right.alias === selectedModel?.modelAlias) - Number(left.alias === selectedModel?.modelAlias))
          .map(model => model.alias === selectedModel?.modelAlias ? { ...model, defaultThinking: selectedModel.thinking } : model);
        return { ...current, models: snapshot.models.configured, pickerModels, selectedModel,
          connections: snapshot.models.connections, requiresModelConfiguration: pickerModels.length === 0 };
      });
      return;
    }
    adoptAppearance({ themePreference: snapshot.themePreference, fontPreference: snapshot.fontPreference });
    if (scope === "preferences") return;
    if (snapshot.projectId === projectRef.current) setChatResponse(snapshot.chatParams.response);
    if (scope === "settings") {
      setWorkspace(current => current?.project.id === snapshot.projectId ? { ...current,
        memory: snapshot.memory, permissionMode: snapshot.permission.mode,
        capabilityDefaults: { tools: snapshot.chatParams.defaultToolSelection, skills: snapshot.chatParams.defaultSkillSelection }
      } : current);
      if (appliedFields?.includes("skills")) refreshComposerCatalog("skills");
      return;
    }
    void window.biny.refreshProject(snapshot.projectId)
      .then(mergeProjectSnapshot)
      .catch((error: unknown) => setWarning(errorMessage(error)));
  }, [adoptAppearance, invalidateProjectRefresh, mergeProjectSnapshot, refreshComposerCatalog]);

  const mergeProjectMetadata = useCallback((project: DesktopProject, field: "name" | "pinned"): void => {
    invalidateProjectRefresh(project.id);
    setProjects(current => {
      const existing = current.find(candidate => candidate.id === project.id);
      return existing ? mergeProject(current, { ...existing, [field]: project[field] }) : current;
    });
    setWorkspace(current => current?.project.id === project.id ? { ...current, project: { ...current.project, [field]: project[field] } } : current);
  }, [invalidateProjectRefresh]);

  const toggleProjectPinned = useCallback(async (projectId: string, pinned: boolean): Promise<void> => {
    const lifetime = projectRemovalRef.current.get(projectId);
    try {
      const project = await window.biny.setProjectPinned(projectId, pinned);
      if (projectRemovalRef.current.get(projectId) === lifetime) mergeProjectMetadata(project, "pinned");
    } catch (error) {
      setWarning(errorMessage(error));
    }
  }, [mergeProjectMetadata]);

  const reorderProjects = useCallback(async (projectIds: string[]): Promise<void> => {
    setProjects((current) => applyProjectOrder(current, projectIds));
    try {
      setProjects(await window.biny.reorderProjects(projectIds));
    } catch {}
  }, []);

  const renameProject = useCallback((projectId: string): void => {
    const project = projects.find((candidate) => candidate.id === projectId);
    if (project) setRenameTarget({ kind: "project", projectId, title: project.name, sessionId: undefined });
  }, [projects]);

  const removeProject = useCallback(async (projectId: string): Promise<void> => {
    const request = loadRequestRef.current;
    const lifetimes = new Map(projectRemovalRef.current);
    try {
      const bootstrap = await window.biny.removeProject(projectId);
      projectRemovalRef.current.set(projectId, {});
      setProjects((current) => current.filter((project) => project.id !== projectId));
      sessionTreePages.removeProject(projectId);
      invalidateSessionRootPage(projectId);
      setSidebarSessions((current) => current.filter((session) => session.projectId !== projectId));
      setDraftProjectId((current) => current === projectId ? undefined : current);
      const pending = pendingNavigationRef.current;
      if (pending?.projectId === projectId) {
        setPendingNavigation(undefined);
        setLoading(false);
      }
      if (projectRef.current !== projectId) return;
      const ownsFallback = loadRequestRef.current === request && (!pending || pending.projectId === projectId);
      const candidate = bootstrap.workspace;
      const fallback = ownsFallback && candidate && candidate.project.id !== projectId
        && projectRemovalRef.current.get(candidate.project.id) === lifetimes.get(candidate.project.id)
        ? { ...candidate, selectedSessionId: undefined }
        : undefined;
      if (ownsFallback) {
        loadRequestRef.current += 1;
        setPendingNavigation(undefined);
        setLoading(false);
      }
      permissionModeRequestRef.current += 1;
      memoryToggleRequestRef.current += 1;
      setMemoryToggleBusy(false);
      projectRef.current = fallback?.project.id;
      selectedRef.current = undefined;
      documentRef.current = undefined;
      if (fallback) adoptSessionRootPage(fallback);
      setWorkspace(fallback);
      setDocument(undefined);
      setSelectedSessionId(undefined);
      setPendingSessionMemory(undefined);
      setWriterConflict(undefined);
      setContextBudget(undefined);
      setComposerDraft(undefined);
      setRuntimePanelOpen(bootstrap.activeView === "runtime" && Boolean(fallback));
    } catch (error) {
      if (loadRequestRef.current === request && projectRemovalRef.current.get(projectId) === lifetimes.get(projectId)) {
        setWarning(errorMessage(error));
      }
    }
  }, [adoptSessionRootPage, invalidateSessionRootPage, sessionTreePages, setPendingNavigation]);

  const createSidebarProject = useCallback((): void => {
    void createEmptyProject();
  }, [createEmptyProject]);
  const createTopLevelTask = useCallback((): void => {
    void newTask(undefined, true);
  }, [newTask]);
  const createSidebarTask = useCallback((projectId: string, isolation?: "shared" | "worktree"): void => {
    setHeroStart(false);
    void newTask(projectId, false, isolation);
  }, [newTask]);
  const importSidebarSession = useCallback((projectId: string): void => {
    void importSessionIntoProject(projectId);
  }, [importSessionIntoProject]);
  const openSidebarProject = useCallback((): void => {
    void openProject();
  }, [openProject]);
  const openSidebarRemoteProject = useCallback((): void => { setRemoteProjectOpen(true); }, []);
  const openSidebarTerminalProject = useCallback((projectId: string): void => {
    void window.biny.openProjectTerminal(projectId).catch((error) => setWarning(errorMessage(error)));
  }, []);
  const pinSidebarProject = useCallback((projectId: string, pinned: boolean): void => {
    void toggleProjectPinned(projectId, pinned);
  }, [toggleProjectPinned]);
  const refreshSidebarProject = useCallback((projectId: string): void => {
    void window.biny.refreshProject(projectId).then(mergeProjectSnapshot).catch((error) => setWarning(errorMessage(error)));
  }, [mergeProjectSnapshot]);
  const removeSidebarProject = useCallback((projectId: string): void => {
    void removeProject(projectId);
  }, [removeProject]);
  const reorderSidebarProjects = useCallback((projectIds: string[]): void => {
    void reorderProjects(projectIds);
  }, [reorderProjects]);
  const revealSidebarProject = useCallback((projectId: string): void => {
    void window.biny.revealProject(projectId).catch((error) => setWarning(errorMessage(error)));
  }, []);
  const selectSidebarSession = useCallback((projectId: string, sessionId: string): void => {
    void navigateToSession(projectId, sessionId);
  }, [navigateToSession]);
  const personalProjectId = useMemo(() => projects.find(project => project.path === personalWorkspacePath)?.id, [personalWorkspacePath, projects]);
  const sidebarProjects = useMemo(() => personalProjectId ? projects.filter(project => project.id !== personalProjectId) : projects, [personalProjectId, projects]);
  // 个人助手的后台会话（例行检查、例行任务、后台运行）不进侧栏，置顶后照常显示。
  const sidebarVisibleSessions = useMemo(() => sidebarSessions.filter(session => session.projectId !== personalProjectId && (!session.background || session.pinned)),
    [personalProjectId, sidebarSessions]);
  // 在个人助手里汇总各项目等待授权的会话；会话状态来自侧栏已随运行事件更新的摘要。
  const isPersonalMain = useCallback((projectId: string | undefined, sessionId: string | undefined): boolean =>
    personalMain !== undefined && projectId === personalMain.projectId && sessionId === personalMain.sessionId, [personalMain]);
  // 「个人」工作区里的会话（含过去的主对话）和当前主对话（可能在别的项目里）都按个人助手显示。
  const personalViewing = (personalProjectId !== undefined && workspace?.project.id === personalProjectId) || isPersonalMain(workspace?.project.id, selectedSessionId);
  // 后台会话不在侧栏里，它们等你授权时只能从这里进去；正在看的这条会话自己会显示授权卡。
  const pendingApprovals = useMemo(() => personalViewing
    ? pendingApprovalItems(sidebarSessions.filter(session => !(session.projectId === workspace?.project.id && session.id === selectedSessionId)), projects)
    : undefined, [personalViewing, projects, selectedSessionId, sidebarSessions, workspace?.project.id]);
  // 主对话的标题栏是「对话 / 今日 / 例行任务」；换到别的会话就回到对话。
  const viewingPersonalMain = isPersonalMain(workspace?.project.id, selectedSessionId);
  const [personalViewState, setPersonalView] = useState<PersonalView>("chat");
  const personalView: PersonalView = viewingPersonalMain ? personalViewState : "chat";
  useEffect(() => { if (!viewingPersonalMain) setPersonalView("chat"); }, [viewingPersonalMain]);
  const personalOverview = usePersonalOverview(viewingPersonalMain);
  const personalAttention = useMemo(() => {
    if (!personalOverview.overview) return false;
    const today = personalDayContent(personalOverview.overview, "today", new Date());
    return today.approvals.length + today.failed.length > 0;
  }, [personalOverview.overview]);
  const openPersonalSession = useCallback((projectId: string, sessionId: string): void => {
    setPersonalView("chat");
    void navigateToSession(projectId, sessionId);
  }, [navigateToSession]);
  const projectTaskCards = useMemo<ProjectTaskCardsValue | undefined>(() => viewingPersonalMain
    ? { tasks: personalOverview.overview?.runs.filter(run => run.project !== undefined) ?? [], onOpenSession: openPersonalSession }
    : undefined, [openPersonalSession, personalOverview.overview, viewingPersonalMain]);
  const personalSwitch = viewingPersonalMain
    ? <PersonalViewSwitch attention={personalAttention} onView={setPersonalView} view={personalView} />
    : undefined;
  const personalPage = personalView === "today"
    ? <PersonalTodayPage onOpenChat={() => setPersonalView("chat")} onOpenSession={openPersonalSession} state={personalOverview} />
    : personalView === "routines"
      ? <PersonalRoutinesPage mainSessionId={personalMain?.sessionId} onCreate={() => { setPersonalView("chat"); draftWidgetPrompt("帮我建一个例行任务：每天 "); }}
        onOpenChat={() => setPersonalView("chat")} onOpenRules={() => openSettings("个人助手")} onOpenSession={openPersonalSession} state={personalOverview} />
      : undefined;
  const openPersonal = useCallback(async (): Promise<void> => {
    try {
      const main = await window.biny.personalMain();
      setPersonalMain(main);
      await navigateToSession(main.projectId, main.sessionId);
    } catch (error) {
      setWarning(errorMessage(error));
    }
  }, [navigateToSession]);
  const runSidebarSessionAction = useCallback((session: DesktopSessionSummary, action: DesktopSessionMenuAction): void => {
    void runSessionAction(session, action);
  }, [runSessionAction]);

  const saveAttachment = useCallback(async (file: File): Promise<DesktopAttachment> => {
    const projectId = selectedRef.current === undefined ? draftProjectId ?? projectRef.current : projectRef.current;
    if (!projectId) throw new Error("请先打开一个项目。");
    if (file.size > 50 * 1024 * 1024) throw new Error(`${file.name} 超过 50 MB。`);
    return await window.biny.saveAttachment(projectId, file.name, file.type, new Uint8Array(await file.arrayBuffer()));
  }, [draftProjectId]);

  const resolvePermission = useCallback(async (requestId: string, result: PermissionResult): Promise<void> => {
    const projectId = projectRef.current;
    if (!projectId) return;
    await window.biny.resolvePermission(projectId, requestId, result);
  }, []);

  const readWorkspaceFile = useCallback(async (path: string) => {
    const projectId = projectRef.current;
    if (!projectId) throw new Error("当前没有打开项目。");
    return await window.biny.readWorkspaceFile(projectId, path);
  }, []);

  const listWorkspaceDirectory = useCallback(async (path: string): Promise<DesktopWorkspaceDirectory> => {
    const projectId = projectRef.current;
    if (!projectId) throw new Error("当前没有打开项目。");
    return await window.biny.listWorkspaceDirectory(projectId, path);
  }, []);

  const openWorkspaceFile = useCallback((path: string): void => {
    const projectId = projectRef.current;
    if (!projectId) return;
    void window.biny.openWorkspaceFile(projectId, path).catch((error) => setWarning(errorMessage(error)));
  }, []);

  const turns = useSessionTimeline(document);
  const projectInspectorSession = useMemo(() => createInspectorSessionProjector(), []);
  const { changes: sessionChanges, tools: sessionTools, loadedSkills } = projectInspectorSession(turns);
  const sessionSkills = useMemo(() => skillActivities(loadedSkills, undefined, [], skillLabels), [loadedSkills, skillLabels]);
  const switchInspectorBranch = useCallback(async (projectId: string, branch: string): Promise<void> => {
    const snapshot = await window.biny.switchProjectBranch(projectId, branch);
    mergeProjectSnapshot(snapshot);
    setContextBudget(undefined);
    await loadProjectBranches(projectId);
  }, [loadProjectBranches, mergeProjectSnapshot]);
  const inspector = useWorkspaceInspector({
    changes: sessionChanges,
    sidebarFlowWidth: sidebarLayout.flowWidth,
    tools: sessionTools,
    skills: sessionSkills,
    filePanelResizing,
    filePanelWidth,
    onFilePanelResizeEnd: (width) => {
      setFilePanelResizing(false);
      void window.biny.setFilePanelWidth(width);
    },
    onFilePanelResizeStart: () => setFilePanelResizing(true),
    onFilePanelWidthChange: setFilePanelWidth,
    onListDirectory: listWorkspaceDirectory,
    onOpenFile: openWorkspaceFile,
    onOpenBrowser: openBrowser,
    onFixPreview: (error) => {
      const prompt = `当前项目的预览服务无法启动。请检查项目实际文件和启动方式，修复后验证预览可运行。\n\n错误：${error.slice(0, 2_000)}`;
      setComposerDraft(prompt);
      setFocusToken((value) => value + 1);
    },
    onAttachBrowserReference: (reference) => {
      const label = reference.label.replace(/[\]\n\r]/gu, " ").slice(0, 80) || "网页";
      composerRef.current?.appendText(`@[${label}](${reference.uri})`);
      setFocusToken((value) => value + 1);
    },
    onSwitchBranch: switchInspectorBranch,
    onReadFile: readWorkspaceFile,
    onWarning: setWarning,
    projectId: workspace?.project.id,
    source: `${workspace?.project.id ?? "none"}:${document?.session.id ?? "draft"}`
  });

  useEffect(() => window.biny.onBrowserOpenRequest(setPendingBrowserProject), []);
  useEffect(() => {
    if (!pendingBrowserProject) return;
    if (workspace?.project.id === pendingBrowserProject) {
      inspector.showBrowser(); setPendingBrowserProject(undefined);
    } else if (browserSelectionPending.current !== pendingBrowserProject) {
      browserSelectionPending.current = pendingBrowserProject;
      void selectProject(pendingBrowserProject).catch((error: unknown) => { setWarning(errorMessage(error)); setPendingBrowserProject(undefined); }).finally(() => { browserSelectionPending.current = undefined; });
    }
  }, [inspector, pendingBrowserProject, selectProject, workspace?.project.id]);

  useEffect(() => {
    if (!pendingPreviewBrowser) return;
    const { projectId, sessionId, request } = pendingPreviewBrowser;
    if (request !== loadRequestRef.current || projectRef.current !== projectId || (sessionId && selectedRef.current !== sessionId)) { setPendingPreviewBrowser(undefined); return; }
    if (workspace?.project.id === projectId && (!sessionId || selectedSessionId === sessionId)) { inspector.showBrowser(); setPendingPreviewBrowser(undefined); }
  }, [inspector, pendingPreviewBrowser, selectedSessionId, workspace?.project.id]);

  useEffect(() => {
    const pending = pendingPrompt;
    if (!pending) return;
    const stillSelected = pending.projectId === workspace?.project.id
      && (pending.sessionId === undefined
        ? selectedSessionId === undefined
        : pending.sessionId === selectedSessionId);
    const hasRealMessage = hasSubmittedUserMessage(turns, pending.messageId);
    const runtime = pending.sessionId === undefined ? undefined
      : workspace?.sessionRuntimes?.[pending.sessionId]
        ?? (workspace?.runtime?.info.sessionId === pending.sessionId ? workspace.runtime : undefined);
    const hasQueuedMessage = runtime?.queuedMessages?.some((message) => message.messageId === pending.messageId);
    if (!stillSelected || hasRealMessage || hasQueuedMessage) {
      setPendingPrompt((current) => current?.id === pending.id ? undefined : current);
    }
  }, [pendingPrompt, selectedSessionId, turns, workspace]);
  const retryTimelinePrompt = useCallback(async (targetMessageId: string, input: string, attachments: import("../../attachmentReferences.js").AttachmentReference[], idempotencyKey: string): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (!projectId || !sessionId) {
      setWarning("当前消息还没有可重试的会话。");
      return;
    }
    setGenerationError(undefined);
    const retry = window.biny.retryPrompt;
    if (typeof retry !== "function") throw new Error(desktopApiVersionMismatchMessage);
    try {
      await retry(projectId, sessionId, targetMessageId, input,
        attachments.map((attachment) => ({ ...attachment, size: attachment.size ?? 0 })), idempotencyKey);
    } catch (error) {
      if (projectRef.current === projectId && selectedRef.current === sessionId) {
        await refreshRuntimeFailure(projectId, sessionId).catch(() => undefined);
        if (projectRef.current === projectId && selectedRef.current === sessionId) setGenerationError(errorMessage(error));
      }
      throw error;
    }
  }, [refreshRuntimeFailure]);
  const switchTimelineVersion = useCallback(async (messageId: string, direction: "prev" | "next"): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (!projectId || !sessionId) {
      setWarning("当前消息还没有可切换的会话版本。");
      return;
    }
    try {
      if (typeof window.biny.switchMessageVersion !== "function") throw new Error(desktopApiVersionMismatchMessage);
      const nextDocument = await window.biny.switchMessageVersion(projectId, sessionId, messageId, direction);
      if (projectRef.current !== projectId || selectedRef.current !== sessionId) return;
      setDocument(nextDocument);
      setWriterConflict(nextDocument.writerConflict);
    } catch (error) {
      setWarning(errorMessage(error));
    }
  }, []);
  const openExternalLink = useCallback((url: string): void => {
    void window.biny.openExternal(url).catch((error) => setWarning(errorMessage(error)));
  }, []);
  const openTurnBranch = useCallback(async (): Promise<void> => {
    await createBranch();
  }, [createBranch]);

  useEffect(() => {
    const pending = editInFlight;
    if (!pending) return;
    const replaced = turns.some((turn) => turn.id !== pending.turnId
      && pending.userMessageIndex !== undefined
      && turn.userMessageIndex === pending.userMessageIndex
      && turn.user === pending.user);
    if (replaced) setEditInFlight(undefined);
  }, [editInFlight, turns]);

  const selectedRuntimeSnapshot = selectedSessionId !== undefined
    ? workspace?.sessionRuntimes?.[selectedSessionId]
      ?? (workspace?.runtime?.info.sessionId === selectedSessionId ? workspace.runtime : undefined)
    : workspace?.runtime;
  const sessionBackgroundProcesses = selectedSessionId !== undefined
    && selectedRuntimeSnapshot?.info.sessionId === selectedSessionId
    ? selectedRuntimeSnapshot.backgroundProcesses
    : undefined;
  const activeProjectId = workspace?.project.id;
  const readBackgroundProcessOutput = useCallback(async (
    processId: string,
    options?: import("../../protocol.js").DesktopBackgroundProcessOutputOptions
  ) => {
    if (!activeProjectId || !selectedSessionId) throw new Error("当前会话不可用。");
    return await window.biny.readBackgroundProcessOutput(activeProjectId, selectedSessionId, processId, options);
  }, [activeProjectId, selectedSessionId]);
  const stopBackgroundProcess = useCallback(async (processId: string) => {
    if (!activeProjectId || !selectedSessionId) throw new Error("当前会话不可用。");
    return await window.biny.stopBackgroundProcess(activeProjectId, selectedSessionId, processId);
  }, [activeProjectId, selectedSessionId]);
  const documentEvents = document?.events;
  const documentSessionId = document?.session.id;
  const hasAcpEvent = useMemo(
    () => Boolean(documentEvents?.some((event) => event.type === "message_metadata" && typeof event.metadata.acpProvider === "string")),
    [documentEvents]
  );
  const externalAgent = workspace?.selectedModel?.provider === "acp" || selectedRuntimeSnapshot?.info.provider === "acp" || hasAcpEvent;
  // 本地会话可手动回应，只有主对话会由 Host 自动加回执。
  const messageReactions = useMessageReactions(Boolean(activeProjectId && selectedSessionId && !externalAgent
    && !writerConflict && !document?.runtimeError && !workspace?.runtimeError), activeProjectId, selectedSessionId,
    documentSessionId === selectedSessionId && document?.session.projectId === activeProjectId ? documentEvents : undefined, reportRuntimeError);
  // 展示最近请求的完整输入 / 模型完整窗口；压缩预算继续由后端独立控制。
  const contextUsage = useMemo<ContextUsage | undefined>(() => resolveSessionContextUsage({
    sessionId: selectedSessionId,
    document: documentSessionId !== undefined && documentEvents !== undefined ? { session: { id: documentSessionId }, events: documentEvents } : undefined,
    runtimeInfo: selectedRuntimeSnapshot?.info,
    models: workspace?.models ?? EMPTY_MODELS,
    liveBudget: contextBudget
  }), [contextBudget, documentEvents, documentSessionId, selectedSessionId, selectedRuntimeSnapshot?.info, workspace?.models]);
  const appshotNavigation = useRef(openNavigationTarget);
  useEffect(() => { appshotNavigation.current = openNavigationTarget; }, [openNavigationTarget]);
  useEffect(() => {
    const api = window.binyAppshots;
    if (!api) return;
    const targets = new Map<string, { projectId: string; sessionId?: string }>();
    let active = true;
    return (() => {
      const unsubscribe = api.onEvent(event => {
        if (event.type === "starting") {
          const projectId = projectRef.current;
          if (projectId) {
            const target = { projectId, sessionId: event.target === "new" ? undefined : selectedRef.current };
            targets.set(event.id, target);
            if (event.target === "new" && selectedRef.current !== undefined) void appshotNavigation.current(target).catch(failure => { if (active) setWarning(errorMessage(failure)); });
          }
          return;
        }
        const target = targets.get(event.id); targets.delete(event.id);
        if (event.type === "failed") { setWarning(event.error); return; }
        if (!target) { setWarning("请先选择截图要进入的项目，再重试。"); return; }
        void api.attach(target.projectId, event.id).then(async attachment => {
          if (!active) return;
          const key = `${target.projectId}:${target.sessionId ?? "draft"}`;
          let draft = composerDrafts.get(key); if (!draft) { draft = new ComposerDraftState(); composerDrafts.set(key, draft); }
          const snapshot = draft.getSnapshot();
          if (snapshot.attachments.length + snapshot.pendingAttachments.length >= 8) { setWarning("聊天附件已满，请移除一个附件后重新截图。"); return; }
          draft.update(current => ({ attachments: [...current.attachments, attachment] }));
          setSettingsOpen(false);
          if (event.target === "current") await appshotNavigation.current(target);
          if (!active) return;
          setFocusToken(value => value + 1); setToast(`已将 ${event.source.appName} 的截图放入聊天草稿`);
        }).catch(failure => { if (active) setWarning(errorMessage(failure)); });
      });
      return () => { active = false; unsubscribe(); };
    })();
  }, [composerDrafts]);

  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const sidebarSessionsRef = useRef(sidebarSessions);
  sidebarSessionsRef.current = sidebarSessions;
  const inspectorRef = useRef(inspector);
  inspectorRef.current = inspector;

  useEffect(() => window.binyComputer?.onNavigate?.(target => {
    const currentWorkspace = workspaceRef.current;
    const projectId = target.projectId ?? sidebarSessionsRef.current.find(session => session.id === target.sessionId)?.projectId
      ?? (target.sessionId && currentWorkspace?.sessions.some(session => session.id === target.sessionId) ? currentWorkspace.project.id : undefined)
      ?? (!target.sessionId && target.revealBrowser ? currentWorkspace?.project.id : undefined);
    if (projectId && target.sessionId) {
      const sessionId = target.sessionId;
      const navigation = navigateToSession(projectId, sessionId), request = loadRequestRef.current;
      void navigation.then(opened => {
        if (opened && target.revealBrowser && request === loadRequestRef.current && projectRef.current === projectId && selectedRef.current === sessionId) setPendingPreviewBrowser({ projectId, sessionId, request });
      }).catch(failure => setWarning(errorMessage(failure)));
    } else if (projectId && target.revealBrowser) {
      const navigation = selectProject(projectId), request = loadRequestRef.current;
      void navigation.then(() => { if (request === loadRequestRef.current && projectRef.current === projectId) setPendingPreviewBrowser({ projectId, request }); });
    } else if (projectId) void openNavigationTarget({ projectId }).catch(failure => setWarning(errorMessage(failure)));
    else if (target.sessionId) setWarning("关联聊天未在当前列表中，请从侧栏打开。");
  }), [navigateToSession, openNavigationTarget, selectProject]);

  const clearToast = useCallback(() => setToast(undefined), []);
  const sessionSummary = workspace?.sessions.find((session) => session.id === selectedSessionId) ?? document?.session;
  const activeRunSnapshot = activeRun(selectedRuntimeSnapshot);
  const pendingPermissionSnapshot = pendingPermission(selectedRuntimeSnapshot);
  const activeSessionId = activeRunSnapshot?.sessionId ?? pendingPermissionSnapshot?.sessionId;
  const selectedActiveRun = activeRunSnapshot?.sessionId === selectedSessionId ? activeRunSnapshot : undefined;
  const selectedPendingPermission = pendingPermissionSnapshot?.sessionId === selectedSessionId ? pendingPermissionSnapshot : undefined;
  const selectedRunId = selectedActiveRun?.runId ?? selectedPendingPermission?.runId;
  const selectedRunning = Boolean(activeSessionId && activeSessionId === selectedSessionId);
  const selectedThinking = selectedActiveRun?.status === "thinking";
  const runtimeCompacting = selectedRuntimeSnapshot?.state.kind === "maintenance" && selectedRuntimeSnapshot.state.operation === "compact";
  const compacting = compactionCommand.state?.status === "pending" || runtimeCompacting;
  const queuedMessages = selectedRuntimeSnapshot?.queuedMessages ?? EMPTY_QUEUED_MESSAGES;
  const runtimeBusy = Boolean(
    (workspace?.runtime && workspace.runtime.state.kind !== "idle")
    || Object.values(workspace?.sessionRuntimes ?? {}).some((snapshot) => snapshot.state.kind !== "idle")
  );
  const memoryPolicy = workspace?.memory;
  const currentChatPersonalization = (selectedSessionId === undefined ? draftMemoryOverride : pendingSessionMemory ?? selectedSession?.personalization) ?? defaultChatPersonalizationOverride;
  const resolvedPersonalization = memoryPolicy === undefined
    ? undefined
    : resolveChatPersonalization(memoryPolicy, currentChatPersonalization);
  const globalMemoryEnabled = resolvedPersonalization?.memoryEnabled === true;
  const confirmedChatMemoryEnabled = resolvedPersonalization?.useMemories === true;
  const chatMemoryEnabled = globalMemoryEnabled && confirmedChatMemoryEnabled;
  const memoryState: ComposerMemoryState = resolvedPersonalization === undefined
    ? "unknown"
    : chatMemoryEnabled ? "enabled" : "disabled";
  const selectedSessionBusy = selectedSessionId !== undefined && (selectedRunning || compacting);
  const memoryToggleDisabledReason = !workspace?.project
    ? "请先打开一个项目。"
    : memoryPolicy === undefined
      ? undefined
      : !globalMemoryEnabled
          ? "全局记忆已在设置中关闭，请先开启记忆功能。"
          : memoryToggleBusy
            ? "正在确认当前聊天的记忆状态…"
            : selectedSessionBusy
              ? "当前会话运行或压缩尚未结束，请稍后再切换记忆。"
              : undefined;
  const memoryToggleDisabled = !workspace?.project
    || memoryPolicy === undefined
    || !globalMemoryEnabled
    || memoryToggleBusy
    || selectedSessionBusy;
  const toggleChatMemory = useCallback(async (): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    const current = selectedSession?.personalization ?? defaultChatPersonalizationOverride;
    if (!projectId || !memoryPolicy || !memoryPolicy.enabled || memoryToggleBusy) return;
    if (!sessionId) {
      const enabled = !chatMemoryEnabled;
      activeDraft.update({ memoryOverride: { useMemories: enabled, contributeMemories: enabled } });
      setToast(enabled ? "当前新聊天已开启记忆" : "当前新聊天已关闭记忆");
      return;
    }
    if (!selectedSession?.metadataRevision) {
      setWarning("当前聊天状态尚未同步，请稍后再试。");
      return;
    }
    const enabled = !chatMemoryEnabled;
    const requestId = memoryToggleRequestRef.current + 1;
    memoryToggleRequestRef.current = requestId;
    const requestProjectId = projectId;
    const requestSessionId = sessionId;
    const isCurrentRequest = (): boolean => projectRef.current === requestProjectId
      && selectedRef.current === requestSessionId
      && memoryToggleRequestRef.current === requestId;
    const nextOverride = { ...current, useMemories: enabled, contributeMemories: enabled };
    setPendingSessionMemory(nextOverride);
    setMemoryToggleBusy(true);
    try {
      const receipt = await window.biny.saveChatPersonalization(projectId, sessionId, nextOverride, selectedSession.metadataRevision);
      if (!isCurrentRequest()) return;
      mergeSessionMetadata(receipt, selectedSession.metadataRevision);
      setToast(enabled ? "当前聊天已开启记忆" : "当前聊天已关闭记忆");
      setPendingSessionMemory(undefined);
    } catch (error) {
      if (isCurrentRequest()) {
        setPendingSessionMemory(undefined);
        setWarning(errorMessage(error));
      }
    } finally {
      if (isCurrentRequest()) setMemoryToggleBusy(false);
    }
  }, [activeDraft, chatMemoryEnabled, memoryPolicy, memoryToggleBusy, mergeSessionMetadata, selectedSession]);
  const prefillComposer = useCallback((input: string): void => {
    setComposerDraft(input);
    setFocusToken((value) => value + 1);
  }, []);
  const referenceMessage = useCallback(async (messageId: string): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (!projectId || !sessionId) return;
    const navigationRequest = loadRequestRef.current;
    const isCurrentScope = (): boolean => loadRequestRef.current === navigationRequest
      && projectRef.current === projectId && selectedRef.current === sessionId;
    try {
      const result = await window.biny.referenceForMessage(projectId, sessionId, messageId);
      if (!isCurrentScope()) return;
      composerRef.current?.appendReference(result);
    } catch (error) { if (isCurrentScope()) setWarning(errorMessage(error)); }
  }, []);
  const showMessageReferences = useCallback(async (messageId: string): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (!projectId || !sessionId) return;
    const request = ++messageReferencesRequestRef.current;
    const navigationRequest = loadRequestRef.current;
    const isCurrentRequest = (): boolean => messageReferencesRequestRef.current === request
      && loadRequestRef.current === navigationRequest
      && projectRef.current === projectId && selectedRef.current === sessionId;
    try {
      const result = await window.biny.referenceForMessage(projectId, sessionId, messageId);
      if (isCurrentRequest()) setMessageReferencesTarget({ projectId, uri: result.uri });
    } catch (error) { if (isCurrentRequest()) setWarning(errorMessage(error)); }
  }, []);
  const addQuoteToConversation = useCallback(async (messageId: string, quote: string): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (!projectId || !sessionId) {
      setWarning("请在已打开的对话中选择文字，再添加到对话。");
      return;
    }
    const navigationRequest = loadRequestRef.current;
    const isCurrentScope = (): boolean => loadRequestRef.current === navigationRequest
      && projectRef.current === projectId && selectedRef.current === sessionId;
    try {
      const source = await window.biny.referenceForMessage(projectId, sessionId, messageId);
      if (!isCurrentScope()) return;
      const result = await window.biny.referenceCaptureSelectionQuote(projectId, source.uri, quote);
      if (!isCurrentScope()) return;
      const labelCharacters = Array.from(result.label.replace(/[\]\n\r]/gu, " ").replace(/\s+/gu, " ").trim());
      const label = `${labelCharacters.slice(0, 48).join("")}${labelCharacters.length > 48 ? "…" : ""}` || "引用内容";
      const composer = composerRef.current;
      if (!composer) {
        setWarning("聊天输入框尚未就绪，引用未添加，请重试。");
        return;
      }
      composer.appendReference({ kind: result.kind, label, uri: result.uri });
    } catch (error) {
      if (isCurrentScope()) setWarning(errorMessage(error));
    }
  }, []);
  const openDeepLink = useCallback(async (url: string, requestedProjectId?: string): Promise<void> => {
    const referenceRequest = ++referenceOpenRequestRef.current;
    const currentWorkspace = workspaceRef.current;
    const currentInspector = inspectorRef.current;
    if (/^biny:\/\/(?:date|project|file|thread|memory|snippet|scratch|skill|agent|mcp|model|provider|tool|tool-call|task|cron|plan)\//u.test(url)) {
      const projectId = requestedProjectId ?? currentWorkspace?.project.id;
      if (!projectId) return;
      if (url.startsWith("biny://file/")) {
        const switching = projectId !== projectRef.current;
        const selection = switching || requestedProjectId ? selectProject(projectId) : undefined;
        const navigationRequest = loadRequestRef.current;
        const request = currentInspector.reserveFilePreview({ projectId, source: `${projectId}:${switching ? "draft" : selectedRef.current ?? "draft"}` },
          () => loadRequestRef.current === navigationRequest);
        try {
          await selection;
          if (!request.current() || projectRef.current !== projectId) { request.cancel(); return; }
          const reference = await window.biny.referenceResolve(projectId, url);
          if (reference.kind === "file") request.open(reference.label);
        } catch (error) {
          if (request.current() && projectRef.current === projectId) { request.cancel(); setWarning(errorMessage(error)); }
        }
        return;
      }
      const projectLifetime = projectRemovalRef.current.get(projectId);
      const selection = requestedProjectId ? selectProject(projectId) : undefined;
      const navigationRequest = loadRequestRef.current;
      const isCurrent = (): boolean => referenceOpenRequestRef.current === referenceRequest
        && projectRef.current === projectId
        && loadRequestRef.current === navigationRequest
        && projectRemovalRef.current.get(projectId) === projectLifetime;
      try {
        await selection;
        if (!isCurrent()) return;
        const reference = await window.biny.referenceResolve(projectId, url);
        if (!isCurrent()) return;
        if ((reference.kind === "message" || reference.kind === "snippet") && reference.threadId && reference.messageId) {
          setTemporalSourceTarget({ sessionId: reference.threadId, messageId: reference.messageId });
          await navigateToSession(projectId, reference.threadId);
        } else if (reference.kind === "thread" && reference.threadId) await navigateToSession(projectId, reference.threadId);
        else if (reference.kind === "file") inspectorRef.current.previewFile(reference.label);
        else if (reference.kind === "project") await selectProject(projectId);
        else if (reference.kind === "memory") openSettings("记忆");
        else if (reference.kind === "date") setDateReferenceUri(url);
        else if (reference.kind === "skill") openSettings("技能");
        else if (reference.kind === "mcp") openSettings("MCP 服务器");
        else if (reference.kind === "model" || reference.kind === "provider") openSettings("模型");
        else inspectorRef.current.previewReference(reference);
      } catch (error) { if (isCurrent()) setWarning(errorMessage(error)); }
      return;
    }
    const link = parseBinyDeepLink(url);
    if (!link) return;
    if (link.kind === "compose") {
      prefillComposer(link.text);
      return;
    }
    if (link.kind === "settings") {
      openSettings();
      return;
    }
    const projectId = currentWorkspace?.project.id !== undefined && currentWorkspace.sessions.some((session) => session.id === link.sessionId)
      ? currentWorkspace.project.id
      : sidebarSessionsRef.current.find((session) => session.id === link.sessionId)?.projectId;
    if (projectId !== undefined) await openSession(projectId, link.sessionId);
  }, [navigateToSession, openSession, openSettings, prefillComposer, selectProject]);
  useEffect(() => {
    setDeepLinkHandler((url) => void openDeepLink(url));
    return () => setDeepLinkHandler(undefined);
  }, [openDeepLink]);
  useEffect(() => window.biny.onReferenceOpen(({ uri, projectId }) => {
    void openDeepLink(uri, projectId);
  }), [openDeepLink]);
  const dismissRecipe = useCallback((notice: RecipeNotice): void => {
    dismissedRecipeIdsRef.current.add(notice.id);
    setRecipeNotices((current) => current.filter((candidate) => candidate.id !== notice.id));
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (projectId && sessionId) {
      void window.biny.setRecipeState(projectId, sessionId, notice.id, "dismissed")
        .catch((error: unknown) => setWarning(errorMessage(error)));
    }
  }, []);
  const extractRecipe = useCallback((notice: RecipeNotice): void => {
    dismissedRecipeIdsRef.current.add(notice.id);
    setRecipeNotices((current) => current.filter((candidate) => candidate.id !== notice.id));
    prefillComposer(notice.extractPrompt);
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (projectId && sessionId) {
      void window.biny.setRecipeState(projectId, sessionId, notice.id, "extracted")
        .catch((error: unknown) => setWarning(errorMessage(error)));
    }
    setToast("提取指令已填入输入框 — 确认后发送");
  }, [prefillComposer]);
  const mutateQueuedMessage = useCallback(async (
    action: "update" | "remove" | "move" | "steer" | "send-all",
    mutation?: { messageId?: string; input?: string; targetMessageId?: string; placeAfter?: boolean }
  ): Promise<void> => {
    const projectId = projectRef.current;
    const sessionId = selectedRef.current;
    if (!projectId || !sessionId) throw new Error("当前没有可操作的会话队列。");
    await window.biny.mutateQueuedMessage(projectId, sessionId, action, mutation);
  }, []);
  const worktreeView = sessionSummary?.isolation === "worktree" && selectedSessionId !== undefined
    ? desktopWorktreeView(workspace?.runtimeProjection?.worktrees.find((worktree) => worktree.sessionId === selectedSessionId))
    : undefined;
  const workspaceContext = composerProject ? (
    <WorkspaceContextBar
      branches={projectBranches}
      branchesLoading={branchesLoading}
      onCreateBranch={(projectId, branchName) => createProjectBranch(projectId, branchName)}
      onCreateProject={() => void createEmptyProject()}
      onOpenBranches={(projectId) => void loadProjectBranches(projectId)}
      onSelectBranch={(projectId, branchName) => void switchProjectBranch(projectId, branchName)}
      onSelectProject={selectComposerProject}
      onOpenWorktree={() => changeRuntimePanelOpen(true)}
      project={composerProject}
      projects={projects}
      worktree={worktreeView}
    />
  ) : undefined;
  const openPersonalClick = useCallback(() => { void openPersonal(); }, [openPersonal]);
  const openRoutinesView = useCallback(() => setPersonalView("routines"), []);
  const openMcpSettings = useCallback(() => openSettings("MCP 服务器"), [openSettings]);
  const openModelSettings = useCallback(() => openSettings("模型"), [openSettings]);
  const handleChangeFastMode = useCallback((fastMode: boolean) => { void changeFastMode(fastMode); }, [changeFastMode]);
  const composerProjectId = composerProject?.id;
  const handlePreparePrompt = useCallback(async () => {
    if (composerProjectId && !externalAgent) await window.biny.preparePrompt(composerProjectId);
  }, [composerProjectId, externalAgent]);
  const handleStopRun = useCallback(async () => {
    const projectId = projectRef.current;
    if (!projectId || !selectedRunId) throw new Error("当前运行已结束或状态尚未同步，未发送取消请求。");
    await window.biny.cancelRun(projectId, selectedRunId);
  }, [selectedRunId]);
  const handleSwitchModel = useCallback(async (alias: string, thinking: Parameters<typeof switchModel>[1]) => {
    const sessionId = selectedRef.current;
    await switchModel(alias, thinking);
    if (selectedRef.current === sessionId) clearGenerationError();
  }, [clearGenerationError, switchModel]);
  const workspaceProjectId = workspace?.project.id;
  const isSubmissionCurrent = useCallback(
    () => projectRef.current === workspaceProjectId && selectedRef.current === selectedSessionId,
    [selectedSessionId, workspaceProjectId]
  );
  const personalFooterAccessory = useMemo(
    () => viewingPersonalMain
      ? <PersonalRunningButton onOpenRoutines={openRoutinesView} onOpenSession={openPersonalSession} state={personalOverview} />
      : undefined,
    [openPersonalSession, openRoutinesView, personalOverview, viewingPersonalMain]
  );
  const composer = (
    <>
    <Composer
      footerAccessory={personalFooterAccessory}
      onTyping={viewingPersonalMain ? notePersonalTyping : undefined}
      key={composerKey}
      draftKey={composerKey}
      draftProjectId={composerProject?.id}
      sessionId={selectedSessionId}
      isSubmissionCurrent={isSubmissionCurrent}
      drafts={composerDrafts}
      onInspectReference={inspector.previewReference}
      ref={composerRef}
      sessionWriterConflict={writerConflict !== undefined}
      memoryState={memoryState}
      memoryToggleBusy={memoryToggleBusy}
      memoryToggleDisabled={memoryToggleDisabled}
      memoryToggleDisabledReason={memoryToggleDisabledReason}
      contextUsage={contextUsage}
      focusToken={focusToken}
      prefillInput={composerDraft}
      capabilityDefaults={workspace?.capabilityDefaults ?? DEFAULT_CAPABILITY_DEFAULTS}
      skills={composerSkills}
      toolCatalog={composerTools}
      onOpenMcpSettings={openMcpSettings}
      onOpenModelSettings={openModelSettings}
      onRefreshCatalog={refreshComposerCatalog}
      modelSetupRequired={Boolean(workspace?.requiresModelConfiguration)}
      models={workspace?.pickerModels ?? workspace?.models ?? EMPTY_MODELS}
      connections={workspace?.connections}
      fastMode={composerFastMode}
      onChangeFastMode={handleChangeFastMode}
      toolSelection={composerToolSelection}
      onChangeToolSelection={changeToolSelection}
      onSaveAttachment={saveAttachment}
      onPrepare={handlePreparePrompt}
      onSend={sendPromptWithTransition}
      recovery={!loading && document?.session.id === selectedSessionId ? document?.recovery : undefined}
      onResume={continueInterrupted}
      onMutateQueuedMessage={mutateQueuedMessage}
      onSubmitError={setGenerationError}
      editingMessage={composerEditingMessage}
      onSubmitEdit={submitEditedMessage}
      onCancelEdit={cancelEditMessage}
      onSlashCommand={runSlashCommand}
      onStop={handleStopRun}
      onToggleMemory={toggleChatMemory}
      onSwitchModel={handleSwitchModel}
      onWarning={setWarning}
      project={workspace?.project}
      running={selectedRunning}
      activeRunId={selectedRunId}
      externalAgent={externalAgent}
      compacting={compacting}
      runtimeBusy={runtimeBusy}
      queuedMessages={queuedMessages}
      backgroundProcesses={sessionBackgroundProcesses}
      onReadBackgroundProcessOutput={activeProjectId && selectedSessionId ? readBackgroundProcessOutput : undefined}
      onStopBackgroundProcess={activeProjectId && selectedSessionId ? stopBackgroundProcess : undefined}
      onOpenExternal={openExternalLink}
      resourceState={selectedRuntimeSnapshot?.resourceReadiness?.state}
      resourceRevision={selectedRuntimeSnapshot?.resourceReadiness?.revision}
      runtimeInfo={workspace?.selectedModel ?? selectedRuntimeSnapshot?.info}
    />
    </>
  );

  return (
    <AppearanceProvider snapshot={appearance.snapshot}><ChatResponseContext value={chatResponse}><RenderingPreviewContext value={inspector.previewRendering}><ReactionsContext value={messageReactions}><DesktopShell
      starting={starting}
      overlays={(
        <>
          <WindowCapture />
          <Suspense fallback={null}>
          {searchOpen ? <SearchOverlay
            onClose={closeSearch}
            onProject={(projectId) => void selectProject(projectId)}
            onSession={(projectId, sessionId) => void navigateToSession(projectId, sessionId)}
            onFile={(path) => inspector.previewFile(path)}
            open={searchOpen}
            projects={projects}
            selectedProjectId={workspace?.project.id}
            sessions={sidebarSessions}
          /> : null}
          {newProjectOpen ? <NewProjectDialog open={newProjectOpen} onClose={() => setNewProjectOpen(false)} onCreate={submitNewProject} /> : null}
          {remoteProjectOpen ? <RemoteProjectDialog open={remoteProjectOpen} onClose={() => setRemoteProjectOpen(false)} onOpen={openRemoteProject} /> : null}
          {settingsOpen || settingsCloseRequest !== undefined ? <SettingsOverlay
            quickChatSettings={quickChatSettings}
            onQuickChatSettingsChanged={setQuickChatSettings}
            closeRequest={settingsCloseRequest}
            projects={projects}
            modelSetupRequired={Boolean(workspace?.requiresModelConfiguration)}
            onAddMemoryEntry={addMemoryEntry}
            onCancelModelLogin={cancelModelLogin}
            onClearCookies={async () => await window.biny.clearCookies()}
            onClearMemory={clearMemory}
            onClose={closeSettings}
            onOpenProject={() => { closeSettings(); void openProject(); }}
            onOpenSession={(projectId, sessionId) => { closeSettings(); void navigateToSession(projectId, sessionId); }}
            personalProjectId={personalProjectId}
            onPersonalMainChanged={setPersonalMain}
            onDeleteMemoryEntry={deleteMemoryEntry}
            onArchiveMemoryEntry={archiveMemoryEntry}
            onLoadArchivedMemory={loadArchivedMemory}
            onRunMemorySleep={runMemorySleep}
            onSleepStatus={memorySleepStatus}
            onSleepRuns={memorySleepRuns}
            onPreviewMemorySleep={previewMemorySleep}
            onCancelMemorySleep={cancelMemorySleep}
            onUpdateMemoryEntry={updateMemoryEntry}
            onExportCookies={async () => await window.biny.exportCookies()}
            onFetchModelCatalog={fetchModelCatalog}
            onReadModelApiKey={readModelApiKey}
            onFontPreference={changeFontPreference}
            onSettingsCommitted={settingsCommitted}
            onCapabilitiesChanged={refreshComposerCatalog}
            onResolveCloseRequest={resolveSettingsCloseRequest}
            onImportCookies={async () => await window.biny.importCookies()}
            onNotify={setWarning}
            onLoadCookieJarStatus={loadCookieJarStatus}
            onLoadMemoryStats={loadMemoryStats}
            onLoadMemoryEntries={loadMemoryEntries}
            onLoadMemoryEmbeddingStatus={loadMemoryEmbeddingStatus}
            onDownloadMemoryEmbeddingModel={downloadMemoryEmbeddingModel}
            onDeleteMemoryEmbeddingModel={deleteMemoryEmbeddingModel}
            onRebuildMemoryEmbeddingIndex={rebuildMemoryEmbeddingIndex}
            onCancelMemoryEmbeddingRebuild={cancelMemoryEmbeddingRebuild}
            onCancelMemoryEmbeddingDownload={cancelMemoryEmbeddingDownload}
            onOpenBrowser={openBrowser}
            onOpenChatDraft={(input) => { closeSettings(); prefillComposer(input); }}
            onOpenExternal={async (url) => await window.biny.openExternal(url)}
            onSearchMemory={searchMemory}
            onStartModelLogin={startModelLogin}
            onTestModelConfiguration={testModelConfiguration}
            onThemePreference={changeThemePreference}
            open={settingsOpen}
            sessionId={selectedSessionId}
            sessionRunning={Boolean(activeSessionId)}
            targetTab={settingsTargetTab}
            themePreference={themePreference}
            fontPreference={fontPreference}
            version={version}
            workspace={workspace}
          /> : null}
          {messageReferencesTarget && workspace?.project.id ? <MessageReferencesDialog projectId={messageReferencesTarget.projectId}
            uri={messageReferencesTarget.uri} onClose={() => { messageReferencesRequestRef.current += 1; setMessageReferencesTarget(undefined); }}
            onOpen={(uri) => void openDeepLink(uri, messageReferencesTarget.projectId)} /> : null}
          {dateReferenceUri && workspace?.project.id ? <DateReferenceDetailDialog projectId={workspace.project.id}
            uri={dateReferenceUri} onClose={() => setDateReferenceUri(undefined)} onSource={(sessionId, messageId) => {
              const projectId = workspace.project.id;
              setDateReferenceUri(undefined);
              setTemporalSourceTarget({ sessionId, messageId });
              void navigateToSession(projectId, sessionId);
            }} /> : null}
          {renameTarget ? <RenameOverlay
            initialValue={renameTarget?.title ?? ""}
            onClose={() => setRenameTarget(undefined)}
            onSave={async (title) => {
              if (!renameTarget) return;
              if (renameTarget.kind === "project") {
                const lifetime = projectRemovalRef.current.get(renameTarget.projectId);
                const project = await window.biny.renameProject(renameTarget.projectId, title);
                if (projectRemovalRef.current.get(renameTarget.projectId) === lifetime) mergeProjectMetadata(project, "name");
              } else if (renameTarget.sessionId) {
                const ownsProject = sessionTreePages.captureCatalogProject(renameTarget.projectId);
                await window.biny.renameSession(renameTarget.projectId, renameTarget.sessionId, title, renameTarget.metadataRevision);
                invalidateProjectRefresh(renameTarget.projectId);
                if (ownsProject()) {
                  sessionTreePages.refreshCatalog(
                    renameTarget.projectId,
                    sessionIds => window.biny.listSessionTreePage(renameTarget.projectId, { limit: 32, includeArchived: true, includePinnedSessions: true, sessionIds }),
                    mergeSessionCatalog,
                    error => setWarning(`名称已保存，但会话列表刷新失败：${errorMessage(error)}`),
                    renameTarget.sessionId
                  );
                }
              }
              setRenameTarget(current => current === renameTarget ? undefined : current);
            }}
            open={Boolean(renameTarget)}
            title={renameTarget?.kind === "project" ? "重命名项目" : "重命名会话"}
          /> : null}
          </Suspense>
          <SlashResultOverlay onClose={() => setSlashResult(undefined)} result={slashResult} />
          <DesktopToast
            message={warning ?? toast}
            onClose={warning ? () => setWarning(undefined) : clearToast}
            type={warning ? "error" : "info"}
          />
      </>
      )}
      rightPanel={inspector.dock}
      rightSidebar={inspector.layout}
      sidebarLayout={sidebarLayout}
      sideNav={(
        <Sidebar
          activeProjectId={pendingNavigation?.projectId ?? workspace?.project.id}
          onCreateEmptyProject={createSidebarProject}
          onOpenRemoteProject={openSidebarRemoteProject}
          onNewTask={createSidebarTask}
          onNewTopLevelTask={createTopLevelTask}
          onImportSession={importSidebarSession}
          onOpenProject={openSidebarProject}
          onOpenTerminalProject={openSidebarTerminalProject}
          onProjectPinned={pinSidebarProject}
          onRefreshProject={refreshSidebarProject}
          onRemoveProject={removeSidebarProject}
          onSearch={openSearch}
          onRenameProject={renameProject}
          onReorderProjects={reorderSidebarProjects}
          onRevealProject={revealSidebarProject}
          onSelectSession={selectSidebarSession}
          onLoadSessionChildren={loadSessionChildren}
          onSessionAction={runSidebarSessionAction}
          onDeleteSessions={deleteSidebarSessions}
          onSettings={settingsEnabled ? openSettings : undefined}
          onToggleSidebar={toggleSidebar}
          onOpenPersonal={openPersonalClick}
          personalActive={(personalProjectId !== undefined && (pendingNavigation?.projectId ?? workspace?.project.id) === personalProjectId)
            || isPersonalMain(pendingNavigation?.projectId ?? workspace?.project.id, pendingNavigation ? pendingNavigation.sessionId : selectedSessionId)}
          personalMain={personalMain}
          layout={sidebarLayout}
          projects={sidebarProjects}
          selectedSessionId={pendingNavigation ? pendingNavigation.sessionId : selectedSessionId}
          sessions={sidebarVisibleSessions}
          sessionRootPages={sessionRootPages}
          onLoadProjectSessions={loadProjectSessions}
          peekDrawerHandlers={sidebarPeekDrawerHandlers}
          peekDrawerRef={sidebarPeekDrawerRef}
          peekTriggerHandlers={sidebarPeekTriggerHandlers}
          resizeHandlers={sidebarResizeHandlers}
        />
      )}
      theme={themePreference}
    >
      <ProjectTaskCardsContext value={projectTaskCards}>
      <Workspace
        personalSwitch={personalSwitch}
        personalPage={personalPage}
        externalAgent={externalAgent}
        pendingApprovals={pendingApprovals}
        onOpenPendingApproval={selectSidebarSession}
        loading={loading}
        onSendActivitySuggestion={async text => { await composerRef.current?.submitSuggestion(text); }}
        heroStart={heroStart && selectedSessionId === undefined}
        onWidgetDraftPrompt={draftWidgetPrompt}
        onCreateBranch={openTurnBranch}
        onEditRequest={requestEditMessage}
        editInFlight={editInFlight}
        generationError={generationError}
        onDismissGenerationError={clearGenerationError}
        recovery={!loading && document?.session.id === selectedSessionId ? document?.recovery : undefined}
        onResumeInterrupted={continueInterruptedFromTimeline}
        onOpenExternal={openExternalLink}
        onReferenceMessage={referenceMessage}
        onShowMessageReferences={showMessageReferences}
        onAddQuoteToConversation={addQuoteToConversation}
        onOpenProject={() => void openProject()}
        modelSetupRequired={Boolean(workspace?.requiresModelConfiguration)}
        onOpenModelSettings={() => openSettings("模型")}
        onPreviewFile={inspector.previewFile}
        inspectorRail={inspector.rail}
        onResolvePermission={resolvePermission}
        onRetry={retryTimelinePrompt}
        onSwitchVersion={switchTimelineVersion}
        onRetryRuntime={retryRuntime}
        onRuntimePanelOpenChange={changeRuntimePanelOpen}
        projectId={workspace?.project.id}
        runtimeError={document?.runtimeError ?? workspace?.runtimeError}
        runtimePanelOpen={runtimePanelOpen}
        runtimeProjection={workspace?.runtimeProjection}
        planProjection={planProjection}
        sessionId={selectedSessionId}
        sessionIsolation={sessionSummary?.isolation}
        sessionLimits={document?.limits}
        onLoadEarlier={document?.earlierCursor ? loadEarlierHistory : undefined}
        sessionTitle={sessionSummary?.title}
        recipeNotices={recipeNotices}
        onDismissRecipe={dismissRecipe}
        onExtractRecipe={extractRecipe}
        skillExtraction={skillExtraction}
        onDismissSkillExtraction={() => setSkillExtraction(undefined)}
        thinking={selectedThinking}
        running={selectedRunning}
        compacting={compacting}
        compactionState={compactionCommand.state}
        onDismissCompaction={compactionCommand.dismiss}
        onRetryCompaction={() => void compactionCommand.retry()}
        runtimeActiveRunId={selectedRunId}
        turns={turns}
        writerConflict={writerConflict}
        onRuntimeError={reportRuntimeError}
        onRuntimeMutation={mutateRuntime}
        onRuntimeRefresh={refreshRuntimeProjection}
        workspaceContext={workspaceContext}
        pendingPrompt={pendingPrompt}
        skillDescriptions={skillDescriptions}
        skillLabels={skillLabels}
        onOpenRuntime={openRuntimePanel}
      >
        {composer}
      </Workspace>
      </ProjectTaskCardsContext>
      {appearanceError ? <div className="biny-appearance-error" role="alert">{appearanceError}<button type="button" onClick={() => setAppearanceError(undefined)}>关闭</button></div> : null}
    </DesktopShell></ReactionsContext></RenderingPreviewContext></ChatResponseContext></AppearanceProvider>
  );
}

async function executeCompactionCommand(projectId: string, sessionId: string | undefined, command: string): Promise<DesktopSlashResult> {
  return await window.biny.runSlashCommand(projectId, sessionId, command);
}
