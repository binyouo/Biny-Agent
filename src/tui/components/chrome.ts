import os from "node:os";
import path from "node:path";
import { type Component, type TUI, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { PermissionMode } from "../../permission/PermissionManager.js";
import type { ContextBudgetStatus } from "../../agent/context/types.js";
import type { TuiStatus } from "../types.js";
import { theme } from "../theme/index.js";
import { formatToolDuration } from "../transcriptText.js";
import type { McpStartupIndicator } from "../runtime/mcpStatus.js";

export interface FooterData {
  cwd: string;
  sessionId: string;
  viewingSessionId?: string;
  gitBranch?: string;
  modelLabel: string;
  thinkingLabel?: string;
  permissionMode: PermissionMode;
  contextUsedTokens?: number;
  contextMaxTokens?: number;
  contextSource?: "estimated" | "provider";
  cacheHitRate?: number;
  sessionCacheHitRate?: number;
  status?: TuiStatus;
}

export function footerUsageFromBudget(budget: ContextBudgetStatus): Pick<FooterData, "contextUsedTokens" | "contextMaxTokens" | "contextSource"> {
  return {
    contextUsedTokens: budget.usedTokens,
    contextMaxTokens: budget.contextWindow ?? budget.maxTokens,
    contextSource: budget.source
  };
}

const defaultHomeDirectory = os.homedir();

function sameFooterData(left: FooterData, right: FooterData): boolean {
  return left.cwd === right.cwd
    && left.sessionId === right.sessionId
    && left.viewingSessionId === right.viewingSessionId
    && left.gitBranch === right.gitBranch
    && left.modelLabel === right.modelLabel
    && left.thinkingLabel === right.thinkingLabel
    && left.permissionMode === right.permissionMode
    && left.contextUsedTokens === right.contextUsedTokens
    && left.contextMaxTokens === right.contextMaxTokens
    && left.contextSource === right.contextSource
    && left.cacheHitRate === right.cacheHitRate
    && left.sessionCacheHitRate === right.sessionCacheHitRate
    && left.status === right.status;
}

export class FooterComponent implements Component {
  private data: FooterData;
  private cachedWidth: number | undefined;
  private cachedLines: string[] | undefined;

  constructor(data: FooterData) {
    this.data = data;
  }

  setData(data: FooterData): void {
    if (sameFooterData(this.data, data)) return;
    this.data = data;
    this.cachedLines = undefined;
  }

  invalidate(): void {
    this.cachedLines = undefined;
  }

  render(width: number): string[] {
    if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
    const layout = footerLayout(this.data, width);
    const lines = [
      theme.fg("dim", layout.workspace),
      contextColorize(layout.contextPercent, layout.context)
        + theme.fg("dim", layout.meta.replace(this.data.permissionMode,
          this.data.permissionMode === "auto" || this.data.permissionMode === "full-access"
            ? theme.fg("warning", theme.bold(this.data.permissionMode)) : this.data.permissionMode))
        + theme.fg("dim", `${layout.gap}${layout.model}`)
    ];
    this.cachedWidth = width;
    this.cachedLines = lines;
    return lines;
  }
}

export function footerLayout(data: FooterData, width: number): {
  workspace: string;
  context: string;
  contextPercent: number | undefined;
  meta: string;
  gap: string;
  model: string;
} {
  const safeWidth = Math.max(1, Math.floor(width));

  const workspaceParts = [formatDisplayPath(data.cwd)];
  if (data.gitBranch) workspaceParts.push(`(${data.gitBranch})`);
  const session = shortSessionId(data.viewingSessionId ?? data.sessionId);
  const viewing = data.viewingSessionId !== undefined && data.viewingSessionId !== data.sessionId;
  if (session) workspaceParts.push(`• ${viewing ? "viewing " : ""}${session}`);
  const workspaceLabel = truncateToWidth(workspaceParts.join(" "), safeWidth, "…");
  const hints = visibleShortcutHints(shortcutHints(data.status ?? "idle"), Math.max(0, safeWidth - visibleWidth(workspaceLabel) - 3))
    .map((hint) => `${hint.key} ${hint.description}`).join(" · ");
  const workspace = hints
    ? `${workspaceLabel}${" ".repeat(safeWidth - visibleWidth(workspaceLabel) - visibleWidth(hints))}${hints}`
    : workspaceLabel;

  const percent = contextPercent(data.contextUsedTokens, data.contextMaxTokens);
  const context = truncateToWidth(formatContextUsage(data.contextUsedTokens, data.contextMaxTokens, data.contextSource), safeWidth, "…");

  const baseMeta = ` · ${data.permissionMode}`;
  const fullMetaParts: string[] = [data.permissionMode];
  if (data.cacheHitRate !== undefined) fullMetaParts.push(`CH ${String(Math.round(data.cacheHitRate * 100))}%`);
  if (data.sessionCacheHitRate !== undefined) fullMetaParts.push(`S-CH ${String(Math.round(data.sessionCacheHitRate * 100))}%`);
  const fullMeta = ` · ${fullMetaParts.join(" · ")}`;

  const model = data.thinkingLabel && data.thinkingLabel.toLowerCase() !== "off"
    ? `${data.modelLabel} • ${data.thinkingLabel.toLowerCase()}`
    : data.modelLabel;

  const modelWidth = visibleWidth(model);
  const meta = visibleWidth(context) + visibleWidth(fullMeta) + 2 + modelWidth <= safeWidth
    ? fullMeta
    : baseMeta;
  const leftWidth = visibleWidth(context) + visibleWidth(meta);
  if (leftWidth + 2 + modelWidth <= safeWidth) {
    return {
      workspace,
      context,
      contextPercent: percent,
      meta,
      gap: " ".repeat(safeWidth - leftWidth - modelWidth),
      model
    };
  }

  const available = Math.max(0, safeWidth - leftWidth - 1);
  const truncatedModel = available > 0 ? truncateToWidth(model, available, "…") : "";
  return {
    workspace,
    context,
    contextPercent: percent,
    meta: truncateToWidth(meta, Math.max(0, safeWidth - visibleWidth(context))),
    gap: truncatedModel ? " " : "",
    model: truncatedModel
  };
}

export function formatContextUsage(
  used: number | undefined,
  max: number | undefined,
  source?: "estimated" | "provider"
): string {
  if (used === undefined) return "ctx —";
  const prefix = source === "estimated" ? "~" : "";
  if (max === undefined || max <= 0) return `ctx ${prefix}${formatTokens(used)}`;
  return `ctx ${prefix}${String(contextPercent(used, max) ?? 0)}%/${formatTokens(max)}`;
}

export function formatTokens(count: number): string {
  if (count < 1000) return String(Math.max(0, Math.round(count)));
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${String(Math.round(count / 1000))}k`;
  if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  return `${String(Math.round(count / 1_000_000))}M`;
}

export function shortSessionId(sessionId: string): string {
  const trimmed = sessionId.trim();
  if (!trimmed) return "";
  const segments = trimmed.split("-").filter(Boolean);
  const tail = segments[segments.length - 1] ?? trimmed;
  if (segments.length > 1 && tail.length >= 4) return tail;
  return trimmed.length <= 10 ? trimmed : trimmed.slice(0, 8);
}

export function formatDisplayPath(cwd: string, homeDirectory = defaultHomeDirectory): string {
  if (cwd === homeDirectory) return "~";
  if (!cwd.startsWith(`${homeDirectory}${path.sep}`)) return cwd;
  return `~${path.sep}${path.relative(homeDirectory, cwd)}`;
}

function contextPercent(used: number | undefined, max: number | undefined): number | undefined {
  if (used === undefined || max === undefined || max <= 0) return undefined;
  return Math.min(999, Math.max(0, Math.round((used / max) * 100)));
}

function contextColorize(percent: number | undefined, text: string): string {
  if (percent !== undefined && percent > 90) return theme.fg("error", text);
  if (percent !== undefined && percent > 70) return theme.fg("warning", text);
  return theme.fg("dim", text);
}

export class StatusIndicatorComponent implements Component {
  private readonly ui: TUI;
  private readonly frames = ["•", "◦", "·", "◦"];
  private status: TuiStatus = "idle";
  private frameIndex = 0;
  private startedAtMs: number | undefined;
  private finishedDurationMs: number | undefined;
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  private exitHintTimer: ReturnType<typeof setTimeout> | undefined;
  private queuedCount = 0;
  private goal: { objective: string; status: string } | undefined;
  private mcpStartup: McpStartupIndicator | undefined;

  constructor(ui: TUI) {
    this.ui = ui;
  }

  setState(status: TuiStatus, startedAtMs?: number, finishedDurationMs?: number, requestRender = true): void {
    this.status = status;
    const active = status !== "idle";
    if (active) {
      if (this.startedAtMs === undefined) this.startedAtMs = startedAtMs ?? Date.now();
      this.finishedDurationMs = undefined;
      this.startTicker();
    } else {
      this.finishedDurationMs = finishedDurationMs;
      this.startedAtMs = undefined;
      if (this.mcpStartup?.loading) this.startTicker();
      else this.stopTicker();
    }
    if (requestRender) this.ui.requestRender();
  }

  setQueuedCount(count: number): void {
    this.queuedCount = count;
  }

  setGoal(goal: { objective: string; status: string } | undefined): void {
    this.goal = goal;
  }

  setMcpStatus(indicator?: McpStartupIndicator): void {
    this.mcpStartup = indicator;
    if (indicator?.loading || this.status !== "idle") this.startTicker();
    else this.stopTicker();
    this.ui.requestRender();
  }

  showExitHint(durationMs: number): void {
    if (this.exitHintTimer !== undefined) clearTimeout(this.exitHintTimer);
    this.exitHintTimer = setTimeout(() => {
      this.exitHintTimer = undefined;
      this.ui.requestRender();
    }, durationMs);
    this.ui.requestRender();
  }

  dispose(): void {
    if (this.exitHintTimer !== undefined) clearTimeout(this.exitHintTimer);
    this.exitHintTimer = undefined;
    this.stopTicker();
  }

  invalidate(): void {}

  render(width: number): string[] {
    if (this.exitHintTimer !== undefined) return [theme.fg("warning", truncateToWidth("Ctrl+C 再按一次退出", width, "…"))];
    const durationMs = this.startedAtMs === undefined
      ? this.finishedDurationMs
      : Math.max(0, Date.now() - this.startedAtMs);
    let message = statusMessage(
      this.status,
      durationMs,
      this.startedAtMs === undefined ? "✓" : this.frames[this.frameIndex] ?? "•"
    );
    if (this.queuedCount > 0) {
      const queue = `${this.queuedCount} queued`;
      message = message.includes(" · esc to interrupt")
        ? message.replace(" · esc to interrupt", ` · ${queue} · esc to interrupt`)
        : [message, queue].filter(Boolean).join(" · ");
    }
    if (this.goal) {
      const tone = this.goal.status === "completed" ? "success" : this.goal.status === "active" ? "accent" : "warning";
      const goal = theme.fg(tone, `Goal ${this.goal.status}`);
      message = [goal, message].filter(Boolean).join(" · ");
    }
    if (this.mcpStartup) {
      const indicator = this.mcpStartup.loading ? this.frames[this.frameIndex] ?? "•" : "!";
      const mcp = theme.fg(this.mcpStartup.tone, `${indicator} ${this.mcpStartup.message}`);
      message = [message, mcp].filter(Boolean).join(" · ");
    }
    if (this.goal) message = [message, this.goal.objective.replace(/\s+/gu, " ").trim()].filter(Boolean).join(" · ");
    if (!message) return [""];
    const rendered = this.status === "idle" && durationMs !== undefined
      ? statusDivider(message, width)
      : truncateToWidth(message, width, "…");
    return [statusColorize(this.status, rendered)];
  }

  private startTicker(): void {
    if (this.tickTimer !== undefined) return;
    this.tickTimer = setInterval(() => {
      this.frameIndex = (this.frameIndex + 1) % this.frames.length;
      this.ui.requestRender();
    }, 120);
  }

  private stopTicker(): void {
    if (this.tickTimer === undefined) return;
    clearInterval(this.tickTimer);
    this.tickTimer = undefined;
  }
}

export function statusMessage(status: TuiStatus, durationMs?: number, indicator = "•"): string {
  const duration = durationMs === undefined ? "" : ` (${formatToolDuration(durationMs)}`;
  const suffix = duration
    ? `${duration}${status === "thinking" || status === "running" ? " · esc to interrupt)" : ")"}`
    : status === "thinking" || status === "running" ? " (esc to interrupt)" : "";
  if (status === "thinking" || status === "running") return `${indicator} Working${suffix}`;
  if (status === "waiting_permission") return `${indicator} Waiting for approval${suffix}`;
  if (durationMs !== undefined) return `Worked for ${formatToolDuration(durationMs)}`;
  return "";
}

export function statusDivider(message: string, width: number): string {
  const safeWidth = Math.max(1, Math.floor(width));
  const labelWidth = safeWidth - 3;
  if (labelWidth <= 0) return "─".repeat(safeWidth);
  const label = truncateToWidth(message, labelWidth, "…");
  const remaining = Math.max(0, safeWidth - 3 - visibleWidth(label));
  return `─ ${label} ${"─".repeat(remaining)}`;
}

function statusColorize(status: TuiStatus, text: string): string {
  if (status === "waiting_permission") {
    return theme.fg("warning", text);
  }
  return theme.fg(status === "idle" ? "muted" : "thinkingText", text);
}

export interface ShortcutHint {
  key: string;
  description: string;
}

export function shortcutHints(status: TuiStatus): ShortcutHint[] {
  const busy = status === "thinking" || status === "running";
  const hints: ShortcutHint[] = [];
  if (status === "waiting_permission") {
    hints.push({ key: "enter", description: "answer" }, { key: "ctrl+o", description: "details" });
  } else if (busy) {
    hints.push({ key: "esc", description: "interrupt" }, { key: "enter", description: "queue" }, { key: "ctrl+s", description: "steer" });
  } else {
    hints.push({ key: "enter", description: "send" }, { key: "/", description: "commands" });
  }
  if (status !== "waiting_permission") hints.push({ key: "ctrl+o", description: "details" });
  hints.push(
    { key: "↑/↓", description: "history" },
    { key: "ctrl+c twice", description: "exit" }
  );
  return hints;
}

export function visibleShortcutHints(hints: readonly ShortcutHint[], width: number): ShortcutHint[] {
  const safeWidth = Math.max(1, Math.floor(width));
  const visible: ShortcutHint[] = [];
  let used = 0;
  for (const hint of hints) {
    const segment = visibleWidth(`${hint.key} ${hint.description}`) + (visible.length ? 3 : 0);
    if (used + segment > safeWidth) break;
    visible.push(hint);
    used += segment;
  }
  return visible;
}

export class WelcomeComponent implements Component {
  constructor(private readonly cwd: string, private readonly version: string | undefined) {}

  invalidate(): void {}

  render(width: number): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const inner = Math.max(1, safeWidth - 4);
    const hints = visibleShortcutHints(welcomeHints, inner);
    const content = [
      `${theme.fg("accent", theme.bold("Biny"))}${this.version ? theme.fg("dim", ` v${this.version}`) : ""}`,
      theme.fg("dim", `Workspace · ${formatDisplayPath(this.cwd)}`),
      theme.fg("muted", "A local agent is ready. Describe a task, or ask how to use and extend Biny."),
      hints.map((hint) => `${theme.fg("dim", hint.key)}${theme.fg("muted", ` ${hint.description}`)}`).join(theme.fg("muted", " · "))
    ];
    if (safeWidth < 6) return content.map((line) => truncateToWidth(line, safeWidth, "…"));
    return [
      theme.fg("borderMuted", `╭${"─".repeat(safeWidth - 2)}╮`),
      ...content.map((line) => {
        const text = truncateToWidth(line, inner, "…");
        return theme.fg("borderMuted", "│ ") + text + " ".repeat(inner - visibleWidth(text)) + theme.fg("borderMuted", " │");
      }),
      theme.fg("borderMuted", `╰${"─".repeat(safeWidth - 2)}╯`)
    ];
  }
}

export const welcomeHints: readonly ShortcutHint[] = [
  { key: "/help", description: "shortcuts" },
  { key: "/", description: "commands" },
  { key: "shift+enter", description: "newline" },
  { key: "esc", description: "interrupt" },
  { key: "ctrl+c twice", description: "exit" }
];
