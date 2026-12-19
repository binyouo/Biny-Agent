/* eslint-disable react-refresh/only-export-components -- Inspector 请求状态与私有视图必须共享同一生命周期。 */
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DesktopWorkspaceDirectory, DesktopWorkspaceFilePreview } from "../../../../protocol.js";
import {
  clampFilePanelWidth,
  DEFAULT_FILE_PANEL_WIDTH,
  filePanelMaxWidth,
  MIN_FILE_PANEL_WIDTH
} from "../../../../filePanelSizing.js";
import type { TimelineTool } from "../../sessionTimeline.js";
import type { SessionFileChange } from "../../sessionChanges.js";
import { invalidateInlineImage } from "../../inlineImage.js";
import type { LocalReferenceResult } from "../../../../../session/localReferences.js";
import { WorkspaceBrowserPanel } from "./WorkspaceBrowserPanel.js";
import { WorkspaceCommitPanel } from "./WorkspaceCommitPanel.js";
import { WorkspaceReferencesPanel } from "./WorkspaceReferencesPanel.js";
import { WorkspaceRailButton } from "./WorkspaceRailButton.js";
import { Icon, type IconName } from "../Icon.js";
const TerminalView = lazy(() => import("../TerminalView.js").then(module => ({ default: module.TerminalView })));
import { FilePreviewPanel, type FileDirectoryState, type FilePreviewState } from "./FilePreviewPanel.js";
import { SessionChangesPanel } from "./SessionChangesPanel.js";
import { WorkspaceToolsPanel } from "./WorkspaceToolsPanel.js";
import type { SkillActivity } from "../../skillActivity.js";
import { RenderingPreviewPanel } from "./RenderingPreviewPanel.js";
import type { RenderingPreview } from "../RenderingPreviewContext.js";

interface UseWorkspaceInspectorOptions {
  changes: SessionFileChange[];
  tools: TimelineTool[];
  skills: SkillActivity[];
  filePanelResizing: boolean;
  filePanelWidth: number;
  sidebarFlowWidth?: number;
  projectId?: string;
  source: string;
  onFilePanelResizeEnd(width: number): void;
  onFilePanelResizeStart(): void;
  onFilePanelWidthChange(width: number): void;
  onListDirectory(path: string): Promise<DesktopWorkspaceDirectory>;
  onOpenFile(path: string): void;
  onOpenBrowser(): Promise<void>;
  onFixPreview(error: string): void;
  onAttachBrowserReference?(reference: LocalReferenceResult): void;
  onSwitchBranch(projectId: string, branch: string): Promise<void>;
  onReadFile(path: string): Promise<DesktopWorkspaceFilePreview>;
  onWarning(message: string): void;
}

interface FilePreviewReservation {
  current(): boolean;
  open(path: string): void;
  cancel(): void;
}
interface PendingFileReference extends FilePreviewReservation {
  request: number;
  projectId: string;
  source: string;
  transferred: boolean;
  path?: string;
}

type InspectorView = "files" | "changes" | "commit" | "terminal" | "browser" | "tools" | "references" | "rendering";

const inspectorViewMetadata: Record<InspectorView, { icon: IconName; label: string }> = {
  files: { icon: "list-tree", label: "文件" },
  changes: { icon: "file-diff", label: "变更" },
  commit: { icon: "commit", label: "提交" },
  terminal: { icon: "terminal", label: "终端" },
  browser: { icon: "globe", label: "浏览器" },
  tools: { icon: "wrench", label: "工具" },
  references: { icon: "search", label: "引用" },
  rendering: { icon: "chart", label: "预览" }
};

type RailAction = InspectorView | "browser";

const defaultInspectorViews = (Object.keys(inspectorViewMetadata) as InspectorView[]).filter(view => view !== "rendering");

export function useWorkspaceInspector({
  changes,
  tools,
  skills,
  filePanelResizing,
  filePanelWidth,
  sidebarFlowWidth = 0,
  projectId,
  source,
  onFilePanelResizeEnd,
  onFilePanelResizeStart,
  onFilePanelWidthChange,
  onListDirectory,
  onOpenFile,
  onOpenBrowser,
  onFixPreview,
  onAttachBrowserReference,
  onSwitchBranch,
  onReadFile,
  onWarning
}: UseWorkspaceInspectorOptions): {
  dock?: React.JSX.Element;
  rail?: React.JSX.Element;
  layout: {
    open: boolean;
    focused?: boolean;
    resizing: boolean;
    width: number;
  };
  filesOpen: boolean;
  terminalOpen: boolean;
  openFiles(): void;
  showBrowser(): void;
  previewFile(path: string): void;
  reserveFilePreview(target: { projectId: string; source: string }, isCurrent: () => boolean): FilePreviewReservation;
  previewReference(reference: Pick<LocalReferenceResult, "projectId" | "uri">): void;
  previewRendering(preview: RenderingPreview): void;
  toggleTerminal(): void;
} {
  const previewRequestRef = useRef(0);
  const pendingFileReferenceRef = useRef<PendingFileReference>(undefined);
  const currentPreviewFileRef = useRef<(path: string, refresh?: boolean, isCurrent?: () => boolean) => void>(undefined);
  const cancelFileReference = useCallback((): void => {
    if (!pendingFileReferenceRef.current) return;
    pendingFileReferenceRef.current = undefined;
    previewRequestRef.current += 1;
  }, []);
  useLayoutEffect(() => () => {
    cancelFileReference();
    previewRequestRef.current += 1;
    currentPreviewFileRef.current = undefined;
  }, [cancelFileReference]);
  const previewSelectionRef = useRef<{ source: string; projectId?: string; path: string; failed: boolean; pending: boolean; current(): boolean; change?: SessionFileChange } | undefined>(undefined);
  const directoryRequestIdRef = useRef(0);
  const directoryRequestRef = useRef(new Map<string, number>());
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const previousSource = useRef({ source, projectId });
  const renderingOpener = useRef<HTMLElement>(undefined);
  const [rendering, setRendering] = useState<{ scope: string; projectId: string; previews: RenderingPreview[]; activeId: string }>();
  const [renderingWidth, setRenderingWidth] = useState(RENDERING_DEFAULT_WIDTH);
  const [renderingResizing, setRenderingResizing] = useState(false);
  const [renderingExpanded, setRenderingExpanded] = useState(false);
  const currentProjectIdRef = useRef(projectId);
  useLayoutEffect(() => { currentProjectIdRef.current = projectId; }, [projectId]);
  const [visitedViews, setVisitedViews] = useState<Set<InspectorView>>(() => new Set());
  const [compactTabs, setCompactTabs] = useState(false);
  const tabStripRef = useRef<HTMLElement>(null);
  const tabMeasureRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  const availableWidth = Math.max(0, viewportWidth - sidebarFlowWidth);
  const [browserExpanded, setBrowserExpanded] = useState(false);
  const [inspectorView, setInspectorView] = useState<InspectorView>("files");
  const [autoHide, setAutoHide] = useState(false);
  const [railHover, setRailHover] = useState(false);
  const [railFocused, setRailFocused] = useState(false);
  const railPointerDown = useRef(false);
  const railHideTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const peekRail = (): void => {
    clearTimeout(railHideTimer.current);
    setRailHover(true);
  };
  const unpeekRail = (): void => {
    railPointerDown.current = false;
    clearTimeout(railHideTimer.current);
    railHideTimer.current = setTimeout(() => setRailHover(false), 350);
  };
  useEffect(() => () => clearTimeout(railHideTimer.current), []);
  const renderingView = inspectorView === "rendering";
  const focused = inspectorOpen && (renderingView ? renderingExpanded : browserExpanded && inspectorView === "browser");
  const panelMaxWidth = renderingView ? availableWidth : filePanelMaxWidth(viewportWidth, sidebarFlowWidth);
  const panelWidth = focused ? availableWidth : renderingView ? Math.min(renderingWidth, availableWidth) : clampFilePanelWidth(filePanelWidth, viewportWidth, sidebarFlowWidth);
  const [gitChangeCount, setGitChangeCount] = useState<number>();
  const [reference, setReference] = useState<Pick<LocalReferenceResult, "projectId" | "uri">>();
  const [preview, setPreview] = useState<FilePreviewState>();
  const [directoryStates, setDirectoryStates] = useState<Map<string, FileDirectoryState>>(() => new Map());
  const [expandedDirectories, setExpandedDirectories] = useState<Set<string>>(() => new Set());
  const changesRef = useRef(changes);
  changesRef.current = changes;
  const directoryStatesRef = useRef(directoryStates);
  directoryStatesRef.current = directoryStates;
  const effectiveOpen = inspectorOpen && Boolean(projectId);
  // 展开时先让宽度过渡起步，50ms 后再激活终端、Git 和浏览器面板，避免它们的首次读取挤进动画首帧；收起时立即停用。
  const [contentReady, setContentReady] = useState(effectiveOpen);
  useEffect(() => {
    const timer = setTimeout(() => setContentReady(effectiveOpen), effectiveOpen ? 50 : 0);
    return () => clearTimeout(timer);
  }, [effectiveOpen]);
  const contentActive = effectiveOpen && contentReady;
  useLayoutEffect(() => {
    clearTimeout(railHideTimer.current);
    railPointerDown.current = false;
    setRailHover(false);
    setRailFocused(false);
  }, [effectiveOpen, projectId, source]);
  const activePreview = preview?.source === source ? preview : undefined;
  const activeRendering = rendering?.scope === source && rendering.projectId === projectId ? rendering : undefined;
  const inspectorViews = activeRendering ? [...defaultInspectorViews, "rendering" as const] : defaultInspectorViews;

  useLayoutEffect(() => {
    const previous = previousSource.current;
    if (previous.source === source && previous.projectId === projectId) return;
    previousSource.current = { source, projectId };
    const projectChanged = previous.projectId !== projectId;
    if (projectChanged) { setPinned(false); setGitChangeCount(undefined); }
    const pending = pendingFileReferenceRef.current;
    const transfer = pending?.current() && !pending.transferred && pending.source === source && pending.projectId === projectId;
    previewRequestRef.current += 1;
    if (transfer && pending) { pending.request = previewRequestRef.current; pending.transferred = true; }
    else pendingFileReferenceRef.current = undefined;
    previewSelectionRef.current = undefined;
    directoryRequestIdRef.current += 1;
    directoryRequestRef.current.clear();
    if (projectChanged || !pinned || renderingView) setInspectorOpen(false);
    setRendering(undefined);
    setRenderingExpanded(false);
    setRenderingResizing(false);
    renderingOpener.current = undefined;
    setPreview(undefined);
    setReference(undefined);
    setDirectoryStates(new Map());
    setExpandedDirectories(new Set());
  }, [pinned, projectId, renderingView, source]);

  useLayoutEffect(() => {
    if (effectiveOpen) return;
    if (renderingOpener.current?.isConnected) renderingOpener.current.focus();
    renderingOpener.current = undefined;
  }, [effectiveOpen]);

  const loadDirectory = useCallback((relativePath: string): void => {
    const normalizedPath = normalizeWorkspacePath(relativePath);
    if (directoryRequestRef.current.has(normalizedPath)) return;
    const requestId = directoryRequestIdRef.current + 1;
    directoryRequestIdRef.current = requestId;
    directoryRequestRef.current.set(normalizedPath, requestId);
    setDirectoryStates((current) => {
      const next = new Map(current);
      next.set(normalizedPath, { status: "loading" });
      return next;
    });
    void onListDirectory(normalizedPath).then((directory) => {
      if (directoryRequestRef.current.get(normalizedPath) !== requestId) return;
      setDirectoryStates((current) => {
        const next = new Map(current);
        next.set(normalizeWorkspacePath(directory.path), { status: "ready", entries: directory.entries });
        return next;
      });
    }).catch((error: unknown) => {
      if (directoryRequestRef.current.get(normalizedPath) !== requestId) return;
      setDirectoryStates((current) => {
        const next = new Map(current);
        next.set(normalizedPath, { status: "error", error: errorMessage(error) });
        return next;
      });
    }).finally(() => {
      if (directoryRequestRef.current.get(normalizedPath) === requestId) directoryRequestRef.current.delete(normalizedPath);
    });
  }, [onListDirectory]);

  const closeInspector = useCallback((): void => { cancelFileReference(); setInspectorOpen(false); }, [cancelFileReference]);

  const openInspector = useCallback((view: InspectorView): void => {
    if (!projectId) return;
    cancelFileReference();
    setInspectorView(view);
    setVisitedViews((current) => new Set(current).add(view));
    setInspectorOpen(true);
    if (view === "files" && !directoryStatesRef.current.has(".")) loadDirectory(".");
  }, [cancelFileReference, loadDirectory, projectId]);

  const openFiles = useCallback((): void => {
    openInspector("files");
  }, [openInspector]);

  const showBrowser = useCallback((): void => openInspector("browser"), [openInspector]);
  const previewReference = useCallback((value: Pick<LocalReferenceResult, "projectId" | "uri">): void => {
    setReference(value);
    openInspector("references");
  }, [openInspector]);

  const previewRendering = useCallback((value: RenderingPreview): void => {
    if (!projectId || previousSource.current.source !== source || previousSource.current.projectId !== projectId) return;
    if (document.activeElement instanceof HTMLElement && !document.activeElement.closest(".rendering-preview-panel")) renderingOpener.current = document.activeElement;
    setRendering(previous => {
      const previews = previous?.scope === source && previous.projectId === projectId ? previous.previews : [];
      return { scope: source, projectId, previews: previews.some(preview => preview.id === value.id) ? previews.map(preview => preview.id === value.id ? { ...value } : preview) : [...previews, { ...value }], activeId: value.id };
    });
    setRenderingExpanded(false);
    openInspector("rendering");
  }, [openInspector, projectId, source]);

  const closeRendering = (id: string): void => {
    if (!activeRendering) return;
    const previews = activeRendering.previews.filter(preview => preview.id !== id);
    if (!previews.length) {
      setRendering(undefined);
      setRenderingExpanded(false);
      closeInspector();
      return;
    }
    setRendering({ ...activeRendering, previews, activeId: activeRendering.activeId === id ? previews[0]!.id : activeRendering.activeId });
  };

  const toggleTerminal = useCallback((): void => {
    if (inspectorOpen && inspectorView === "terminal") {
      closeInspector();
      return;
    }
    openInspector("terminal");
  }, [closeInspector, inspectorOpen, inspectorView, openInspector]);

  const previewFile = useCallback((path: string, refresh = false, isCurrent = (): boolean => true): void => {
    cancelFileReference();
    setInspectorView("files");
    setVisitedViews((current) => new Set(current).add("files"));
    setInspectorOpen(true);
    const previous = previewSelectionRef.current;
    const change = changesRef.current.find(entry => entry.path === path);
    const sameChange = previous?.change?.changeCount === change?.changeCount && previous?.change?.diff === change?.diff && previous?.change?.status === change?.status;
    if (previous?.source === source && previous.projectId === projectId && previous.path === path && previous.current() && !previous.failed && sameChange && (previous.pending || !refresh)) { previous.current = isCurrent; return; }
    if (refresh && projectId) invalidateInlineImage(projectId, path);
    const selection = { source, projectId, path, failed: false, pending: true, current: isCurrent, change };
    previewSelectionRef.current = selection;
    const request = ++previewRequestRef.current;
    setPreview({ source, path, status: "loading", file: undefined, error: undefined, revision: request });
    void onReadFile(path).then((file) => {
      if (previewRequestRef.current !== request || !selection.current()) return;
      selection.pending = false;
      setPreview({ source, path: file.path, status: "ready", file, error: undefined, revision: request });
    }).catch((error: unknown) => {
      if (previewRequestRef.current !== request || !selection.current()) return;
      selection.pending = false;
      selection.failed = true;
      setPreview({ source, path, status: "error", file: undefined, error: errorMessage(error) });
    }).finally(() => {
      if (previewRequestRef.current === request && !selection.current()) {
        previewSelectionRef.current = undefined;
        setPreview(undefined);
      }
    });
    if (!directoryStatesRef.current.has(".")) loadDirectory(".");
  }, [cancelFileReference, loadDirectory, onReadFile, projectId, source]);

  const reserveFilePreview = useCallback((target: { projectId: string; source: string }, isCurrent: () => boolean): FilePreviewReservation => {
    const pending: PendingFileReference = {
      ...target, request: ++previewRequestRef.current, transferred: false,
      current: () => pendingFileReferenceRef.current === pending && previewRequestRef.current === pending.request && isCurrent(),
      cancel: () => { if (pendingFileReferenceRef.current === pending) cancelFileReference(); },
      open: (path) => {
        if (!pending.current()) return;
        pending.path = path;
        if (previousSource.current.projectId !== target.projectId || previousSource.current.source !== target.source) return;
        pendingFileReferenceRef.current = undefined;
        currentPreviewFileRef.current?.(path, false, isCurrent);
      }
    };
    pendingFileReferenceRef.current = pending;
    previewSelectionRef.current = undefined;
    setPreview(current => current?.status === "loading" ? undefined : current);
    return pending;
  }, [cancelFileReference]);
  useLayoutEffect(() => {
    currentPreviewFileRef.current = previewFile;
    const pending = pendingFileReferenceRef.current;
    if (pending?.path !== undefined) pending.open(pending.path);
  }, [previewFile]);

  const showFileBrowser = useCallback((): void => {
    cancelFileReference();
    previewRequestRef.current += 1;
    previewSelectionRef.current = undefined;
    setPreview(undefined);
    if (!directoryStates.has(".")) loadDirectory(".");
  }, [cancelFileReference, directoryStates, loadDirectory]);

  const runHtml = useCallback((path: string): void => {
    if (!projectId) return;
    void (async () => {
      const { url } = await window.biny.htmlPreviewUrl(projectId, path);
      if (currentProjectIdRef.current !== projectId) return;
      await window.biny.browserAction(projectId, { type: "new", url });
      if (currentProjectIdRef.current !== projectId) return;
      openInspector("browser");
    })().catch((error: unknown) => onWarning(errorMessage(error)));
  }, [onWarning, openInspector, projectId]);

  const visibleExpandedDirectories = useCallback((): string[] => {
    const visible: string[] = [];
    const visit = (path: string): void => {
      for (const entry of directoryStates.get(path)?.entries ?? []) {
        if (entry.kind !== "directory" || !expandedDirectories.has(entry.path)) continue;
        visible.push(entry.path);
        visit(entry.path);
      }
    };
    visit(".");
    return visible;
  }, [directoryStates, expandedDirectories]);

  useEffect(() => {
    for (const path of visibleExpandedDirectories()) {
      if (!directoryStates.has(path)) loadDirectory(path);
    }
  }, [directoryStates, loadDirectory, visibleExpandedDirectories]);

  const toggleDirectory = useCallback((relativePath: string): void => {
    const normalizedPath = normalizeWorkspacePath(relativePath);
    const willExpand = !expandedDirectories.has(normalizedPath);
    setExpandedDirectories((current) => {
      const next = new Set(current);
      if (willExpand) next.add(normalizedPath);
      else next.delete(normalizedPath);
      return next;
    });
    const state = directoryStates.get(normalizedPath);
    if (willExpand && (!state || state.status === "error")) loadDirectory(normalizedPath);
  }, [directoryStates, expandedDirectories, loadDirectory]);

  const openBrowser = useCallback((): void => {
    void onOpenBrowser().catch((error: unknown) => onWarning(errorMessage(error)));
  }, [onOpenBrowser, onWarning]);

  const openRailAction = useCallback((action: RailAction): void => {
    if (inspectorOpen && inspectorView === action) {
      closeInspector();
      return;
    }
    openInspector(action);
  }, [closeInspector, inspectorOpen, inspectorView, openInspector]);

  useEffect(() => {
    if (!projectId) return;
    const handleShortcut = (event: KeyboardEvent): void => {
      const platform = document.documentElement.dataset.platform;
      const isMac = platform ? platform === "darwin" : (typeof navigator === "undefined" || !navigator.platform || /mac/i.test(navigator.platform));
      const primaryMod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (event.defaultPrevented || event.repeat || !primaryMod) return;
      if (event.shiftKey && !event.altKey && event.code === "KeyG") {
        event.preventDefault();
        openRailAction("commit");
        return;
      }
      if (event.shiftKey && !event.altKey && event.code === "KeyD") {
        event.preventDefault();
        openRailAction("changes");
        return;
      }
      if (!event.shiftKey && !event.altKey && event.code === "KeyT") {
        event.preventDefault();
        openBrowser();
        return;
      }
      if (!event.shiftKey && !event.altKey && event.code === "KeyP") {
        event.preventDefault();
        openRailAction("files");
        return;
      }
      if (!event.shiftKey && event.altKey && event.code === "KeyS") {
        event.preventDefault();
        openRailAction("tools");
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [openBrowser, openRailAction, projectId]);

  const refreshFiles = useCallback((): void => {
    loadDirectory(".");
    const visible = new Set(visibleExpandedDirectories());
    for (const path of directoryRequestRef.current.keys()) {
      if (path !== "." && !visible.has(path)) directoryRequestRef.current.delete(path);
    }
    setDirectoryStates(current => new Map([...current].filter(([path]) => path === "." || visible.has(path))));
    for (const path of visible) loadDirectory(path);
    if (activePreview) previewFile(activePreview.path, true);
  }, [activePreview, visibleExpandedDirectories, loadDirectory, previewFile]);
  const collapseDirectories = useCallback((): void => setExpandedDirectories(new Set()), []);
  const toolContent = (view: InspectorView): React.JSX.Element | null => !projectId ? null : view === "rendering" ? activeRendering ? <RenderingPreviewPanel previews={activeRendering.previews} activeId={activeRendering.activeId} expanded={renderingExpanded} active={effectiveOpen && renderingView} onSelect={activeId => setRendering(previous => previous ? { ...previous, activeId } : previous)} onClosePreview={closeRendering} onToggleExpanded={() => setRenderingExpanded(value => !value)} onClose={() => { setRenderingExpanded(false); closeInspector(); }} /> : null
    : view === "terminal" ? <Suspense fallback={null}><TerminalView projectId={projectId} active={contentActive && inspectorView === "terminal"} /></Suspense>
    : view === "files" ? <FilePreviewPanel width={Math.max(0, panelWidth - 1)} directoryStates={directoryStates} expandedDirectories={expandedDirectories} onOpenFile={onOpenFile} onPreviewFile={previewFile} onRunHtml={runHtml} onShowFiles={showFileBrowser} onToggleDirectory={toggleDirectory} preview={activePreview} projectId={projectId} onRefresh={refreshFiles} onCollapse={collapseDirectories} />
      : view === "changes" ? <SessionChangesPanel changes={changes} onPreviewFile={previewFile} />
        : view === "commit" ? <WorkspaceCommitPanel projectId={projectId} active={contentActive && inspectorView === "commit"} onCount={setGitChangeCount} onSwitchBranch={onSwitchBranch} onPreviewFile={previewFile} />
          : view === "browser" ? <WorkspaceBrowserPanel projectId={projectId} active={contentActive && inspectorView === "browser"} expanded={focused} onToggleExpanded={() => setBrowserExpanded((value) => !value)} onAttachReference={onAttachBrowserReference ? (value) => { setBrowserExpanded(false); onAttachBrowserReference(value); } : undefined} onWarning={onWarning} onOpenTerminal={() => openInspector("terminal")} onFixPreview={onFixPreview} />
            : view === "references" ? <WorkspaceReferencesPanel projectId={projectId} reference={reference} onSelect={setReference} />
              : <WorkspaceToolsPanel tools={tools} skills={skills} />;
  const changeCount = changes.length;
  useLayoutEffect(() => {
    const strip = tabStripRef.current;
    const measure = tabMeasureRef.current;
    if (!strip || !measure) return;
    const update = (): void => {
      if (!measure.scrollWidth) return;
      setCompactTabs((current) => panelWidth - 80 < measure.scrollWidth + (current ? 24 : 0));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [effectiveOpen, panelWidth, projectId]);

  useLayoutEffect(() => {
    const root = panelRef.current?.closest<HTMLElement>(".biny-app-shell");
    if (!root) return;
    const measure = (): void => { setViewportWidth(root.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [effectiveOpen, projectId]);

  const inspector = visitedViews.size > 0 && projectId ? (
    <div
      ref={panelRef}
      style={{ "--biny-inspector-content-width": `${panelWidth}px` } as React.CSSProperties}
      className={`desktop-inspector-wrap is-${effectiveOpen ? "open" : "closed"}${(renderingView ? renderingResizing : filePanelResizing) ? " is-resizing" : ""}${renderingView ? " is-rendering" : ""}${renderingView && renderingExpanded && effectiveOpen ? " is-rendering-fullscreen" : ""}`}
      inert={!inspectorOpen}
      aria-hidden={!inspectorOpen}
    >
      <FilePanelResizer
        onResizeEnd={renderingView ? () => setRenderingResizing(false) : onFilePanelResizeEnd}
        onResizeStart={renderingView ? () => setRenderingResizing(true) : onFilePanelResizeStart}
        onWidthChange={renderingView ? setRenderingWidth : onFilePanelWidthChange}
        width={panelWidth}
        minWidth={renderingView ? RENDERING_MIN_WIDTH : MIN_FILE_PANEL_WIDTH}
        maxWidth={panelMaxWidth}
        defaultWidth={renderingView ? RENDERING_DEFAULT_WIDTH : DEFAULT_FILE_PANEL_WIDTH}
        scope={`${source}:${inspectorView}`}
        active={effectiveOpen && !focused}
      />
      <aside aria-label="工作区工具" className="desktop-inspector" role="complementary">
        <header className="desktop-inspector-header" hidden={renderingView} inert={renderingView}>
          <nav aria-label="工具切换" className="biny-inspector-tabs" role="tablist" ref={tabStripRef} onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            const index = inspectorViews.indexOf(inspectorView);
            const next = event.key === "Home" ? 0 : event.key === "End" ? inspectorViews.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + inspectorViews.length) % inspectorViews.length;
            event.preventDefault();
            openInspector(inspectorViews[next]!);
            event.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > button')[next]?.focus();
          }}>
            <div className="inspector-tab-measure" aria-hidden="true" ref={tabMeasureRef}>{inspectorViews.map((view) => <span key={view}><Icon name={inspectorViewMetadata[view].icon} size={14} />{inspectorViewMetadata[view].label}{view === "changes" && changeCount > 0 ? "99+" : ""}</span>)}</div>
            {inspectorViews.map((view) => {
              const active = inspectorView === view;
              const count = view === "commit" ? gitChangeCount ?? 0 : view === "changes" ? changeCount : 0;
              const badge = count > 0 ? (count > 99 ? "99+" : String(count)) : undefined;
              const label = `${inspectorViewMetadata[view].label}${count > 0 ? `，${count} 个文件` : ""}`;
              return (
                <button
                  role="tab"
                  aria-selected={active}
                  aria-controls={`inspector-panel-${view}`}
                  id={`inspector-tab-${view}`}
                  tabIndex={active ? 0 : -1}
                  aria-label={label}
                  className={`biny-inspector-tab${active ? " is-active" : ""}${compactTabs ? " is-compact" : ""}`}
                  key={view}
                  onClick={() => openInspector(view)}
                  title={label}
                  type="button"
                >
                  <Icon name={inspectorViewMetadata[view].icon} size={compactTabs ? 16 : 14} />
                  {!compactTabs ? <span>{inspectorViewMetadata[view].label}</span> : null}
                  {badge !== undefined ? <span aria-hidden="true" className="biny-inspector-badge">{compactTabs ? null : badge}</span> : null}
                </button>
              );
            })}
          </nav>
          <button aria-label="切换会话时保持工具栏展开" aria-pressed={pinned} className="desktop-inspector-close" title="切换会话时保持展开" onClick={() => setPinned((value) => !value)} type="button"><Icon name="pin" size={14} /></button>
          <button aria-label="收起工作区工具" className="desktop-inspector-close" onClick={closeInspector} title="收起工作区工具" type="button">
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="desktop-inspector-body" id="desktop-inspector-panel">
          {inspectorViews.filter((view) => visitedViews.has(view)).map((view) => <div className="biny-inspector-view-content" role="tabpanel" aria-labelledby={`inspector-tab-${view}`} id={`inspector-panel-${view}`} data-active={inspectorView === view} aria-hidden={inspectorView !== view} inert={inspectorView !== view} key={(view === "terminal" || view === "browser") ? `${projectId}:${view}` : `${source}:${view}`}>{toolContent(view)}</div>)}
        </div>
      </aside>
    </div>
  ) : undefined;

  const railVisible = Boolean(projectId) && !effectiveOpen;
  const railCollapsed = railVisible && autoHide && !railHover && !railFocused;
  const railInteractive = railVisible && !railCollapsed;

  return {
    dock: inspector,
    rail: projectId ? (
      <div className="biny-inspector-rail-zone" data-collapsed={railCollapsed}
        onMouseEnter={peekRail} onMouseLeave={unpeekRail}
        onPointerDownCapture={() => { railPointerDown.current = true; setRailFocused(false); }}
        onPointerUpCapture={() => { railPointerDown.current = false; }}
        onPointerCancel={() => { railPointerDown.current = false; }}
        onFocus={() => setRailFocused(!railPointerDown.current)}
        onKeyDown={() => setRailFocused(true)}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setRailFocused(false);
        }}>
        {railVisible && autoHide ? (
          <button type="button" aria-label="显示工具栏" aria-expanded={!railCollapsed}
            className="biny-inspector-rail-sensor"
            onClick={peekRail}>
            <span aria-hidden="true" className="biny-inspector-rail-handle" />
          </button>
        ) : null}
        <div
          aria-hidden={!railInteractive}
          inert={!railInteractive}
          aria-label="工作区工具"
          className={`biny-inspector-rail${railVisible ? " is-visible" : ""}${autoHide ? " is-autohide" : ""}${railCollapsed ? " is-collapsed" : ""}`}
          role="toolbar"
        >
          {inspectorViews.map((view) => (
            <WorkspaceRailButton
              label={inspectorViewMetadata[view].label}
              key={view}
              onClick={() => openRailAction(view)}
              tabIndex={railInteractive ? 0 : -1}
            >
              <Icon name={inspectorViewMetadata[view].icon} size={16} />
              {view === "changes" && changeCount > 0 ? <span className="biny-inspector-badge is-corner">{changeCount > 99 ? "99+" : changeCount}</span> : null}
            </WorkspaceRailButton>
          ))}
          <button
            aria-label={autoHide ? "保持工具栏展开" : "自动隐藏工具栏"}
            aria-pressed={autoHide}
            className="biny-inspector-rail-btn biny-inspector-rail-autohide"
            onClick={() => setAutoHide((value) => !value)}
            tabIndex={railInteractive ? 0 : -1}
            title={autoHide ? "保持工具栏展开" : "自动隐藏工具栏"}
            type="button"
          >
            <Icon name="pin" size={14} />
          </button>
        </div>
      </div>
    ) : undefined,
    layout: {
      open: inspectorOpen && Boolean(projectId),
      focused,
      resizing: renderingView ? renderingResizing : filePanelResizing,
      width: panelWidth
    },
    filesOpen: inspectorOpen && inspectorView === "files",
    terminalOpen: inspectorOpen && inspectorView === "terminal",
    openFiles,
    showBrowser,
    previewFile,
    reserveFilePreview,
    previewReference,
    previewRendering,
    toggleTerminal
  };
}

/** 拖动跟随指针：先直接改两处宽度变量，React 状态每帧最多同步一次，松手时保存。 */
function FilePanelResizer({ width, minWidth, maxWidth, defaultWidth, onWidthChange, onResizeStart, onResizeEnd, scope, active }: {
  width: number;
  minWidth: number;
  maxWidth: number;
  defaultWidth: number;
  scope: string;
  active: boolean;
  onWidthChange(width: number): void;
  onResizeStart(): void;
  onResizeEnd(width: number): void;
}): React.JSX.Element {
  const cancelResize = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancelResize.current?.(), [active, scope]);
  const clampWidth = (next: number): number => Math.round(Math.min(maxWidth, Math.max(Math.min(minWidth, maxWidth), next)));
  const commit = (next: number): void => { onWidthChange(next); onResizeEnd(next); };
  const resizeWithKeyboard = (direction: -1 | 1, resizer: HTMLDivElement): void => {
    const currentWidth = resizer.parentElement?.getBoundingClientRect().width || width;
    commit(clampWidth(currentWidth + direction * 16));
  };
  const startResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!active) return;
    event.preventDefault();
    event.stopPropagation();
    cancelResize.current?.();
    const target = event.currentTarget;
    const pointerId = event.pointerId;
    target.setPointerCapture(pointerId);
    onResizeStart();
    const wrap = target.parentElement;
    const root = target.closest<HTMLElement>(".biny-root");
    const startX = event.clientX;
    const startWidth = wrap?.getBoundingClientRect().width || width;
    // 从最大宽度往回拖时不吸附，否则一离开最大值又会被拉回去。
    const startedAtMax = startWidth >= maxWidth - 10;
    let currentWidth = startWidth;
    let snapping = false;
    let frame = 0;
    let resizing = true;
    const move = (moveEvent: PointerEvent): void => {
      if (!resizing || moveEvent.pointerId !== pointerId) return;
      let next = clampWidth(startWidth + startX - moveEvent.clientX);
      // 拖过最大宽度的 4/5 吸附到最大，用 200ms 补齐剩余距离；退出吸附区后恢复即时跟随。
      const snap = !startedAtMax && next >= maxWidth * 0.8;
      if (snap) next = maxWidth;
      if (wrap && snap !== snapping) wrap.style.transition = snap ? "width 200ms ease-out" : "none";
      snapping = snap;
      currentWidth = next;
      root?.style.setProperty("--biny-inspector-flow-width", `${next}px`);
      wrap?.style.setProperty("--biny-inspector-content-width", `${next}px`);
      frame ||= window.requestAnimationFrame(() => { frame = 0; onWidthChange(currentWidth); });
    };
    const clean = (): void => {
      if (!resizing) return;
      resizing = false;
      if (frame) { window.cancelAnimationFrame(frame); frame = 0; onWidthChange(currentWidth); }
      if (wrap) wrap.style.transition = "";
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      target.removeEventListener("lostpointercapture", stop);
      if (cancelResize.current === clean) cancelResize.current = undefined;
    };
    const stop = (endEvent: PointerEvent): void => {
      if (!resizing || endEvent.pointerId !== pointerId) return;
      clean();
      commit(currentWidth);
    };
    cancelResize.current = clean;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    target.addEventListener("lostpointercapture", stop);
  };
  return (
    <div
      aria-label="调整检查器宽度"
      aria-orientation="vertical"
      aria-valuemax={maxWidth}
      aria-valuemin={Math.min(minWidth, maxWidth)}
      aria-valuenow={Math.round(width)}
      className="desktop-inspector-resizer"
      onDoubleClick={() => { if (active) commit(clampWidth(defaultWidth)); }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") { event.preventDefault(); resizeWithKeyboard(1, event.currentTarget); }
        if (event.key === "ArrowRight") { event.preventDefault(); resizeWithKeyboard(-1, event.currentTarget); }
      }}
      onPointerDown={startResize}
      role="separator"
      tabIndex={0}
    />
  );
}

const RENDERING_DEFAULT_WIDTH = 420;
const RENDERING_MIN_WIDTH = 300;

function normalizeWorkspacePath(value: string): string {
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//, "");
  return normalized || ".";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
