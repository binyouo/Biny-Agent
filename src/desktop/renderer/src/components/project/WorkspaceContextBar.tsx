/**
 * 聊天顶栏居中的项目、Git 分支选择器与隔离工作树状态，以「·」分隔的弱化文字呈现。
 *
 * 会话内外常驻；未进入会话时切换项目只决定下一条消息的草稿归属，由 App 通过回调完成。
 * 两个胶囊按需展示：目录不存在（missing）时不展示项目，非 Git 目录或 detached HEAD
 * 没有 branch 时不展示分支。浮层使用和 Composer 模型菜单相同的 Portal 定位；选项在
 * pointerdown 阶段提交，避免外部点击监听先把菜单卸载。
 */
import { useClosingPresence } from "../../useClosingPresence.js";
import type { DesktopGitBranch, DesktopProject } from "../../../../protocol.js";
import type { DesktopWorktreeViewModel } from "../../worktreePresentation.js";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { ComposerPopover } from "../composer/ComposerPopover.js";
import { Icon } from "../Icon.js";

interface WorkspaceContextBarProps {
  project: DesktopProject;
  projects: DesktopProject[];
  /** 当前项目的本地分支列表；由 App 随项目切换加载。 */
  branches: DesktopGitBranch[];
  branchesLoading: boolean;
  onCreateProject(): void;
  onCreateBranch(projectId: string, branchName: string): Promise<void>;
  /** 打开分支菜单时重新加载，覆盖在终端里切过分支的情况。 */
  onOpenBranches(projectId: string): void;
  onSelectBranch(projectId: string, branchName: string): void;
  onSelectProject(projectId: string): void;
  /** 当前会话使用隔离工作树时的状态；点击打开后台运行面板查看详情。 */
  worktree?: DesktopWorktreeViewModel;
  onOpenWorktree?(): void;
}

export function WorkspaceContextBar({
  project,
  projects,
  branches,
  branchesLoading,
  onCreateProject,
  onCreateBranch,
  onOpenBranches,
  onSelectBranch,
  onSelectProject,
  worktree,
  onOpenWorktree
}: WorkspaceContextBarProps): React.JSX.Element {
  const [openMenu, setOpenMenu] = useState<"project" | "branch" | null>(null);
  const projectAnchorRef = useRef<HTMLDivElement>(null);
  const branchAnchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".biny-workspace-context-menu") || projectAnchorRef.current?.contains(target) || branchAnchorRef.current?.contains(target)) return;
      setOpenMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      setOpenMenu(null);
    };
    window.addEventListener("pointerdown", closeOnOutsidePointer);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeOnOutsidePointer);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [openMenu]);

  return (
    <div className="biny-workspace-context-bar">
      <div className="biny-workspace-context-selectors">
        <div className="biny-workspace-context-anchor" ref={projectAnchorRef}>
          <button
            aria-expanded={openMenu === "project"}
            aria-haspopup="menu"
            className={`biny-workspace-context-trigger${project.missing ? " is-missing" : ""}`}
            onClick={() => setOpenMenu((current) => current === "project" ? null : "project")}
            title={project.missing ? `选择项目（当前路径不可用：${project.path}）` : "选择项目"}
            type="button"
          >
            <Icon name="folder" size={12} />
            <span>{project.name}{project.missing ? "（路径不可用）" : ""}</span>
          </button>
          <ProjectMenu
            anchorRef={projectAnchorRef}
            currentProjectId={project.id}
            onCreate={onCreateProject}
            onClose={() => setOpenMenu(null)}
            onSelect={onSelectProject}
            open={openMenu === "project"}
            projects={projects}
          />
        </div>
        {!project.missing && project.branch ? <span aria-hidden="true" className="biny-workspace-context-separator">·</span> : null}
        {project.branch ? (
          <div className="biny-workspace-context-anchor" ref={branchAnchorRef}>
            <button
              aria-expanded={openMenu === "branch"}
              aria-haspopup="menu"
              className="biny-workspace-context-trigger"
              onClick={() => {
                setOpenMenu((current) => current === "branch" ? null : "branch");
                onOpenBranches(project.id);
              }}
              title="选择分支"
              type="button"
            >
              <Icon name="branch" size={12} />
              <span>{project.branch}</span>
              {/* 未提交更改只在分支名后补一个弱化星号，不用彩色告警点。 */}
              {project.dirty ? <span aria-label="有未提交更改" className="biny-workspace-context-dirty" title="有未提交更改">*</span> : null}
            </button>
            <BranchMenu
              anchorRef={branchAnchorRef}
              branches={branches}
              branchesLoading={branchesLoading}
              currentBranch={project.branch}
              onClose={() => setOpenMenu(null)}
              onCreate={onCreateBranch}
              onSelect={onSelectBranch}
              open={openMenu === "branch"}
              projectId={project.id}
            />
          </div>
        ) : null}
        {worktree && (!project.missing || project.branch) ? <span aria-hidden="true" className="biny-workspace-context-separator">·</span> : null}
        {worktree ? (
          <button
            aria-label={`隔离工作树：${worktree.label}。${worktree.detail}`}
            className={`biny-workspace-context-trigger biny-worktree-indicator is-${worktree.tone}`}
            onClick={onOpenWorktree}
            title={`${worktree.label}：${worktree.detail}`}
            type="button"
          >
            <Icon name="folder-open" size={12} />
            <span>{worktree.label}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

function ProjectMenu({
  anchorRef,
  currentProjectId,
  onCreate,
  onClose,
  onSelect,
  open,
  projects
}: {
  anchorRef: RefObject<HTMLElement | null>;
  currentProjectId: string;
  onCreate(): void;
  onClose(): void;
  onSelect(projectId: string): void;
  open: boolean;
  projects: DesktopProject[];
}): React.JSX.Element | null {
  const presence = useClosingPresence(open);
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const filteredProjects = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return projects;
    return projects.filter((candidate) => `${candidate.name} ${candidate.path}`.toLocaleLowerCase().includes(normalized));
  }, [projects, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    window.requestAnimationFrame(() => searchRef.current?.focus());
  }, [open]);

  const choose = (candidate: DesktopProject): void => {
    if (candidate.missing) return;
    onClose();
    onSelect(candidate.id);
  };

  if (!presence.present) return null;
  return (
    <ComposerPopover
      anchorRef={anchorRef}
      className={`composer-popover biny-composer-popover biny-workspace-context-menu${presenceClass(presence.phase)}`}
      phase={presence.phase}
    >
      <div
        aria-label="选择项目"
        className="biny-workspace-context-menu-surface"
        onKeyDown={(event) => moveMenuFocus(event, searchRef.current)}
        role="menu"
      >
        <label className="biny-workspace-context-search">
          <Icon name="search" size={13} />
          <input
            aria-label="搜索项目"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              const first = filteredProjects.find((candidate) => !candidate.missing);
              if (!first) return;
              event.preventDefault();
              choose(first);
            }}
            placeholder="搜索项目"
            ref={searchRef}
            type="search"
            value={query}
          />
        </label>
        <div className="biny-workspace-context-options">
          {filteredProjects.map((candidate) => {
            const selected = candidate.id === currentProjectId;
            const activate = (event: React.SyntheticEvent): void => {
              event.preventDefault();
              event.stopPropagation();
              choose(candidate);
            };
            return (
              <button
                aria-checked={selected}
                className={`biny-workspace-context-option${selected ? " is-selected" : ""}`}
                disabled={candidate.missing}
                key={candidate.id}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  activate(event);
                }}
                onPointerDown={activate}
                role="menuitemradio"
                title={candidate.path}
                type="button"
              >
                <Icon className="biny-workspace-context-option-icon" name={selected ? "folder-open" : "folder"} size={15} />
                <span className="biny-workspace-context-option-text">
                  <span>{candidate.name}</span>
                  <small>{candidate.missing ? "路径不可用" : homeRelativePath(candidate.path)}</small>
                </span>
                {selected ? <Icon className="biny-workspace-context-option-check" name="check" size={14} /> : null}
              </button>
            );
          })}
          {!filteredProjects.length ? <div className="biny-workspace-context-menu-empty">没有匹配的项目</div> : null}
        </div>
        <div className="biny-workspace-context-menu-footer">
          <button
            className="biny-workspace-context-menu-action"
            onClick={() => {
              onClose();
              onCreate();
            }}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onClose();
              onCreate();
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="add" size={14} />
            <span>新建项目…</span>
          </button>
        </div>
      </div>
    </ComposerPopover>
  );
}

function BranchMenu({
  anchorRef,
  branches,
  branchesLoading,
  currentBranch,
  onClose,
  onCreate,
  onSelect,
  open,
  projectId
}: {
  anchorRef: RefObject<HTMLElement | null>;
  branches: DesktopGitBranch[];
  branchesLoading: boolean;
  currentBranch?: string;
  onClose(): void;
  onCreate(projectId: string, branchName: string): Promise<void>;
  onSelect(projectId: string, branchName: string): void;
  open: boolean;
  projectId: string;
}): React.JSX.Element | null {
  const presence = useClosingPresence(open);
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string>();
  const trimmed = query.trim();
  const filteredBranches = useMemo(() => {
    const normalized = trimmed.toLocaleLowerCase();
    if (!normalized) return branches;
    return branches.filter((branch) => branch.name.toLocaleLowerCase().includes(normalized));
  }, [branches, trimmed]);
  // 搜索词不是已有分支时，直接在列表末尾提供「创建并检出」，不再单独展开表单。
  const exactBranch = branches.find((branch) => branch.name === trimmed);
  const canCreate = Boolean(trimmed) && !exactBranch && !branchesLoading;

  useEffect(() => {
    if (!open) {
      setQuery("");
      setSubmitting(false);
      setCreateError(undefined);
      return;
    }
    window.requestAnimationFrame(() => searchRef.current?.focus());
  }, [open]);

  const choose = (branchName: string): void => {
    onClose();
    onSelect(projectId, branchName);
  };
  const create = async (): Promise<void> => {
    if (!canCreate || submitting) return;
    setSubmitting(true);
    setCreateError(undefined);
    try {
      await onCreate(projectId, trimmed);
      onClose();
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  if (!presence.present) return null;
  return (
    <ComposerPopover
      anchorRef={anchorRef}
      className={`composer-popover biny-composer-popover biny-workspace-context-menu${presenceClass(presence.phase)}`}
      phase={presence.phase}
    >
      <div
        aria-label="选择 Git 分支"
        className="biny-workspace-context-menu-surface"
        onKeyDown={(event) => moveMenuFocus(event, searchRef.current)}
        role="menu"
      >
        <label className="biny-workspace-context-search">
          <Icon name="search" size={13} />
          <input
            aria-label="搜索或新建分支"
            disabled={submitting}
            onChange={(event) => { setQuery(event.target.value); setCreateError(undefined); }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              // 回车优先切换：同名分支 > 第一个匹配；只有没有任何匹配时才新建，避免筛选词误建分支。
              const target = exactBranch ?? filteredBranches[0];
              if (target) choose(target.name);
              else if (canCreate) void create();
            }}
            placeholder="搜索或新建分支"
            ref={searchRef}
            type="search"
            value={query}
          />
        </label>
        <div className="biny-workspace-context-options">
          {branchesLoading ? <div className="biny-workspace-context-menu-empty">正在读取本地分支…</div> : null}
          {!branchesLoading ? filteredBranches.map((branch) => {
            const selected = branch.name === currentBranch;
            const activate = (event: React.SyntheticEvent): void => {
              event.preventDefault();
              event.stopPropagation();
              choose(branch.name);
            };
            return (
              <button
                aria-checked={selected}
                className={`biny-workspace-context-option is-compact${selected ? " is-selected" : ""}`}
                key={branch.name}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  activate(event);
                }}
                onPointerDown={activate}
                role="menuitemradio"
                title={branch.name}
                type="button"
              >
                <Icon className="biny-workspace-context-option-icon" name="branch" size={14} />
                <span className="biny-workspace-context-option-text"><span>{branch.name}</span></span>
                {selected ? <Icon className="biny-workspace-context-option-check" name="check" size={14} /> : null}
              </button>
            );
          }) : null}
          {!branchesLoading && !filteredBranches.length && !canCreate ? <div className="biny-workspace-context-menu-empty">没有本地分支</div> : null}
        </div>
        {createError ? <div className="biny-workspace-context-menu-empty" role="alert">{createError}</div> : null}
        {canCreate ? (
          <div className="biny-workspace-context-menu-footer">
            <button
              aria-busy={submitting}
              className="biny-workspace-context-menu-action"
              disabled={submitting}
              onClick={() => { void create(); }}
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
                void create();
              }}
              role="menuitem"
              type="button"
            >
              <Icon name="add" size={14} />
              <span>创建并检出「<strong>{trimmed}</strong>」</span>
            </button>
          </div>
        ) : null}
      </div>
    </ComposerPopover>
  );
}

function moveMenuFocus(event: React.KeyboardEvent<HTMLElement>, search: HTMLInputElement | null): void {
  if (event.nativeEvent.isComposing || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled), [role="menuitem"]:not(:disabled)')];
  if (!items.length) return;
  event.preventDefault();
  event.stopPropagation();
  const active = document.activeElement as HTMLElement | null;
  const current = items.indexOf(active as HTMLButtonElement);
  if (event.key === "ArrowDown") {
    items[current < 0 ? 0 : Math.min(current + 1, items.length - 1)]?.focus();
  } else if (current <= 0) {
    search?.focus();
  } else {
    items[current - 1]?.focus();
  }
}

/** 菜单里的路径只作辨认用：家目录前缀收成 ~，完整路径放在悬停提示里。 */
function homeRelativePath(path: string): string {
  return path.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=$|[\\/])/u, "~");
}

function presenceClass(phase: "closed" | "opening" | "open" | "closing"): string {
  if (phase === "open") return " is-open";
  if (phase === "closing") return " is-closing";
  return "";
}
