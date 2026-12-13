/**
 * 输入框的工具与技能菜单。
 *
 * 工具页签：顶部「自动 / 全选 / 全不选」，内置工具按四个分组列出，会话开启的 MCP 服务器各成一组；
 * 底部可折叠的 MCP 区开关服务器。技能页签按来源分组。搜索框与页签在面板底部。
 * 工具选择与 MCP 服务器、列表布局随会话保存；技能手选只作用于下一轮回复，由 Composer 负责恢复默认。
 * 菜单只列有独立选择价值的工具；未列出的工具仍可由自动选择或工具搜索使用。
 */
import { useTooltip } from "@astryxdesign/core/Tooltip";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { CapabilitySelectionValue, SessionToolSelection } from "../../../../../agent/capabilitySelection.js";
import type { DesktopMcpServerSummary, DesktopSkillCatalogEntry, DesktopToolCatalogEntry } from "../../../../protocol.js";
import { toolDisplayName, toolPresentation } from "../../../../../tools/presentation.js";
import { useClosingPresence } from "../../useClosingPresence.js";
import { Icon, type IconName } from "../Icon.js";
import { ComposerPopover } from "./ComposerPopover.js";
import { applyCapabilityNames, groupSelectionState, isCapabilitySelected, setMcpServersEnabled, toggleCapabilityName } from "./capabilitySelectionLogic.js";
import { skillSelectionCount, toolSelectionCount } from "./capabilitySelectionView.js";
import { compareCapabilitySkills, compareCapabilityTools, isSelectableMcpTool, MENU_TOOL_GROUPS, menuToolNames, shouldShowToolInCapabilityMenu, skillCapabilityGroupId, SKILL_CAPABILITY_GROUPS } from "./capabilityVisibility.js";
import type { HoverMenuHandlers } from "./useHoverMenu.js";

type CapabilityTab = "tools" | "skills";

interface MenuEntry { name: string; label: string; detail: string; badge?: string }
interface MenuGroup { key: string; label: string; icon: IconName; mcp?: boolean; entries: MenuEntry[] }

export function CapabilitiesMenu({ anchorRef, focusOnOpen, hover, onChangeSkills, onChangeTools, onOpenMcpSettings, onRefreshCatalog, open, projectId, resourceRevision, skillSelection, skills, toolSelection, tools }: {
  anchorRef: React.RefObject<HTMLElement | null>;
  /** 点击或键盘打开时聚焦搜索框；悬停展开不抢输入框焦点。 */
  focusOnOpen: boolean;
  hover: HoverMenuHandlers;
  onChangeSkills(next: CapabilitySelectionValue): void;
  onChangeTools(next: SessionToolSelection): void;
  onOpenMcpSettings?(): void;
  onRefreshCatalog?(): void;
  open: boolean;
  projectId?: string;
  resourceRevision?: number;
  skillSelection: CapabilitySelectionValue;
  skills: DesktopSkillCatalogEntry[];
  toolSelection: SessionToolSelection;
  tools: DesktopToolCatalogEntry[];
}): React.JSX.Element | null {
  const presence = useClosingPresence(open);
  const [tab, setTab] = useState<CapabilityTab>("tools");
  const [query, setQuery] = useState("");
  const [mcpOpen, setMcpOpen] = useState(false);
  const [mcpServers, setMcpServers] = useState<DesktopMcpServerSummary[]>();
  const [mcpBusy, setMcpBusy] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef(0);
  useEffect(() => () => { requestRef.current += 1; }, []);

  useEffect(() => {
    if (open && focusOnOpen && presence.phase === "open") searchRef.current?.focus({ preventScroll: true });
  }, [focusOnOpen, open, presence.phase]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const loadMcpServers = useCallback(async (): Promise<void> => {
    if (!projectId) return;
    const request = ++requestRef.current;
    setMcpBusy(true);
    try {
      const snapshot = await window.biny.mcpSnapshot(projectId);
      if (request === requestRef.current) setMcpServers(snapshot.servers.filter((server) => server.enabled));
    } catch {
      // 读不到连接状态时保留上次列表；连接诊断在 MCP 设置页查看。
    } finally {
      if (request === requestRef.current) setMcpBusy(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (open && mcpOpen) void loadMcpServers();
  }, [loadMcpServers, open, mcpOpen, resourceRevision]);

  const refreshMcp = (): void => {
    void loadMcpServers();
    onRefreshCatalog?.();
  };

  const enabledServers = toolSelection.mcpServers;
  const mcpToolsByServer = useMemo(() => {
    const byServer = new Map<string, DesktopToolCatalogEntry[]>();
    for (const tool of tools) {
      if (!isSelectableMcpTool(tool)) continue;
      const server = tool.namespace?.name ?? "";
      byServer.set(server, [...(byServer.get(server) ?? []), tool]);
    }
    return byServer;
  }, [tools]);
  const allToolNames = useMemo(() => menuToolNames(tools, enabledServers), [tools, enabledServers]);
  const allSkillNames = useMemo(() => [...skills].sort(compareCapabilitySkills).map((skill) => skill.ref), [skills]);
  const normalized = query.trim().toLocaleLowerCase();
  const toolGroups = useMemo(() => buildToolGroups(tools, enabledServers, mcpToolsByServer, normalized), [tools, enabledServers, mcpToolsByServer, normalized]);
  const skillGroups = useMemo(() => buildSkillGroups(skills, normalized), [skills, normalized]);

  if (!presence.present) return null;

  const toolsTab = tab === "tools";
  const layout = toolSelection.layout ?? "list";
  const setTools = (tools: CapabilitySelectionValue): void => { onChangeTools({ ...toolSelection, tools }); };
  const setServers = (servers: readonly string[], enabled: boolean): void => {
    const serverTools = servers.flatMap((server) => (mcpToolsByServer.get(server) ?? []).map((tool) => tool.name));
    onChangeTools(setMcpServersEnabled(toolSelection, servers, enabled, serverTools, allToolNames));
  };
  const value = toolsTab ? toolSelection.tools : skillSelection;
  const allNames = toolsTab ? allToolNames : allSkillNames;
  const change = (next: CapabilitySelectionValue): void => { if (toolsTab) setTools(next); else onChangeSkills(next); };
  const groups = toolsTab ? toolGroups : skillGroups;
  const toolCount = toolSelectionCount(toolSelection.tools, enabledServers, allToolNames);
  const skillCount = skillSelectionCount(skillSelection, allSkillNames);

  return (
    <ComposerPopover
      anchorRef={anchorRef}
      className={`t-dropdown composer-popover biny-composer-popover capabilities-menu ${presenceClass(presence.phase)}`}
      onPointerEnter={hover.onPointerEnter}
      onPointerLeave={hover.onPointerLeave}
      phase={presence.phase}
    >
      <div aria-label="工具与技能" className="capabilities-panel" role="dialog">
        {toolsTab ? (
          <div className="capabilities-head">
            <div className="capabilities-head-buttons">
              <button aria-pressed={value === "auto"} className="capabilities-pill is-primary" onClick={() => change("auto")} type="button">自动</button>
              <button className="capabilities-pill is-secondary" onClick={() => change([...allNames])} type="button">全选</button>
              <button className="capabilities-pill is-ghost" onClick={() => change([])} type="button">全不选</button>
            </div>
            {value === "auto" ? <p className="capabilities-head-desc">让 Biny 根据你的消息自动选择最相关的工具。</p> : null}
          </div>
        ) : (
          <div className="capabilities-head">
            <div className="capabilities-head-links">
              <button aria-pressed={value === "auto"} onClick={() => change("auto")} type="button">自动</button>
              <span aria-hidden="true">|</span>
              <button onClick={() => change([...allNames])} type="button">全选</button>
              <span aria-hidden="true">|</span>
              <button onClick={() => change([])} type="button">清除全部</button>
            </div>
            {value === "auto" ? <p className="capabilities-head-desc"><Icon name="wand" size={12} />AI 自动选择相关技能</p> : null}
          </div>
        )}
        <div aria-label={toolsTab ? "工具列表" : "技能列表"} className={`capabilities-scroll${toolsTab && layout === "grid" ? " is-grid" : ""}`} role="group">
          {groups.map((group) => {
            const names = group.entries.map((entry) => entry.name);
            const state = value === "auto" ? "none" : groupSelectionState(value, names);
            return (
              <div className="capability-group" key={group.key}>
                <div className="capability-group-head">
                  <span className="capability-group-title">
                    <Icon name={group.icon} size={14} />
                    <span>{group.label}</span>
                    {group.mcp ? <span className="capability-group-chip">MCP</span> : null}
                  </span>
                  {toolsTab ? (
                    <HintButton
                      className="capability-group-toggle"
                      hint={state === "all" ? "全不选该分类" : "全选该分类"}
                      onClick={() => change(applyCapabilityNames(value === "auto" ? [] : value, names, allNames, state !== "all"))}
                    >
                      <Icon name={state === "all" ? "square-minus" : "square-check"} size={14} />
                    </HintButton>
                  ) : null}
                </div>
                {toolsTab && layout === "grid" ? (
                  <div className="capability-tiles">
                    {group.entries.map((entry) => (
                      <HintButton
                        ariaChecked={value !== "auto" && isCapabilitySelected(value, entry.name)}
                        className="capability-tile"
                        hint={`${entry.label}：${entry.detail}`}
                        key={entry.name}
                        label={entry.label}
                        onClick={() => change(toggleCapabilityName(value, entry.name, allNames))}
                        role="checkbox"
                      >
                        <Icon name={group.mcp ? "plug" : toolIcon(entry.name, group.icon)} size={16} />
                      </HintButton>
                    ))}
                  </div>
                ) : group.entries.map((entry) => (
                  <button
                    aria-checked={value !== "auto" && isCapabilitySelected(value, entry.name)}
                    className="capability-row"
                    key={entry.name}
                    onClick={() => change(toggleCapabilityName(value, entry.name, allNames))}
                    role="checkbox"
                    type="button"
                  >
                    <span className="capability-check"><Icon name="check" size={11} /></span>
                    <span className="capability-row-copy">
                      <strong>{entry.label}{entry.badge ? <span className="capability-row-badge">{entry.badge}</span> : null}</strong>
                      <small>{entry.detail}</small>
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
          {groups.length === 0 ? <p className="capabilities-empty">{toolsTab ? "没有匹配的工具" : normalized ? "没有匹配的技能" : "暂无可用技能"}</p> : null}
        </div>
        {toolsTab ? (
          <div className="capabilities-mcp">
            <div className="capabilities-mcp-head">
              <button aria-expanded={mcpOpen} className="capabilities-mcp-toggle" onClick={() => setMcpOpen((current) => !current)} type="button">
                <Icon className="capabilities-mcp-chevron" name="chevron" size={14} />
                <Icon name="plug" size={14} />
                <span>MCP 服务器</span>
                {enabledServers.length ? <span className="capabilities-mcp-count">{enabledServers.length}</span> : null}
              </button>
              <HintButton className={`capabilities-mcp-action${mcpBusy ? " is-spinning" : ""}`} hint="刷新 MCP 服务器" onClick={refreshMcp}>
                <Icon name="refresh" size={14} />
              </HintButton>
              {onOpenMcpSettings ? (
                <HintButton className="capabilities-mcp-action" hint="打开 MCP 设置" onClick={onOpenMcpSettings}>
                  <Icon name="settings" size={14} />
                </HintButton>
              ) : null}
            </div>
            <div className="capabilities-mcp-collapse" data-open={mcpOpen ? "true" : undefined} inert={!mcpOpen}>
              <div className="capabilities-mcp-body">
                <p className="capabilities-mcp-desc">选择要为此对话启用的 MCP 服务器。</p>
                {mcpServers === undefined ? (
                  mcpBusy ? <p className="capabilities-loading" role="status"><span className="capabilities-spinner" /></p> : null
                ) : mcpServers.length === 0 ? (
                  <div className="capabilities-mcp-empty">
                    <Icon name="server" size={18} />
                    <span>未安装 MCP 服务器</span>
                    {onOpenMcpSettings ? <button className="capabilities-pill is-secondary" onClick={onOpenMcpSettings} type="button">安装服务器</button> : null}
                  </div>
                ) : (
                  <>
                    <div className="capabilities-head-buttons">
                      <button className="capabilities-pill is-secondary" onClick={() => setServers(mcpServers.map((server) => server.name), true)} type="button">全选</button>
                      <button className="capabilities-pill is-ghost" onClick={() => setServers(enabledServers, false)} type="button">清除全部</button>
                    </div>
                    <div className="capabilities-mcp-rows">
                      {mcpServers.map((server) => {
                        const checked = enabledServers.includes(server.name);
                        const failed = server.state === "disconnected" && Boolean(server.lastError);
                        return (
                          <div className="capabilities-mcp-row" key={server.name}>
                            <button aria-checked={checked} aria-label={server.name} className="capabilities-switch" onClick={() => setServers([server.name], !checked)} role="switch" type="button" />
                            {server.state === "connecting"
                              ? <span aria-label="连接中" className="capabilities-spinner" role="status" />
                              : <Icon className={`capabilities-mcp-state is-${failed ? "error" : server.state}`} name={server.state === "connected" ? "circle-check-big" : failed ? "circle-alert" : "server"} size={13} />}
                            <span className="capabilities-mcp-name">{server.name}</span>
                            {failed ? <span className="capabilities-mcp-error">错误</span> : null}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        ) : null}
        <div className="capabilities-footer">
          <label className="capabilities-search">
            <Icon name="search" size={13} />
            <input aria-label="搜索工具与技能" onChange={(event) => setQuery(event.target.value)} placeholder="搜索工具与技能…" ref={searchRef} type="search" value={query} />
          </label>
          <div aria-label="能力类型" className="capabilities-tabs" role="tablist">
            <button aria-selected={toolsTab} className="capabilities-tab" onClick={() => setTab("tools")} role="tab" type="button">
              工具{toolCount ? <small>{toolCount}</small> : null}
            </button>
            <button aria-selected={!toolsTab} className="capabilities-tab" onClick={() => setTab("skills")} role="tab" type="button">
              技能{skillCount ? <small>{skillCount}</small> : null}
            </button>
            {toolsTab ? (
              <HintButton className="capabilities-layout" hint="切换布局" label="切换布局" onClick={() => onChangeTools({ ...toolSelection, layout: layout === "grid" ? "list" : "grid" })}>
                <Icon name={layout === "grid" ? "layout-list" : "layout-grid"} size={15} />
              </HintButton>
            ) : null}
          </div>
        </div>
      </div>
    </ComposerPopover>
  );
}

/** 带悬停说明的图标按钮；不用原生 title，提示与 Composer 其他按钮一致。 */
function HintButton({ ariaChecked, children, className, hint, label, onClick, role }: {
  ariaChecked?: boolean;
  children: ReactNode;
  className: string;
  hint: string;
  label?: string;
  onClick(): void;
  role?: "checkbox";
}): React.JSX.Element {
  const tooltip = useTooltip({ delay: 150, focusTrigger: "auto", placement: "above" });
  const setRef = useCallback((element: HTMLButtonElement | null): void => { tooltip.ref(element); }, [tooltip]);
  return (
    <>
      <button aria-checked={ariaChecked} aria-describedby={tooltip.describedBy} aria-label={label ?? hint} className={className} onClick={onClick} ref={setRef} role={role} type="button">
        {children}
      </button>
      {tooltip.renderTooltip(hint)}
    </>
  );
}

function toolIcon(name: string, fallback: IconName): IconName {
  switch (name) {
    case "WebSearch": return "search";
    case "WebFetch": return "globe";
    case "Glob": return "folder-open";
    case "Grep": return "text-search";
    case "Read": return "file-text";
    case "Edit":
    case "apply_patch": return "file-pen";
    case "Write": return "file";
    case "Bash": return "terminal";
    case "ProcessStatus": return "activity";
    case "KillShell": return "stop";
    case "Task": return "bot";
    case "Skill": return "wand";
    case "WidgetRenderer": return "chart";
    default: return fallback;
  }
}

function matches(query: string, ...parts: Array<string | undefined>): boolean {
  return !query || parts.join(" ").toLocaleLowerCase().includes(query);
}

/** 四个内置分组在前，会话开启的 MCP 服务器各成一组跟在后面；无匹配的分组不显示。 */
function buildToolGroups(tools: DesktopToolCatalogEntry[], servers: readonly string[], mcpToolsByServer: ReadonlyMap<string, DesktopToolCatalogEntry[]>, query: string): MenuGroup[] {
  const builtin = [...tools].filter(shouldShowToolInCapabilityMenu).sort(compareCapabilityTools);
  const groups: MenuGroup[] = MENU_TOOL_GROUPS.map((group) => ({
    key: group.id,
    label: group.label,
    icon: group.icon,
    entries: builtin
      .filter((tool) => toolPresentation(tool.name)?.group === group.id)
      .map((tool) => ({ name: tool.name, label: toolDisplayName(tool.name), detail: toolPresentation(tool.name)?.detail ?? tool.description }))
      .filter((entry) => matches(query, entry.label, entry.detail, entry.name))
  }));
  for (const server of servers) {
    groups.push({
      key: `mcp:${server}`,
      label: server,
      icon: "server",
      mcp: true,
      entries: [...(mcpToolsByServer.get(server) ?? [])]
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((tool) => ({ name: tool.name, label: tool.name.startsWith(`${server}__`) ? tool.name.slice(server.length + 2) : tool.name, detail: tool.description || "MCP 工具" }))
        .filter((entry) => matches(query, entry.label, entry.detail, server))
    });
  }
  return groups.filter((group) => group.entries.length > 0);
}

function buildSkillGroups(skills: DesktopSkillCatalogEntry[], query: string): MenuGroup[] {
  const buckets = new Map<string, MenuEntry[]>();
  for (const skill of [...skills].sort(compareCapabilitySkills)) {
    const detail = skill.description || "暂无描述";
    if (!matches(query, skill.name, detail)) continue;
    const license = typeof skill.frontmatter.license === "string" && skill.frontmatter.license.length <= 15 ? skill.frontmatter.license : undefined;
    const groupId = skillCapabilityGroupId(skill);
    buckets.set(groupId, [...(buckets.get(groupId) ?? []), { name: skill.ref, label: skill.name, detail, badge: license }]);
  }
  return SKILL_CAPABILITY_GROUPS.flatMap((group) => {
    const entries = buckets.get(group.id);
    return entries ? [{ key: `skill:${group.id}`, label: group.label, icon: group.icon, entries }] : [];
  });
}

function presenceClass(phase: "closed" | "opening" | "open" | "closing"): string {
  if (phase === "open") return "is-open";
  if (phase === "closing") return "is-closing";
  return "";
}
