import { createPortal } from "react-dom";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SidebarLayoutSnapshot } from "../../../sidebarLayout.js";
import { clampSidebarWidth, MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from "../../../sidebarSizing.js";
import type { DesktopSessionDeleteResult, DesktopProject, DesktopSessionMenuAction, DesktopSessionSummary } from "../../../protocol.js";
import type { SessionRootPageState } from "../app/useSessionRootPages.js";
import type { LoadedSessionTreePage } from "../app/sessionTreePageLifetime.js";
import type { SidebarPeekHandlers, SidebarResizeHandlers } from "../app/useSidebarLayout.js";
import { useClosingPresence } from "../useClosingPresence.js";
import { useListReflow } from "../listReflow.js";
import { AppIcon } from "./AppIcon.js";
import { CopyButton } from "./CopyButton.js";
import { Collapse } from "./Collapse.js";
import { Icon, type IconName } from "./Icon.js";
import { PersonalMascot } from "./PersonalMascot.js";
import { SessionDeleteButton } from "./SessionDeleteButton.js";
import { WorkingIndicator } from "./WorkingIndicator.js";

const PROJECT_SESSION_COLLAPSE_LIMIT = 5;
const DIALOGUE_SESSION_COLLAPSE_LIMIT = 10;

type SidebarSectionName = "pinned" | "projects" | "dialogue";
type ProjectSort = "recent" | "manual";
type ProjectDragPlacement = "before" | "after";
type FloatingMenuAnchor = { readonly current: HTMLElement | null };
interface ProjectDragState {
  sourceId: string;
  targetId?: string;
  placement?: ProjectDragPlacement;
  section: "pinned" | "projects";
}

function sessionKey(session: DesktopSessionSummary): string {
  return `${session.projectId}\0${session.id}`;
}
interface SessionDeletion {
  session: DesktopSessionSummary;
  index: number;
  phase: "waiting" | "exiting" | "hidden";
}
interface SessionRowActions {
  selection?: Set<string>;
  deletions: Map<string, SessionDeletion>;
  toggle(session: DesktopSessionSummary): void;
  delete(session: DesktopSessionSummary): void;
}

interface SidebarProps {
  layout: SidebarLayoutSnapshot;
  peekDrawerHandlers: SidebarPeekHandlers;
  peekDrawerRef: React.RefObject<HTMLElement | null>;
  peekTriggerHandlers: SidebarPeekHandlers;
  resizeHandlers: SidebarResizeHandlers;
  projects: DesktopProject[];
  sessions: DesktopSessionSummary[];
  sessionRootPages?: ReadonlyMap<string, SessionRootPageState>;
  onLoadProjectSessions?(projectId: string): Promise<LoadedSessionTreePage | undefined>;
  activeProjectId?: string;
  selectedSessionId?: string;
  onOpenProject(): void;
  onCreateEmptyProject(): void;
  onOpenRemoteProject(): void;
  onSelectSession(projectId: string, sessionId: string): void;
  onLoadSessionChildren(projectId: string, parentSessionId: string, cursor?: string): Promise<LoadedSessionTreePage>;
  onSessionAction(session: DesktopSessionSummary, action: DesktopSessionMenuAction): void;
  onDeleteSessions(sessions: DesktopSessionSummary[], confirm: boolean, onStarted: () => void): Promise<DesktopSessionDeleteResult>;
  onProjectPinned(projectId: string, pinned: boolean): void;
  onReorderProjects(projectIds: string[]): void;
  onRefreshProject(projectId: string): void;
  onRevealProject(projectId: string): void;
  onOpenTerminalProject(projectId: string): void;
  onRenameProject(projectId: string): void;
  onNewTask(projectId: string, isolation?: "shared" | "worktree"): void;
  onNewTopLevelTask(): void;
  onImportSession(projectId: string): void;
  onRemoveProject(projectId: string): void;
  onSearch(): void;
  onSettings?(): void;
  onToggleSidebar(): void;
  onOpenPersonal(): void;
  personalActive: boolean;
  /** 当前主对话；右键菜单据此显示「设为主对话」或「已是主对话」。 */
  personalMain?: { projectId: string; sessionId: string };
}

export const Sidebar = memo(function Sidebar({
  layout,
  peekDrawerHandlers,
  peekDrawerRef,
  peekTriggerHandlers,
  resizeHandlers,
  projects,
  sessions: storedSessions,
  sessionRootPages,
  onLoadProjectSessions,
  activeProjectId,
  selectedSessionId,
  onOpenProject,
  onCreateEmptyProject,
  onOpenRemoteProject,
  onSelectSession,
  onLoadSessionChildren,
  onSessionAction,
  onDeleteSessions,
  onProjectPinned,
  onReorderProjects,
  onRefreshProject,
  onRevealProject,
  onOpenTerminalProject,
  onRenameProject,
  onNewTask,
  onNewTopLevelTask,
  onImportSession,
  onRemoveProject,
  onSearch,
  onSettings,
  onToggleSidebar,
  onOpenPersonal,
  personalActive,
  personalMain
}: SidebarProps): React.JSX.Element {
  const [selection, setSelection] = useState<Set<string>>();
  const [deletions, setDeletions] = useState(() => new Map<string, SessionDeletion>());
  const [deletionError, setDeletionError] = useState<string>();
  const mounted = useRef(true);
  const deletionFlights = useRef(new Set<string>());
  const deletionTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const scrollRef = useRef<HTMLDivElement>(null);
  // 删除、置顶和排序后，留下的行从旧位置平移到新位置，置顶入口从原会话行移入置顶区。
  const reflow = useListReflow(scrollRef);
  useEffect(() => {
    mounted.current = true;
    const timers = deletionTimers.current;
    return () => { mounted.current = false; for (const timer of timers) clearTimeout(timer); };
  }, []);
  useEffect(() => {
    if (!selection) return;
    const cancel = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) setSelection(undefined);
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [selection]);
  const sessions = useMemo(() => {
    const result = storedSessions.filter(session => deletions.get(sessionKey(session))?.phase !== "hidden");
    const ids = new Set(result.map(sessionKey));
    for (const [key, entry] of [...deletions].sort((a, b) => a[1].index - b[1].index)) {
      if (entry.phase !== "hidden" && !ids.has(key)) result.splice(Math.min(entry.index, result.length), 0, entry.session);
    }
    return result;
  }, [storedSessions, deletions]);
  const selectedRows = storedSessions.filter(session => selection?.has(sessionKey(session)) && !deletions.has(sessionKey(session)));
  const deleteRows = async (rows: DesktopSessionSummary[], confirm: boolean): Promise<void> => {
    const targets = rows.filter(session => !deletionFlights.current.has(sessionKey(session)));
    if (!targets.length) return;
    for (const session of targets) deletionFlights.current.add(sessionKey(session));
    setDeletionError(undefined);
    setDeletions(current => {
      const next = new Map(current);
      for (const session of targets) next.set(sessionKey(session), { session, index: storedSessions.findIndex(row => sessionKey(row) === sessionKey(session)), phase: "waiting" });
      return next;
    });
    let removed = new Set<string>();
    const animated = new Set(targets.map(sessionKey));
    let started = false;
    const startExit = (): void => {
      if (started || !mounted.current) return;
      started = true;
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      setDeletions(current => {
        const next = new Map(current);
        for (const key of animated) {
          const entry = next.get(key);
          if (entry) next.set(key, { ...entry, phase: reducedMotion ? "hidden" : "exiting" });
        }
        return next;
      });
      if (reducedMotion) return;
      const timer = setTimeout(() => {
        deletionTimers.current.delete(timer);
        if (mounted.current) reflow.arm();
        setDeletions(current => {
          const next = new Map(current);
          for (const key of animated) {
            const entry = next.get(key);
            if (!entry) continue;
            if (removed.has(key)) next.delete(key);
            else next.set(key, { ...entry, phase: "hidden" });
          }
          return next;
        });
      }, 160);
      deletionTimers.current.add(timer);
    };
    if (!confirm) startExit();
    try {
      const result = await onDeleteSessions(targets, confirm, startExit);
      if (!mounted.current) return;
      removed = new Set(result.deleted.map(target => `${target.projectId}\0${target.sessionId}`));
      setSelection(current => {
        if (!current) return current;
        const next = new Set([...current].filter(key => !removed.has(key)));
        return next.size ? next : undefined;
      });
    } catch (error) {
      if (mounted.current) setDeletionError(error instanceof Error ? error.message : String(error));
    } finally {
      for (const session of targets) deletionFlights.current.delete(sessionKey(session));
      if (mounted.current) {
        for (const key of animated) if (!removed.has(key)) animated.delete(key);
        setDeletions(current => {
          const next = new Map(current);
          for (const session of targets) {
            const key = sessionKey(session);
            const entry = next.get(key);
            if (!removed.has(key) || entry?.phase !== "exiting") next.delete(key);
          }
          return next;
        });
      }
    }
  };
  const rowActions: SessionRowActions = {
    selection,
    deletions,
    toggle: session => setSelection(current => {
      const next = new Set(current);
      const key = sessionKey(session);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    }),
    delete: session => { void deleteRows([session], false); }
  };
  const [expandedSections, setExpandedSections] = useState<Record<SidebarSectionName, boolean>>({
    pinned: true,
    projects: true,
    dialogue: true
  });
  const [expandedProjectIds, setExpandedProjectIds] = useState<Set<string>>(() => new Set(activeProjectId ? [activeProjectId] : []));
  useEffect(() => {
    if (activeProjectId) setExpandedProjectIds(current => current.has(activeProjectId) ? current : new Set(current).add(activeProjectId));
  }, [activeProjectId]);
  const [expandedSessionIds, setExpandedSessionIds] = useState<Set<string>>(() => new Set());
  const [loadedSessionParents, setLoadedSessionParents] = useState<Set<string>>(() => new Set());
  const [loadingSessionIds, setLoadingSessionIds] = useState<Set<string>>(() => new Set());
  const sessionPageRequests = useRef(new Map<string, object>());
  const [sessionNextCursors, setSessionNextCursors] = useState<Map<string, string>>(() => new Map());
  const [projectMenuOpen, setProjectMenuOpen] = useState<string>();
  const [projectOrganizationMenuOpen, setProjectOrganizationMenuOpen] = useState(false);
  const [projectCreateMenuOpen, setProjectCreateMenuOpen] = useState(false);
  const [sessionMenu, setSessionMenu] = useState<{ session: DesktopSessionSummary; point: { x: number; y: number } }>();
  const [sessionMenuVisible, setSessionMenuVisible] = useState(false);
  const [projectSort, setProjectSort] = useState<ProjectSort>(() => {
    try {
      const saved = window.localStorage.getItem("biny:sidebar:project-sort");
      return saved === "recent" || saved === "manual" ? saved : "manual";
    } catch {
      return "manual";
    }
  });
  const updateProjectSort = useCallback((value: ProjectSort): void => {
    setProjectSort(value);
    try { window.localStorage.setItem("biny:sidebar:project-sort", value); }
    catch {}
  }, []);
  const [dragState, setDragState] = useState<ProjectDragState | undefined>(undefined);
  const dragStateRef = useRef<ProjectDragState | undefined>(undefined);
  const projectOrganizationButtonRef = useRef<HTMLButtonElement>(null);
  const projectCreateButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!projectMenuOpen && !projectOrganizationMenuOpen && !projectCreateMenuOpen && !sessionMenuVisible) return;
    const closeOnPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest(".biny-sidebar-menu-anchor, .biny-sidebar-menu")) return;
      setProjectMenuOpen(undefined);
      setProjectOrganizationMenuOpen(false);
      setProjectCreateMenuOpen(false);
      setSessionMenuVisible(false);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setProjectMenuOpen(undefined);
      setProjectOrganizationMenuOpen(false);
      setProjectCreateMenuOpen(false);
      setSessionMenuVisible(false);
    };
    window.addEventListener("pointerdown", closeOnPointerDown);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeOnPointerDown);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [projectCreateMenuOpen, projectMenuOpen, projectOrganizationMenuOpen, sessionMenuVisible]);

  useEffect(() => {
    if (layout.mode !== "collapsed") return;
    setProjectMenuOpen(undefined);
    setProjectOrganizationMenuOpen(false);
    setProjectCreateMenuOpen(false);
    setSessionMenuVisible(false);
    setDragState(undefined);
    dragStateRef.current = undefined;
  }, [layout.mode]);

  const openSessionContextMenu = useCallback((session: DesktopSessionSummary, point: { x: number; y: number }): void => {
    setProjectMenuOpen(undefined);
    setSessionMenu({ point, session });
    setSessionMenuVisible(true);
  }, []);

  const sessionsByProject = useMemo(() => {
    const grouped = new Map<string, DesktopSessionSummary[]>();
    for (const session of sessions) {
      const group = grouped.get(session.projectId) ?? [];
      group.push(session);
      grouped.set(session.projectId, group);
    }
    return grouped;
  }, [sessions]);

  const dialogueSessions = useMemo(() => {
    const projectIds = new Set(projects.map((project) => project.id));
    return sessions.filter((session) => !projectIds.has(session.projectId));
  }, [projects, sessions]);

  const pinnedSessions = useMemo(() => sessions.filter((session) => session.pinned), [sessions]);

  const sessionsFor = (projectId: string): DesktopSessionSummary[] => sessionsByProject.get(projectId) ?? [];

  const orderedProjects = useMemo(() => sortProjects(projects, projectSort), [projects, projectSort]);
  const pinnedProjects = orderedProjects.filter((project) => project.pinned);
  const unpinnedProjects = orderedProjects.filter((project) => !project.pinned);
  const peekOpen = layout.mode === "peek";
  const contentVisible = layout.mode !== "collapsed";
  const compact = layout.mode === "rail";
  const resizable = layout.mode === "expanded";

  const toggleSection = (section: SidebarSectionName): void => {
    setExpandedSections((current) => ({ ...current, [section]: !current[section] }));
  };

  const selectOrToggleProject = (projectId: string): void => {
    setExpandedProjectIds((current) => {
      const next = new Set(current);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const setProjectDragState = (next: ProjectDragState | undefined): void => {
    dragStateRef.current = next;
    setDragState(next);
  };

  const beginProjectDrag = (projectId: string, section: "pinned" | "projects"): void => {
    setProjectMenuOpen(undefined);
    setProjectOrganizationMenuOpen(false);
    setProjectCreateMenuOpen(false);
    setProjectDragState({ sourceId: projectId, section });
  };

  const updateProjectDragTarget = (projectId: string, section: "pinned" | "projects", clientY: number, bounds: DOMRect): void => {
    const current = dragStateRef.current;
    if (!current || current.section !== section || current.sourceId === projectId) return;
    const placement: ProjectDragPlacement = clientY < bounds.top + bounds.height / 2 ? "before" : "after";
    if (current.targetId === projectId && current.placement === placement) return;
    setProjectDragState({ ...current, targetId: projectId, placement });
  };

  const dropProjectDrag = (targetId: string, clientY: number, bounds: DOMRect): void => {
    const current = dragStateRef.current;
    setProjectDragState(undefined);
    if (!current || current.sourceId === targetId) return;
    const placement: ProjectDragPlacement = clientY < bounds.top + bounds.height / 2 ? "before" : "after";
    const sectionProjects = current.section === "pinned" ? pinnedProjects : unpinnedProjects;
    const sectionIds = sectionProjects.map((project) => project.id);
    if (!sectionIds.includes(current.sourceId) || !sectionIds.includes(targetId)) return;
    const nextIds = reorderSectionProjectIds(
      orderedProjects.map((project) => project.id),
      sectionIds,
      current.sourceId,
      targetId,
      placement
    );
    if (nextIds.join("\0") === orderedProjects.map((project) => project.id).join("\0")) return;
    reflow.arm();
    updateProjectSort("manual");
    onReorderProjects(nextIds);
  };

  const projectDropClass = (projectId: string, section: "pinned" | "projects"): string => {
    if (!dragState || dragState.section !== section || dragState.targetId !== projectId || !dragState.placement) return "";
    return dragState.placement === "before" ? " is-drop-before" : " is-drop-after";
  };

  const createTask = (): void => {
    if (activeProjectId) onNewTopLevelTask();
    else onOpenProject();
  };

  const showPinnedSection = Boolean(pinnedProjects.length || pinnedSessions.length);

  const loadSessionChildren = async (session: DesktopSessionSummary, cursor?: string): Promise<void> => {
    const key = sessionKey(session);
    if (!session.hasChildren || sessionPageRequests.current.has(key)) return;
    const request = {};
    sessionPageRequests.current.set(key, request);
    setLoadingSessionIds((current) => new Set(current).add(key));
    try {
      const page = await onLoadSessionChildren(session.projectId, session.id, cursor);
      if (sessionPageRequests.current.get(key) !== request) return;
      const resetIds = new Set(page.resetSessionIds?.map(id => `${session.projectId}\0${id}`));
      if (page.resetSessionIds) {
        for (const id of resetIds) sessionPageRequests.current.delete(id);
        setExpandedSessionIds((current) => new Set([...current].filter((id) => !resetIds.has(id))));
        setLoadingSessionIds((current) => new Set([...current].filter((id) => !resetIds.has(id))));
      }
      setLoadedSessionParents((current) => new Set([...current].filter((id) => !resetIds.has(id))).add(key));
      setSessionNextCursors((current) => {
        const next = new Map(current);
        for (const id of resetIds) next.delete(id);
        if (page.nextCursor) next.set(key, page.nextCursor);
        else next.delete(key);
        return next;
      });
    } catch {} finally {
      if (sessionPageRequests.current.get(key) === request) {
        sessionPageRequests.current.delete(key);
        setLoadingSessionIds((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    }
  };

  const toggleSession = (session: DesktopSessionSummary): void => {
    if (!session.hasChildren) return;
    const key = sessionKey(session);
    setExpandedSessionIds((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (!expandedSessionIds.has(key) && !loadedSessionParents.has(key)) void loadSessionChildren(session);
  };

  const loadMoreSessionChildren = (session: DesktopSessionSummary): void => {
    const cursor = sessionNextCursors.get(sessionKey(session));
    if (cursor) void loadSessionChildren(session, cursor);
  };

  const loadProjectSessions = async (projectId: string): Promise<void> => {
    const page = await onLoadProjectSessions?.(projectId);
    if (!mounted.current || !page?.resetSessionIds) return;
    const resetIds = new Set(page.resetSessionIds.map(id => `${projectId}\0${id}`));
    for (const id of resetIds) sessionPageRequests.current.delete(id);
    setExpandedSessionIds(current => new Set([...current].filter(id => !resetIds.has(id))));
    setLoadedSessionParents(current => new Set([...current].filter(id => !resetIds.has(id))));
    setLoadingSessionIds(current => new Set([...current].filter(id => !resetIds.has(id))));
    setSessionNextCursors(current => new Map([...current].filter(([id]) => !resetIds.has(id))));
  };

  const renderProject = (project: DesktopProject, section: "pinned" | "projects"): React.JSX.Element => {
    const projectSessions = sessionsFor(project.id);
    const expanded = expandedProjectIds.has(project.id);
    const rootPage = sessionRootPages?.get(project.id);
    const canLoadRoots = Boolean(onLoadProjectSessions) && !project.missing && (rootPage
      ? !rootPage.initialized || Boolean(rootPage.nextCursor)
      : projectSessions.length >= 32);
    return (
      <div
        className={`biny-project-group${dragState?.sourceId === project.id ? " is-dragging" : ""}${projectDropClass(project.id, section)}`}
        key={`${section}:${project.id}`}
        onDragOver={(event) => {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          updateProjectDragTarget(project.id, section, event.clientY, event.currentTarget.getBoundingClientRect());
        }}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          dropProjectDrag(project.id, event.clientY, event.currentTarget.getBoundingClientRect());
        }}
      >
        <ProjectRow
          dragActive={dragState?.sourceId === project.id}
          menuOpen={projectMenuOpen === `${section}:${project.id}`}
          onDragCancel={() => setProjectDragState(undefined)}
          onDragEnd={() => setProjectDragState(undefined)}
          onDragStart={() => beginProjectDrag(project.id, section)}
          onMenu={() => {
            setProjectOrganizationMenuOpen(false);
            setProjectCreateMenuOpen(false);
            setProjectMenuOpen((current) => current === `${section}:${project.id}` ? undefined : `${section}:${project.id}`);
          }}
          onNewTask={() => { setProjectMenuOpen(undefined); onNewTask(project.id); }}
          onNewIsolatedTask={() => { setProjectMenuOpen(undefined); onNewTask(project.id, "worktree"); }}
          onImportSession={() => { setProjectMenuOpen(undefined); onImportSession(project.id); }}
          onOpenTerminal={() => { setProjectMenuOpen(undefined); onOpenTerminalProject(project.id); }}
          onPin={() => { setProjectMenuOpen(undefined); reflow.arm(); onProjectPinned(project.id, !project.pinned); }}
          onRefresh={() => { setProjectMenuOpen(undefined); onRefreshProject(project.id); }}
          onRemove={() => { setProjectMenuOpen(undefined); onRemoveProject(project.id); }}
          onRename={() => { setProjectMenuOpen(undefined); onRenameProject(project.id); }}
          onReveal={() => { setProjectMenuOpen(undefined); onRevealProject(project.id); }}
          onSelect={selectOrToggleProject}
          project={project}
          selected={project.id === activeProjectId && !selectedSessionId}
          sessionCount={sessionCountLabel(countRootSessions(projectSessions), canLoadRoots)}
          sessionsExpanded={expanded}
        />
        <Collapse className="biny-project-sessions" open={expanded}>
          <ProjectSessions
            actions={rowActions}
            limit={PROJECT_SESSION_COLLAPSE_LIMIT}
            onSelectSession={onSelectSession}
            onSessionContextMenu={openSessionContextMenu}
            projectId={project.id}
            selectedSessionId={selectedSessionId}
            sessions={projectSessions}
            rootPage={rootPage}
            canLoadRoots={canLoadRoots}
            onLoadRoots={() => { void loadProjectSessions(project.id); }}
            expandedSessionIds={expandedSessionIds}
            loadingSessionIds={loadingSessionIds}
            sessionNextCursors={sessionNextCursors}
            onToggleSession={toggleSession}
            onLoadMoreSessionChildren={loadMoreSessionChildren}
          />
        </Collapse>
      </div>
    );
  };

  return (
    <>
      {!contentVisible ? <div aria-hidden="true" className="biny-sidebar-peek-trigger" {...peekTriggerHandlers} /> : null}
      <aside
        aria-label="主导航"
        aria-hidden={contentVisible ? undefined : true}
        className={`biny-sidebar${contentVisible ? "" : " is-hidden"}${compact ? " is-compact" : ""}${layout.resizing ? " is-resizing" : ""}${peekOpen ? ` is-peek-overlay is-peek-${layout.transition === "peek-closing" ? "closing" : layout.transition === "pinning" ? "pinning" : "peeking"}` : ""}`}
        ref={peekOpen ? peekDrawerRef : undefined}
        onPointerEnter={peekOpen ? peekDrawerHandlers.onPointerEnter : undefined}
        onPointerLeave={peekOpen ? peekDrawerHandlers.onPointerLeave : undefined}
        onPointerMove={peekOpen ? peekDrawerHandlers.onPointerMove : undefined}
        onPointerDown={peekOpen ? peekDrawerHandlers.onPointerDown : undefined}
        onPointerUp={peekOpen ? peekDrawerHandlers.onPointerUp : undefined}
      >
        <div className="biny-sidebar-card">
          <div aria-hidden="true" className="biny-sidebar-topbar-spacer" />

      {selection ? <div className="biny-session-selection-bar" role="toolbar" aria-label="会话多选">
        <span>已选 {selectedRows.length} 项</span>
        <button className="is-danger" disabled={!selectedRows.length} onClick={() => { void deleteRows(selectedRows, true); }} type="button"><Icon name="trash" size={14} />删除</button>
        <button aria-label="退出多选" onClick={() => setSelection(undefined)} type="button"><Icon name="close" size={14} /></button>
      </div> : null}
      {deletionError ? <div className="biny-session-delete-error" role="alert">{deletionError}</div> : null}
      <div className="biny-sidebar-body">
        <div className="biny-sidebar-scroll" ref={scrollRef}>
          {compact ? (
            <button aria-current={personalActive ? "page" : undefined} aria-label="Biny" className={`biny-sidebar-settings-item biny-sidebar-personal${personalActive ? " is-active" : ""}`} onClick={onOpenPersonal} title="Biny" type="button">
              <AppIcon className="biny-sidebar-personal-avatar" size={18} />
            </button>
          ) : (
            <PersonalMascot active={personalActive} visible={contentVisible} onOpen={onOpenPersonal} />
          )}
          {showPinnedSection ? (
            <SidebarSection expanded={expandedSections.pinned} label="置顶" onToggle={() => toggleSection("pinned")}>
              <SessionList
                actions={rowActions}
                onSelectSession={onSelectSession}
                onSessionContextMenu={openSessionContextMenu}
                    selectedSessionId={selectedSessionId}
                sessions={pinnedSessions}
                flat
                expandedSessionIds={expandedSessionIds}
                loadingSessionIds={loadingSessionIds}
                sessionNextCursors={sessionNextCursors}
                onToggleSession={toggleSession}
                onLoadMoreSessionChildren={loadMoreSessionChildren}
              />
              {pinnedProjects.map((project) => renderProject(project, "pinned"))}
            </SidebarSection>
          ) : null}

          <SidebarSection
            actions={(
              <div className="biny-sidebar-section-actions biny-sidebar-menu-anchor">
                <button
                  ref={projectOrganizationButtonRef}
                  aria-expanded={projectOrganizationMenuOpen}
                  aria-haspopup="menu"
                  aria-label="项目排序"
                  className="biny-sidebar-section-action"
                  onClick={() => {
                    setProjectMenuOpen(undefined);
                    setProjectCreateMenuOpen(false);
                    setProjectOrganizationMenuOpen((current) => !current);
                  }}
                  title="项目排序"
                  type="button"
                >
                  <Icon name="more" size={14} />
                </button>
                <button
                  ref={projectCreateButtonRef}
                  aria-expanded={projectCreateMenuOpen}
                  aria-haspopup="menu"
                  aria-label="添加项目"
                  className="biny-sidebar-section-action"
                  onClick={() => {
                    setProjectMenuOpen(undefined);
                    setProjectOrganizationMenuOpen(false);
                    setProjectCreateMenuOpen((current) => !current);
                  }}
                  title="添加项目"
                  type="button"
                >
                  <Icon name="add" size={14} />
                </button>
                <SidebarOrganizationMenu
                  anchorRef={projectOrganizationButtonRef}
                  onSortChange={(value) => { if (value !== projectSort) reflow.arm(); updateProjectSort(value); setProjectOrganizationMenuOpen(false); }}
                  open={projectOrganizationMenuOpen}
                  sort={projectSort}
                />
                <SidebarCreationMenu
                  anchorRef={projectCreateButtonRef}
                  onCreateEmptyProject={() => { setProjectCreateMenuOpen(false); onCreateEmptyProject(); }}
                  onOpenProject={() => { setProjectCreateMenuOpen(false); onOpenProject(); }}
                  onOpenRemoteProject={() => { setProjectCreateMenuOpen(false); onOpenRemoteProject(); }}
                  open={projectCreateMenuOpen}
                />
              </div>
            )}
            expanded={expandedSections.projects}
            icon="folder"
            label="项目"
            onToggle={() => toggleSection("projects")}
          >
            {unpinnedProjects.map((project) => renderProject(project, "projects"))}
            {!projects.length
              ? <div className="biny-sidebar-empty-row">暂无项目，点击 + 添加</div>
              : !unpinnedProjects.length
                ? <div className="biny-sidebar-empty-row">所有项目已置顶</div>
                : null}
          </SidebarSection>

          {dialogueSessions.length > 0 ? <SidebarSection expanded={expandedSections.dialogue} icon="message" label="对话" onToggle={() => toggleSection("dialogue")}>
            <CollapsibleSessionList
              actions={rowActions}
              limit={DIALOGUE_SESSION_COLLAPSE_LIMIT}
              onSelectSession={onSelectSession}
              onSessionContextMenu={openSessionContextMenu}
                selectedSessionId={selectedSessionId}
              sessions={dialogueSessions}
              expandedSessionIds={expandedSessionIds}
              loadingSessionIds={loadingSessionIds}
              sessionNextCursors={sessionNextCursors}
              onToggleSession={toggleSession}
              onLoadMoreSessionChildren={loadMoreSessionChildren}
            />
          </SidebarSection> : null}
        </div>
      </div>

      <div className="biny-sidebar-footer">
        <button aria-label="设置" className="biny-sidebar-settings-item" disabled={!onSettings} onClick={() => onSettings?.()} title="设置" type="button">
          <Icon name="settings" size={16} />
          <span>设置</span>
        </button>
      </div>
      </div>
      {resizable ? <SidebarResizer width={layout.contentWidth} {...resizeHandlers} /> : null}
      </aside>
      <SessionContextMenu
        isMain={sessionMenu !== undefined && personalMain?.projectId === sessionMenu.session.projectId && personalMain.sessionId === sessionMenu.session.id}
        onSelectMode={() => {
          if (sessionMenu) setSelection(new Set([sessionKey(sessionMenu.session)]));
          setSessionMenuVisible(false);
        }}
        menu={sessionMenu}
        onAction={(action) => {
          setSessionMenuVisible(false);
          if (!sessionMenu) return;
          if (action === "delete") void deleteRows(selection?.has(sessionKey(sessionMenu.session)) ? selectedRows : [sessionMenu.session], true);
          else {
            if (action === "pin" || action === "unpin") reflow.arm();
            onSessionAction(sessionMenu.session, action);
          }
        }}
        open={sessionMenuVisible}
      />
      <SidebarChrome
        collapsed={!contentVisible}
        floating
        onNewTask={createTask}
        onSearch={onSearch}
        onToggle={onToggleSidebar}
      />
    </>
  );
});

function SidebarChrome({ collapsed, floating = false, onNewTask, onSearch, onToggle }: { collapsed: boolean; floating?: boolean; onNewTask(): void; onSearch(): void; onToggle(): void }): React.JSX.Element {
  return (
    <>
      <div className={`biny-sidebar-topbar${floating ? " biny-sidebar-topbar-floating" : ""}`}>
        <div className={floating ? "biny-sidebar-topbar-hit-layer" : undefined}>
          <button
            aria-expanded={!collapsed}
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            className="biny-chrome-button"
            onClick={onToggle}
            title={collapsed ? "展开侧栏" : "收起侧栏"}
            type="button"
          >
            <Icon name="sidebar" size={16} />
          </button>
          <button
            aria-label="搜索"
            className="biny-chrome-button"
            onClick={onSearch}
            title="搜索"
            type="button"
          >
            <Icon name="search" size={16} />
          </button>
          <button
            aria-label="新建任务"
            className="biny-chrome-button"
            onClick={onNewTask}
            title="新建任务"
            type="button"
          >
            <Icon name="compose" size={16} />
          </button>
        </div>
      </div>
    </>
  );
}

function SidebarResizer({ width, onResizeStart, onWidthChange, onResizeEnd }: { width: number } & SidebarResizeHandlers): React.JSX.Element {
  const finishResize = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => finishResize.current?.(), []);
  const resizeWithKeyboard = (direction: -1 | 1): void => {
    const next = clampSidebarWidth(width + direction * 16);
    onWidthChange(next);
    onResizeEnd(next);
  };
  const startResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    finishResize.current?.();
    const target = event.currentTarget;
    const pointerId = event.pointerId;
    target.setPointerCapture(pointerId);
    onResizeStart();
    const root = target.closest<HTMLElement>(".biny-root");
    const startX = event.clientX;
    const startWidth = width;
    let currentWidth = startWidth;
    let frame = 0;
    let active = true;
    const move = (moveEvent: PointerEvent): void => {
      if (!active || moveEvent.pointerId !== pointerId) return;
      currentWidth = clampSidebarWidth(startWidth + moveEvent.clientX - startX);
      root?.style.setProperty("--biny-sidebar-content-width", `${currentWidth}px`);
      root?.style.setProperty("--biny-sidebar-visual-width", `${currentWidth}px`);
      frame ||= window.requestAnimationFrame(() => { frame = 0; onWidthChange(currentWidth); });
    };
    const stop = (endEvent?: PointerEvent): void => {
      if (!active || (endEvent && endEvent.pointerId !== pointerId)) return;
      active = false;
      if (frame) { window.cancelAnimationFrame(frame); frame = 0; onWidthChange(currentWidth); }
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      target.removeEventListener("lostpointercapture", stop);
      finishResize.current = undefined;
      onResizeEnd(currentWidth);
    };
    finishResize.current = stop;
    target.addEventListener("lostpointercapture", stop);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };
  return (
    <div
      aria-label="调整侧栏宽度"
      aria-orientation="vertical"
      aria-valuemax={MAX_SIDEBAR_WIDTH}
      aria-valuemin={MIN_SIDEBAR_WIDTH}
      aria-valuenow={Math.round(width)}
      className="biny-sidebar-resizer"
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") { event.preventDefault(); resizeWithKeyboard(-1); }
        if (event.key === "ArrowRight") { event.preventDefault(); resizeWithKeyboard(1); }
      }}
      onPointerDown={startResize}
      role="separator"
      tabIndex={0}
    />
  );
}

function SidebarSection({ label, icon, expanded, actions, onToggle, children }: { label: string; icon?: IconName; expanded: boolean; actions?: React.ReactNode; onToggle(): void; children: React.ReactNode }): React.JSX.Element {
  return (
    <section aria-label={label} className={`biny-sidebar-section${expanded ? " is-expanded" : ""}${icon ? " has-compact-icon" : ""}`}>
      <div className="biny-sidebar-section-header" data-reflow-key={`section:${label}`}>
        <button aria-expanded={expanded} aria-label={label} className="biny-sidebar-section-trigger" onClick={onToggle} type="button">
          {icon ? <span aria-hidden="true" className="biny-sidebar-section-icon"><Icon name={icon} size={16} /></span> : null}
          <span className="biny-sidebar-section-label">{label}</span>
          <span className="biny-sidebar-section-chevron"><Icon name="chevron" size={14} /></span>
        </button>
        {actions}
      </div>
      <div className="biny-sidebar-section-content"><div>{children}</div></div>
    </section>
  );
}

function ProjectSessions({ actions, projectId, sessions, selectedSessionId, onSelectSession, onSessionContextMenu, flat = false, limit = PROJECT_SESSION_COLLAPSE_LIMIT, expandedSessionIds, loadingSessionIds, sessionNextCursors, onToggleSession, onLoadMoreSessionChildren, rootPage, canLoadRoots, onLoadRoots }: { rootPage?: SessionRootPageState; canLoadRoots?: boolean; onLoadRoots?(): void; actions: SessionRowActions; projectId: string; sessions: DesktopSessionSummary[]; selectedSessionId?: string; onSelectSession(projectId: string, sessionId: string): void; onSessionContextMenu(session: DesktopSessionSummary, point: { x: number; y: number }): void; flat?: boolean; limit?: number; expandedSessionIds: Set<string>; loadingSessionIds: Set<string>; sessionNextCursors: Map<string, string>; onToggleSession(session: DesktopSessionSummary): void; onLoadMoreSessionChildren(session: DesktopSessionSummary): void }): React.JSX.Element | null {
  if (!sessions.length && !canLoadRoots) return <div className="biny-sidebar-empty-row biny-sidebar-project-empty">没有聊天</div>;
  return (
    <CollapsibleSessionList
      actions={actions}
      limit={limit}
      rootPage={rootPage}
      canLoadRoots={canLoadRoots}
      onLoadRoots={onLoadRoots}
      flat={flat}
      onSelectSession={onSelectSession}
      onSessionContextMenu={onSessionContextMenu}
      projectId={projectId}
      selectedSessionId={selectedSessionId}
      sessions={sessions}
      expandedSessionIds={expandedSessionIds}
      loadingSessionIds={loadingSessionIds}
      sessionNextCursors={sessionNextCursors}
      onToggleSession={onToggleSession}
      onLoadMoreSessionChildren={onLoadMoreSessionChildren}
    />
  );
}

interface SessionListProps {
  actions: SessionRowActions;
  flat?: boolean;
  /** 只渲染前 N 个根会话（含其子树）；省略时全部渲染。 */
  rootLimit?: number;
  projectId?: string;
  sessions: DesktopSessionSummary[];
  selectedSessionId?: string;
  onSelectSession(projectId: string, sessionId: string): void;
  onSessionContextMenu(session: DesktopSessionSummary, point: { x: number; y: number }): void;
  expandedSessionIds: Set<string>;
  loadingSessionIds: Set<string>;
  sessionNextCursors: Map<string, string>;
  onToggleSession(session: DesktopSessionSummary): void;
  onLoadMoreSessionChildren(session: DesktopSessionSummary): void;
}

function CollapsibleSessionList({ limit, rootPage, canLoadRoots, onLoadRoots, ...props }: SessionListProps & { limit: number; rootPage?: SessionRootPageState; canLoadRoots?: boolean; onLoadRoots?(): void }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  // 折叠按根会话计数：已展开的子会话跟随父行显示，不占用折叠名额。
  const rootCount = useMemo(() => countRootSessions(props.sessions), [props.sessions]);
  const shouldCollapse = rootCount > limit;
  useEffect(() => {
    if (!shouldCollapse) setExpanded(false);
  }, [shouldCollapse]);
  return (
    <>
      <SessionList {...props} rootLimit={expanded ? undefined : limit} />
      {(expanded || !shouldCollapse) && canLoadRoots ? <>
        {rootPage?.error ? <div className="biny-sidebar-empty-row" role="alert">{rootPage.error}</div> : null}
        <button aria-busy={rootPage?.loading} className="biny-sidebar-session-expand" data-reflow-key={`older:${props.projectId ?? "dialogue"}`} disabled={rootPage?.loading} onClick={onLoadRoots} type="button">
          加载更早会话
        </button>
      </> : null}
      {shouldCollapse ? (
        <button aria-expanded={expanded} className="biny-sidebar-session-expand" data-reflow-key={`more:${props.projectId ?? "dialogue"}`} onClick={() => setExpanded((current) => !current)} type="button">
          <Icon name="chevron" size={12} />
          <span>{expanded ? "收起" : `显示全部 · 还有 ${sessionCountLabel(rootCount - limit, Boolean(canLoadRoots))} 条`}</span>
        </button>
      ) : null}
    </>
  );
}

function SessionList({ actions, flat = false, rootLimit, projectId, sessions, selectedSessionId, onSelectSession, onSessionContextMenu, expandedSessionIds, loadingSessionIds, sessionNextCursors, onToggleSession, onLoadMoreSessionChildren }: SessionListProps): React.JSX.Element {
  const byParent = useMemo(() => {
    const byParent = new Map<string | undefined, DesktopSessionSummary[]>();
    const ids = new Set(sessions.map((session) => session.id));
    for (const session of sessions) {
      const parent = !flat && session.parentSessionId && ids.has(session.parentSessionId) ? session.parentSessionId : undefined;
      const siblings = byParent.get(parent) ?? [];
      siblings.push(session);
      byParent.set(parent, siblings);
    }
    return byParent;
  }, [sessions, flat]);
  const rows = useMemo(() => {
    let dateFormatter: Intl.DateTimeFormat | undefined;
    const formatUpdatedAt = (value: string): string => sidebarSessionUpdatedAt(value,
      dateFormatter ??= new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }));
    const renderNode = (session: DesktopSessionSummary, ancestors: Set<string>): React.JSX.Element[] => {
      if (ancestors.has(session.id)) return [];
      const nextAncestors = new Set(ancestors).add(session.id);
      const expandable = !flat && Boolean(session.hasChildren);
      const expanded = expandable && expandedSessionIds.has(sessionKey(session));
      const loading = expandable && loadingSessionIds.has(sessionKey(session));
      const children = (byParent.get(session.id) ?? []).flatMap((child) => renderNode(child, nextAncestors));
      const nextCursor = sessionNextCursors.get(sessionKey(session));
      return [
        <SessionTreeRow
          formatUpdatedAt={formatUpdatedAt}
          actions={actions}
          expandable={expandable}
          expanded={expanded}
          pinnedCopy={flat}
          key={`${session.projectId}:${session.id}`}
          loading={loading}
          onContextMenu={onSessionContextMenu}
          onSelect={onSelectSession}
          onToggle={onToggleSession}
          projectId={projectId}
          selected={session.id === selectedSessionId}
          session={session}
        />,
        ...(expandable ? [
          <Collapse className="biny-sidebar-session-children" key={`${session.projectId}:${session.id}:tree`} open={expanded}>
            {children}
            {nextCursor ? (
              <button className="biny-sidebar-session-expand" onClick={() => onLoadMoreSessionChildren(session)} type="button">
                显示更多
              </button>
            ) : null}
          </Collapse>
        ] : [])
      ];
    };
    return (byParent.get(undefined) ?? []).slice(0, rootLimit).flatMap((session) => renderNode(session, new Set()));
  }, [actions, byParent, flat, rootLimit, projectId, selectedSessionId, onSelectSession, onSessionContextMenu, expandedSessionIds, loadingSessionIds, sessionNextCursors, onToggleSession, onLoadMoreSessionChildren]);
  return (
    <div className={`biny-sidebar-session-list${projectId ? " is-indented" : ""}`}>
      {rows}
    </div>
  );
}

// 会话行。悬停只提亮文字，不绘制行背景。
const SessionTreeRow = memo(function SessionTreeRow({
  formatUpdatedAt,
  actions,
  expandable,
  expanded,
  loading,
  pinnedCopy,
  projectId,
  selected,
  session,
  onContextMenu,
  onSelect,
  onToggle
}: {
  formatUpdatedAt(value: string): string;
  actions: SessionRowActions;
  expandable: boolean;
  expanded: boolean;
  loading: boolean;
  /** 置顶区里的快捷入口；会话本身仍在项目树中，置顶时从那一行移入。 */
  pinnedCopy: boolean;
  projectId: string | undefined;
  selected: boolean;
  session: DesktopSessionSummary;
  onContextMenu(session: DesktopSessionSummary, point: { x: number; y: number }): void;
  onSelect(projectId: string, sessionId: string): void;
  onToggle(session: DesktopSessionSummary): void;
}): React.JSX.Element {
  const deleting = actions.deletions.get(sessionKey(session));
  const multiSelected = actions.selection?.has(sessionKey(session));
  const running = isSessionRunning(session);
  const title = session.title || session.firstUserMessage || "新对话";
  const meta = running ? undefined : sidebarSessionMeta(session);
  const metaTitle = meta ? formatUpdatedAt(session.updatedAt) : undefined;
  const worktree = session.isolation === "worktree";
  const accessibleLabel = worktree
    ? [title, "Git 工作树", metaTitle].filter((value): value is string => Boolean(value)).join(" · ")
    : undefined;
  return (
    <div inert={Boolean(deleting)} aria-busy={deleting ? true : undefined} className={`biny-sidebar-session-tree-row${selected && !actions.selection ? " is-selected" : ""}${multiSelected ? " is-multi-selected" : ""}${deleting?.phase === "exiting" ? " is-removing" : ""}`} data-reflow-key={`${pinnedCopy ? "pin" : "row"}:${sessionKey(session)}`} data-reflow-source={pinnedCopy ? `row:${sessionKey(session)}` : undefined} data-worktree={worktree ? "true" : undefined}>
      <button
        aria-expanded={expandable ? expanded : undefined}
        aria-label={expandable ? (expanded ? "收起子会话" : "展开子会话") : undefined}
        className={`biny-sidebar-session-toggle${expandable ? "" : " is-empty"}`}
        disabled={!expandable || loading}
        onClick={() => onToggle(session)}
        type="button"
      >
        {loading ? "…" : expandable ? <Icon name="chevron" size={12} /> : null}
      </button>
      {actions.selection ? <input type="checkbox" aria-label={`选择 ${title}`} checked={Boolean(multiSelected)} onChange={() => actions.toggle(session)} /> : null}
      <div className={`biny-sidebar-session-entry${selected ? " is-selected" : ""}${session.archived ? " is-archived" : ""}`}>
        <button
          aria-current={selected && !actions.selection ? "page" : undefined}
          aria-label={accessibleLabel}
          className="biny-sidebar-session-item"
          onClick={() => actions.selection ? actions.toggle(session) : onSelect(projectId ?? session.projectId, session.id)}
          onContextMenu={(event) => {
            event.preventDefault();
            onContextMenu(session, { x: event.clientX, y: event.clientY });
          }}
          title={session.title}
          type="button"
        >
          <span className="biny-sidebar-session-line">
            {session.pinned ? <span aria-hidden="true" className="biny-sidebar-session-pin"><Icon name="pin" size={12} /></span> : session.unread ? <span aria-label="未读" className="biny-sidebar-session-unread" /> : null}
            <span className="biny-sidebar-session-title">{title}</span>
            {running ? <WorkingIndicator waiting={session.status === "waiting_permission"} /> : meta && metaTitle ? <span aria-label={`上次活动：${metaTitle}`} className="biny-sidebar-session-meta" title={metaTitle}>{meta}</span> : null}
          </span>
        </button>
      </div>
      {!actions.selection && !running ? <SessionDeleteButton title={title} onDelete={() => actions.delete(session)} /> : null}
    </div>
  );
});

const ProjectRow = memo(function ProjectRow({
  project,
  selected,
  sessionCount,
  sessionsExpanded,
  dragActive,
  menuOpen,
  onSelect,
  onMenu,
  onNewTask,
  onNewIsolatedTask,
  onImportSession,
  onPin,
  onRefresh,
  onReveal,
  onOpenTerminal,
  onRename,
  onRemove,
  onDragStart,
  onDragEnd,
  onDragCancel
}: {
  project: DesktopProject;
  selected: boolean;
  /** 已加载的根会话数；还有未加载分页时带 "+"。 */
  sessionCount: string | undefined;
  sessionsExpanded: boolean;
  dragActive: boolean;
  menuOpen: boolean;
  onSelect(projectId: string): void;
  onMenu(): void;
  onNewTask(): void;
  onNewIsolatedTask(): void;
  onImportSession(): void;
  onPin(): void;
  onRefresh(): void;
  onReveal(): void;
  onOpenTerminal(): void;
  onRename(): void;
  onRemove(): void;
  onDragStart(): void;
  onDragEnd(): void;
  onDragCancel(): void;
}): React.JSX.Element {
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const suppressClickRef = useRef(false);
  return (
    <div
      className={`biny-project-row-wrap${selected ? " is-active" : ""}${dragActive ? " is-drag-active" : ""}`}
      data-reflow-key={`project:${project.id}`}
      draggable
      onDragEnd={(event) => {
        event.preventDefault();
        suppressClickRef.current = true;
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);
        onDragEnd();
      }}
      onDragStart={(event) => {
        if (event.target instanceof Element && event.target.closest(".biny-project-row-actions")) {
          event.preventDefault();
          return;
        }
        suppressClickRef.current = true;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", project.id);
        onDragStart();
      }}
      onKeyDown={(event) => { if (event.key === "Escape" && dragActive) onDragCancel(); }}
    >
      <div
        aria-expanded={sessionsExpanded}
        className={`biny-project-row${selected ? " is-active" : ""}`}
        onClick={() => { if (!suppressClickRef.current) onSelect(project.id); }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          onSelect(project.id);
        }}
        title={project.path}
        role="button"
        tabIndex={0}
      >
        {project.iconDataUrl ? <img alt="" className="biny-project-row-icon" src={project.iconDataUrl} />
          : <Icon name={sessionsExpanded ? "folder-open" : "folder"} size={16} />}
        <span className="biny-project-row-label">{project.name}</span>
        <span aria-hidden="true" className="biny-project-row-chevron"><Icon name="chevron" size={12} /></span>
        {project.missing ? <span className="biny-project-status is-failed" title="路径不可用" /> : null}
        {sessionCount ? <span aria-label={`${sessionCount} 个会话`} className="biny-project-row-count">{sessionCount}</span> : null}
      </div>
      <div className={`biny-project-row-actions${menuOpen ? " is-open" : ""} biny-sidebar-menu-anchor`}>
        <button aria-label={`新建任务 ${project.name}`} className="biny-project-row-action" onClick={onNewTask} title="新建任务" type="button"><Icon name="compose" size={14} /></button>
        <button ref={menuButtonRef} aria-expanded={menuOpen} aria-haspopup="menu" aria-label={`${project.name} 项目操作`} className="biny-project-row-action" onClick={onMenu} title="项目操作" type="button"><Icon name="more" size={14} /></button>
        <ProjectMenu anchorRef={menuButtonRef} onNewIsolatedTask={onNewIsolatedTask} onImportSession={onImportSession} onOpenTerminal={onOpenTerminal} onPin={onPin} onRefresh={onRefresh} onRemove={onRemove} onRename={onRename} onReveal={onReveal} open={menuOpen} project={project} />
      </div>
    </div>
  );
});

function ProjectMenu({ anchorRef, project, open, onNewIsolatedTask, onPin, onRefresh, onReveal, onOpenTerminal, onRename, onRemove, onImportSession }: { anchorRef: FloatingMenuAnchor; project: DesktopProject; open: boolean; onNewIsolatedTask(): void; onPin(): void; onRefresh(): void; onReveal(): void; onOpenTerminal(): void; onRename(): void; onRemove(): void; onImportSession(): void }): React.JSX.Element {
  const isMac = typeof document !== "undefined"
    ? (document.documentElement.dataset.platform ? document.documentElement.dataset.platform === "darwin" : typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent))
    : true;
  return (
    <FloatingSidebarMenu anchorRef={anchorRef} ariaLabel="项目操作菜单" open={open}>
      <button disabled={project.missing} onClick={onNewIsolatedTask} role="menuitem" title="在独立 Git 工作树中修改文件" type="button"><Icon name="compose" size={16} /><span>新建隔离任务</span></button>
      <button onClick={onPin} role="menuitem" type="button"><Icon name="pin" size={16} /><span>{project.pinned ? "取消置顶项目" : "置顶项目"}</span></button>
      <button onClick={onImportSession} role="menuitem" type="button"><Icon name="download" size={16} /><span>导入会话…</span></button>
      <button onClick={onRefresh} role="menuitem" type="button"><Icon name="refresh" size={16} /><span>刷新项目状态</span></button>
      <button onClick={onReveal} role="menuitem" type="button"><Icon name="external" size={16} /><span>{isMac ? "在 Finder 中显示" : "在文件管理器中显示"}</span></button>
      <button onClick={onOpenTerminal} role="menuitem" type="button"><Icon name="terminal" size={16} /><span>在终端中打开</span></button>
      <button onClick={onRename} role="menuitem" type="button"><Icon name="edit" size={16} /><span>重命名项目</span></button>
      <div className="biny-sidebar-menu-separator" />
      <button className="is-danger" onClick={onRemove} role="menuitem" title="仅从侧栏移除，不会删除本地文件" type="button"><Icon name="trash" size={16} /><span>移除项目</span></button>
    </FloatingSidebarMenu>
  );
}

/** 会话右键菜单：替代原先由主进程弹出的原生菜单，样式与侧栏其余菜单保持一致。 */
function SessionContextMenu({ isMain, menu, onAction, onSelectMode, open }: { isMain: boolean; onSelectMode(): void; menu?: { session: DesktopSessionSummary; point: { x: number; y: number } }; onAction(action: DesktopSessionMenuAction): void; open: boolean }): React.JSX.Element | null {
  if (!menu) return null;
  const { session } = menu;
  const running = isSessionRunning(session);
  return (
    <FloatingSidebarMenu ariaLabel="会话操作菜单" className="is-session" open={open} point={menu.point}>
      <button onClick={() => onAction("rename")} role="menuitem" type="button"><Icon name="edit" size={16} /><span>重命名</span></button>
      <CopyButton key={`${session.id}:${open}`} value={session.id} label="复制会话 ID" role="menuitem" className="" size={15} showLabel />
      <button onClick={() => onAction(session.pinned ? "unpin" : "pin")} role="menuitem" type="button"><Icon name="pin" size={16} /><span>{session.pinned ? "取消置顶" : "置顶"}</span></button>
      <button onClick={() => onAction(session.archived ? "unarchive" : "archive")} role="menuitem" type="button"><Icon name="archive" size={16} /><span>{session.archived ? "取消归档" : "归档"}</span></button>
      <button disabled={isMain} onClick={() => onAction("set-main")} role="menuitem" type="button"><Icon name="message" size={16} /><span>{isMain ? "已是主对话" : "设为主对话"}</span></button>
      <button onClick={onSelectMode} role="menuitem" type="button"><Icon name="check" size={16} /><span>多选</span></button>
      <button className="is-danger" disabled={running} onClick={() => onAction("delete")} role="menuitem" title={running ? "任务运行中，请先停止后再删除" : undefined} type="button"><Icon name="trash" size={16} /><span>删除</span></button>
    </FloatingSidebarMenu>
  );
}

function SidebarOrganizationMenu({ anchorRef, open, sort, onSortChange }: { anchorRef: FloatingMenuAnchor; open: boolean; sort: ProjectSort; onSortChange(value: ProjectSort): void }): React.JSX.Element {
  return (
    <FloatingSidebarMenu anchorRef={anchorRef} ariaLabel="项目排序菜单" className="is-narrow" open={open}>
      <div className="biny-sidebar-menu-heading">排序方式</div>
      {([
        ["recent", "最近打开"],
        ["manual", "手动排序"]
      ] as const).map(([value, label]) => (
        <button aria-checked={sort === value} key={value} onClick={() => onSortChange(value)} role="menuitemradio" type="button">
          <span className="biny-sidebar-menu-check">{sort === value ? <Icon name="check" size={14} /> : null}</span>
          <span>{label}</span>
        </button>
      ))}
    </FloatingSidebarMenu>
  );
}

function SidebarCreationMenu({ anchorRef, open, onCreateEmptyProject, onOpenProject, onOpenRemoteProject }: { anchorRef: FloatingMenuAnchor; open: boolean; onCreateEmptyProject(): void; onOpenProject(): void; onOpenRemoteProject(): void }): React.JSX.Element {
  return (
    <FloatingSidebarMenu anchorRef={anchorRef} ariaLabel="添加项目菜单" open={open}>
      <button onClick={onCreateEmptyProject} role="menuitem" type="button"><Icon name="add" size={16} /><span>新建空项目</span></button>
      <button onClick={onOpenProject} role="menuitem" type="button"><Icon name="folder" size={16} /><span>使用现有文件夹</span></button>
      <button onClick={onOpenRemoteProject} role="menuitem" type="button"><Icon name="globe" size={16} /><span>远程主机上的文件夹</span></button>
    </FloatingSidebarMenu>
  );
}

function FloatingSidebarMenu({ anchorRef, ariaLabel, className = "", children, open, point }: { anchorRef?: FloatingMenuAnchor; ariaLabel: string; className?: string; children: React.ReactNode; open: boolean; point?: { x: number; y: number } }): React.JSX.Element | null {
  const presence = useClosingPresence(open);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; origin: "top-left" | "bottom-left" }>();
  const positioned = Boolean(position);

  useEffect(() => {
    if (!open || !presence.present || !positioned) return;
    const surface = surfaceRef.current;
    const previousFocus = anchorRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
    surface?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled):not([aria-disabled="true"])')?.focus({ preventScroll: true });
    return () => {
      if ((surface?.contains(document.activeElement) || document.activeElement === document.body) && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [anchorRef, open, positioned, presence.present]);

  useLayoutEffect(() => {
    if (!presence.present) return;
    let frame: number | undefined;
    const updatePosition = (): void => {
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        const anchor = anchorRef?.current;
        const surface = surfaceRef.current;
        if (!anchor && !point) return;
        if (!surface) return;
        const rect = point
          ? { left: point.x, right: point.x, top: point.y, bottom: point.y }
          : anchor!.getBoundingClientRect();
        const width = surface.offsetWidth || (className === "is-narrow" ? 166 : 238);
        const height = surface.offsetHeight;
        const viewportPadding = 8;
        const gap = 6;
        const roomBelow = window.innerHeight - rect.bottom - gap;
        const roomAbove = rect.top - gap;
        const placeAbove = roomBelow < height && roomAbove > roomBelow;
        const left = Math.min(Math.max(viewportPadding, rect.left), Math.max(viewportPadding, window.innerWidth - width - viewportPadding));
        const top = placeAbove
          ? Math.max(viewportPadding, rect.top - height - gap)
          : Math.min(rect.bottom + gap, Math.max(viewportPadding, window.innerHeight - height - viewportPadding));
        const origin = placeAbove ? "bottom-left" : "top-left";
        setPosition((current) => current?.left === left && current.top === top && current.origin === origin
          ? current
          : { left, top, origin });
      });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    document.addEventListener("scroll", updatePosition, true);
    const resizeObserver = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(updatePosition);
    if (anchorRef?.current) resizeObserver?.observe(anchorRef.current);
    if (surfaceRef.current) resizeObserver?.observe(surfaceRef.current);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", updatePosition);
      document.removeEventListener("scroll", updatePosition, true);
      resizeObserver?.disconnect();
    };
  }, [anchorRef, className, point, presence.present]);

  if (!presence.present) return null;
  return createPortal(
    <div aria-label={ariaLabel} className={`biny-sidebar-menu${className ? ` ${className}` : ""}`} data-menu-phase={presence.phase} data-origin={position?.origin ?? "top-left"} ref={surfaceRef} role="menu" inert={!open} onKeyDown={event => {
      if (event.nativeEvent.isComposing || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled):not([aria-disabled="true"])')];
      if (!items.length) return;
      event.preventDefault();
      event.stopPropagation();
      const current = items.indexOf(document.activeElement as HTMLElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : event.key === "ArrowDown" ? (current + 1) % items.length : current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
      items[next]?.focus();
    }} style={{ left: position?.left, top: position?.top, visibility: position ? "visible" : "hidden" }}>
      {children}
    </div>,
    document.body
  );
}

function sortProjects(projects: DesktopProject[], sort: ProjectSort): DesktopProject[] {
  const ordered = [...projects];
  if (sort === "manual") return ordered;
  return ordered.sort((left, right) => right.lastOpenedAt.localeCompare(left.lastOpenedAt) || left.name.localeCompare(right.name));
}

function reorderSectionProjectIds(fullIds: string[], sectionIds: string[], sourceId: string, targetId: string, placement: ProjectDragPlacement): string[] {
  const nextSection = sectionIds.filter((projectId) => projectId !== sourceId);
  const targetIndex = nextSection.indexOf(targetId);
  if (targetIndex < 0) return fullIds;
  nextSection.splice(placement === "after" ? targetIndex + 1 : targetIndex, 0, sourceId);
  const sectionMembers = new Set(sectionIds);
  let sectionIndex = 0;
  return fullIds.map((projectId) => sectionMembers.has(projectId) ? nextSection[sectionIndex++]! : projectId);
}

function isSessionRunning(session: DesktopSessionSummary): boolean {
  return session.status === "running" || session.status === "waiting_permission";
}

/** 会话右侧只保留紧凑相对时间（5m、2h、2d、3w、4mo、1y）；运行中时该位置由 WorkingIndicator 占据。悬停标题提供完整时间。 */
function sidebarSessionMeta(session: DesktopSessionSummary): string | undefined {
  const updatedAt = Date.parse(session.updatedAt);
  if (!Number.isFinite(updatedAt)) return undefined;
  const minutes = Math.floor(Math.max(0, Date.now() - updatedAt) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 30) return `${Math.floor(days / 7)}w`;
  if (days < 365) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}

/** 与 SessionList 的根判定一致：父会话不在当前列表中的会话按根行展示。 */
function countRootSessions(sessions: DesktopSessionSummary[]): number {
  const ids = new Set(sessions.map((session) => session.id));
  return sessions.filter((session) => !session.parentSessionId || !ids.has(session.parentSessionId)).length;
}

function sessionCountLabel(count: number, more: boolean): string | undefined {
  return count > 0 ? `${count}${more ? "+" : ""}` : undefined;
}

function sidebarSessionUpdatedAt(value: string, formatter: Intl.DateTimeFormat): string {
  const updatedAt = Date.parse(value);
  if (!Number.isFinite(updatedAt)) return "未知时间";
  return formatter.format(new Date(updatedAt));
}
