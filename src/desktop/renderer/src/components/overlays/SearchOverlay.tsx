import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CommandPalette, CommandPaletteInput, useCommandPaletteContext } from "@astryxdesign/core/CommandPalette";
import { createStaticSource, type SearchableItem, type SearchSource } from "@astryxdesign/core/Typeahead";
import type { DesktopProject, DesktopSessionSearchMatch, DesktopSessionSummary } from "../../../../protocol.js";
import { matchDesktopWorkspaceFiles, type DesktopWorkspaceFileIndex } from "../../../../projectFiles.js";
import { loadRecentSearches, rememberRecentSearch, removeRecentSearch, type RecentSearchStorage } from "../../../../recentSearches.js";
import { Icon } from "../Icon.js";

interface SearchOverlayProps {
  open: boolean;
  projects: DesktopProject[];
  sessions: DesktopSessionSummary[];
  selectedProjectId?: string;
  onClose(): void;
  onProject(projectId: string): void;
  onSession(projectId: string, sessionId: string): void;
  onFile(path: string): void;
}

type DesktopSearchItem = SearchableItem<{
  detail: string;
  group: string;
  keywords: string[];
  kind: "project" | "session" | "file" | "recent";
  projectId: string;
  targetId: string;
}>;

const fileIndexMaxAgeMs = 15_000;

function getRecentSearchStorage(): RecentSearchStorage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

function SearchPaletteInput({
  itemById,
  projectId,
  staticItemsKey
}: {
  itemById: { current: Map<string, DesktopSearchItem> };
  projectId?: string;
  staticItemsKey: string;
}): React.JSX.Element {
  const palette = useCommandPaletteContext();
  const previousSource = useRef({ projectId, staticItemsKey });
  useLayoutEffect(() => {
    const previous = previousSource.current;
    previousSource.current = { projectId, staticItemsKey };
    if (previous.projectId !== projectId) { palette?.setSearch(""); return; }
    if (previous.staticItemsKey === staticItemsKey || !palette?.isOpen) return;
    palette.setSearch(palette.search);
  }, [palette, projectId, staticItemsKey]);
  return (
    <CommandPaletteInput
      endContent={<kbd>{document.documentElement.dataset.platform === "darwin" ? "⌘K" : "Ctrl+K"}</kbd>}
      label="搜索项目、任务或当前项目文件"
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !palette) return;
        const selected = palette.selectableItems[palette.highlightedIndex];
        const item = selected ? itemById.current.get(selected.value) : undefined;
        if (item?.auxiliaryData?.kind !== "recent") return;
        event.preventDefault();
        event.stopPropagation();
        palette.setSearch(item.auxiliaryData.targetId);
      }}
      placeholder="搜索项目、任务或当前项目文件…"
    />
  );
}

function SearchNotice({ message, retry }: { message: string; retry: boolean }): React.JSX.Element {
  const palette = useCommandPaletteContext();
  return <div className="file-search-notice">
    <span role="status">{message}</span>
    {retry ? <button type="button" onClick={event => {
      event.currentTarget.closest("dialog")?.querySelector<HTMLInputElement>('input[role="combobox"]')?.focus();
      palette?.setSearch(palette.search);
    }}>重试</button> : null}
  </div>;
}

function SearchResultRow({
  item,
  onRemoveRecent
}: {
  item: DesktopSearchItem;
  onRemoveRecent(query: string): void;
}): React.JSX.Element {
  const palette = useCommandPaletteContext();
  const data = item.auxiliaryData;
  const isRecent = data?.kind === "recent";
  return (
    <div
      className="command-palette-row"
      onClick={isRecent ? (event) => {
        event.stopPropagation();
        palette?.setSearch(data.targetId);
      } : undefined}
    >
      <Icon name={isRecent ? "search" : data?.kind === "project" ? "folder" : data?.kind === "file" ? "file-text" : "edit"} size={14} />
      <span className="command-palette-row-copy">
        <strong>{item.label}</strong>
        {data?.detail && <small>{data.detail}</small>}
      </span>
      {isRecent ? (
        <button
          aria-label={`移除最近搜索：${item.label}`}
          className="command-palette-row-remove"
          onClick={(event) => {
            event.stopPropagation();
            onRemoveRecent(data.targetId);
            palette?.setSearch("");
          }}
          onPointerDown={(event) => event.stopPropagation()}
          title="移除最近搜索"
          type="button"
        >
          <Icon name="close" size={14} />
        </button>
      ) : (
        <span className="command-palette-row-path">{data?.kind === "file" ? "在侧边打开" : "打开"}</span>
      )}
    </div>
  );
}

export function SearchOverlay({
  open,
  projects,
  sessions,
  selectedProjectId,
  onClose,
  onProject,
  onSession,
  onFile
}: SearchOverlayProps): React.JSX.Element | null {
  const [query, setQuery] = useState("");
  const [recentQueries, setRecentQueries] = useState<string[]>(() => loadRecentSearches(getRecentSearchStorage()));
  const [fileStatus, setFileStatus] = useState<"loading" | "failed" | "partial">();
  const [historyIncomplete, setHistoryIncomplete] = useState(false);
  const queryRef = useRef("");
  const recentQueriesRef = useRef(recentQueries);
  const fileIndex = useRef<{ projectId: string; promise: Promise<DesktopWorkspaceFileIndex>; expiresAt: number } | undefined>(undefined);
  const itemById = useRef(new Map<string, DesktopSearchItem>());
  const searchScope = useRef({ open, selectedProjectId });
  const searchRequest = useRef(0);

  useLayoutEffect(() => {
    searchScope.current = { open, selectedProjectId };
    if (fileIndex.current?.projectId !== selectedProjectId) {
      fileIndex.current = undefined;
    }
    setFileStatus(undefined);
    setHistoryIncomplete(false);
  }, [open, selectedProjectId]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      queryRef.current = "";
      itemById.current.clear();
      return;
    }

    const storedQueries = loadRecentSearches(getRecentSearchStorage());
    recentQueriesRef.current = storedQueries;
    setRecentQueries(storedQueries);
  }, [open]);

  const projectById = useMemo(() => open ? new Map(projects.map(project => [project.id, project])) : new Map<string, DesktopProject>(), [open, projects]);
  const sessionItem = useCallback((session: DesktopSessionSearchMatch): DesktopSearchItem => {
    const project = projectById.get(session.projectId);
    return {
      id: `session:${session.projectId}:${session.id}`,
      label: session.title,
      auxiliaryData: {
        detail: `${project?.name ?? "未知项目"} · ${session.firstUserMessage || "空会话"}`,
        group: "任务",
        keywords: [project?.name ?? "", project?.path ?? "", session.firstUserMessage],
        kind: "session",
        projectId: session.projectId,
        targetId: session.id
      }
    };
  }, [projectById]);
  const loadedSessionKeys = useMemo(() => open ? new Set(sessions.map(session => `session:${session.projectId}:${session.id}`)) : new Set<string>(), [open, sessions]);
  const staticItems = useMemo<DesktopSearchItem[]>(() => !open ? [] : [
    ...projects.map(project => ({
      id: `project:${project.id}`,
      label: project.name,
      auxiliaryData: {
        detail: project.path,
        group: "项目",
        keywords: [project.path],
        kind: "project" as const,
        projectId: project.id,
        targetId: project.id
      }
    })),
    ...sessions.map(sessionItem)
  ], [open, projects, sessions, sessionItem]);
  const staticItemsKey = useMemo(() => open ? JSON.stringify(staticItems) : "", [open, staticItems]);
  const searchSource = useMemo<SearchSource<DesktopSearchItem>>(() => {
    const staticSource = createStaticSource(staticItems, {
      keywords: item => item.auxiliaryData?.keywords ?? []
    });
    const remember = (items: DesktopSearchItem[]): DesktopSearchItem[] => {
      for (const item of items) itemById.current.set(item.id, item);
      return items;
    };
    return {
      async search(value) {
        const scope = searchScope.current;
        const request = ++searchRequest.current;
        const isCurrent = (): boolean => scope.open && searchScope.current === scope && searchRequest.current === request;
        setQuery(value);
        queryRef.current = value;
        const results = await staticSource.search(value);
        const trimmed = value.trim();
        if (!isCurrent()) return [];
        if (!trimmed) return remember(results);
        setHistoryIncomplete(false);
        const history = Promise.resolve().then(() => window.biny.searchSessions(trimmed))
          .catch(() => ({ sessions: [], incomplete: true }));
        const finish = async (files: DesktopSearchItem[] = []): Promise<DesktopSearchItem[]> => {
          const result = await history;
          if (!isCurrent()) return [];
          setHistoryIncomplete(result.incomplete);
          const olderSessions = result.sessions.filter(session => projectById.has(session.projectId)).map(sessionItem)
            .filter(item => !loadedSessionKeys.has(item.id));
          return remember([...results, ...olderSessions, ...files]);
        };
        if (trimmed.length < 2 || !selectedProjectId) return await finish();
        let pending = fileIndex.current;
        if (pending?.projectId !== selectedProjectId || pending.expiresAt <= Date.now()) {
          const promise = window.biny.workspaceFileIndex(selectedProjectId);
          const request = { projectId: selectedProjectId, promise, expiresAt: Infinity };
          fileIndex.current = pending = request;
          setFileStatus("loading");
          void promise.then(() => { request.expiresAt = Date.now() + fileIndexMaxAgeMs; }, () => {
            if (fileIndex.current === request) fileIndex.current = undefined;
          });
        }
        let index: DesktopWorkspaceFileIndex;
        try { index = await pending.promise; } catch {
          if (isCurrent()) setFileStatus("failed");
          return await finish();
        }
        if (!isCurrent()) return [];
        setFileStatus(index.incomplete ? "partial" : undefined);
        const project = projectById.get(selectedProjectId);
        const files: DesktopSearchItem[] = matchDesktopWorkspaceFiles(index.files, trimmed).map(file => ({
          id: `file:${selectedProjectId}:${file.path}`,
          label: file.name,
          auxiliaryData: {
            detail: file.path,
            group: `${project?.name ?? "当前项目"} · 文件`,
            keywords: [file.path],
            kind: "file",
            projectId: selectedProjectId,
            targetId: file.path
          }
        }));
        return await finish(files);
      },
      async bootstrap() {
        searchRequest.current += 1;
        setQuery("");
        queryRef.current = "";
        const recent: DesktopSearchItem[] = recentQueriesRef.current.map(recentQuery => ({
          id: `recent:${recentQuery}`,
          label: recentQuery,
          auxiliaryData: {
            detail: "最近搜索",
            group: "最近搜索",
            keywords: [],
            kind: "recent",
            projectId: "",
            targetId: recentQuery
          }
        }));
        return remember([...recent, ...await staticSource.bootstrap()]);
      }
    };
  }, [loadedSessionKeys, projectById, selectedProjectId, sessionItem, staticItems]);

  const removeRecent = (recentQuery: string): void => {
    const nextQueries = removeRecentSearch(getRecentSearchStorage(), recentQuery);
    recentQueriesRef.current = nextQueries;
    setRecentQueries(nextQueries);
  };

  const fileNotice = query.trim().length >= 2 && (fileStatus === "failed" || fileStatus === "partial");
  const historyNotice = query.trim().length > 0 && historyIncomplete;
  return (
    <CommandPalette
      emptyBootstrapText="还没有可搜索的项目或任务"
      emptySearchText={fileNotice || historyNotice ? "未找到可显示的结果" : fileStatus === "loading" && query.trim().length >= 2 ? "正在搜索当前项目文件…" : "没有匹配结果"}
      footer={fileNotice || historyNotice ? <>
        {historyNotice ? <SearchNotice message="历史会话搜索不完整" retry /> : null}
        {fileNotice ? <SearchNotice message={fileStatus === "failed" ? "文件搜索失败" : "文件扫描不完整"} retry={fileStatus === "failed"} /> : null}
      </> : undefined}
      input={<SearchPaletteInput itemById={itemById} projectId={selectedProjectId} staticItemsKey={staticItemsKey} />}
      isOpen={open}
      label="快速打开"
      maxHeight="min(560px, calc(100vh - 96px))"
      onOpenChange={isOpen => { if (!isOpen) onClose(); }}
      onValueChange={value => {
        const selected = itemById.current.get(value)?.auxiliaryData;
        if (!selected || selected.kind === "recent") return;
        if (selected.kind === "file" && selected.projectId !== selectedProjectId) return;
        const nextQueries = rememberRecentSearch(getRecentSearchStorage(), queryRef.current);
        recentQueriesRef.current = nextQueries;
        setRecentQueries(nextQueries);
        if (selected.kind === "project") onProject(selected.targetId);
        else if (selected.kind === "session") onSession(selected.projectId, selected.targetId);
        else onFile(selected.targetId);
        onClose();
      }}
      renderItem={item => <SearchResultRow item={item} onRemoveRecent={removeRecent} />}
      searchSource={searchSource}
      width="min(680px, calc(100vw - 48px))"
    />
  );
}
