import { activityToolRow, buildActivityPhases, formatLatencySeconds, phaseLabel, phaseThinkingSeconds, toolDescription, type ActivityPhase, type ActivityPhaseItem } from "./chatModel.js";
import { reasoningDetailText } from "./reasoningPresentation.js";
import type { TimelineReasoningStep, TimelineStep, TimelineTool, TimelineToolStep } from "./sessionTimeline.js";
import { toolCallTree } from "./toolCallTree.js";

export type ActivityStep = TimelineToolStep | TimelineReasoningStep;

// 只有一段思考时才能用整轮思考耗时补足缺失值。
export function singleThinkingSeconds(steps: readonly TimelineStep[], durationMs?: number): number | undefined {
  return durationMs !== undefined && steps.filter(step => step.kind === "reasoning" && !step.notice).length === 1 ? durationMs / 1000 : undefined;
}

/** separate 指出还要单独成行的工具；项目对话派出的事在 MyGo 里是一张卡片。 */
export function executionEntries(steps: readonly TimelineStep[], separate: (tool: TimelineTool) => boolean = () => false): (TimelineStep | ActivityStep[])[] {
  const entries: (TimelineStep | ActivityStep[])[] = [];
  for (const step of steps) {
    if ((step.kind === "tool" && step.tool.tool !== "Task" && step.tool.tool !== "AskUserQuestion" && !separate(step.tool))
      || (step.kind === "reasoning" && step.notice !== "compaction")) {
      const last = entries.at(-1);
      if (Array.isArray(last)) last.push(step);
      else entries.push([step]);
    } else entries.push(step);
  }
  return entries;
}

/** 脚本内部调用只出现在父调用详情里。 */
export function activityPhases(steps: readonly ActivityStep[]): ActivityPhase[] {
  const calls = new Map(toolCallTree(steps.flatMap(step => step.kind === "tool" ? [step.tool] : [])).map(tool => [tool.id, tool]));
  return buildActivityPhases(steps.flatMap<ActivityPhaseItem>((step, index) => {
    if (step.kind !== "tool") return [{ step, index }];
    const tool = calls.get(step.tool.id);
    return tool ? [{ step: { ...step, tool }, index }] : [];
  }));
}

const FRAGMENT_MAX_CHARS = 32;
const isFragment = (text: string): boolean => text.length <= FRAGMENT_MAX_CHARS && !text.includes("\n");
const opensParagraph = (text: string): boolean => /^\s*(\*\*|#)/u.test(text);

function joinReasoningParts(texts: readonly string[]): string {
  let out = "";
  let prev: string | undefined;
  for (const text of texts) {
    if (!text) continue;
    if (prev === undefined) out = text;
    else if (out.endsWith("\n") || text.startsWith("\n")) out += text;
    else if (!opensParagraph(text) && (isFragment(prev) || isFragment(text))) out += text;
    else out += `\n\n${text}`;
    prev = text;
  }
  return out;
}

export function phaseText(phase: ActivityPhase): string {
  return joinReasoningParts(phase.items.flatMap(({ step }) => step.kind === "reasoning" ? [reasoningDetailText(step)] : []));
}

export function waitsForPermission(tool: TimelineTool): boolean {
  return [tool, ...(tool.children ?? [])].some(({ permission }) => permission && !permission.resolved);
}

const toolDescriptionCache = new WeakMap<TimelineTool, string | undefined>();
function cachedToolDescription(tool: TimelineTool): string | undefined {
  if (toolDescriptionCache.has(tool)) return toolDescriptionCache.get(tool);
  const value = toolDescription(tool);
  toolDescriptionCache.set(tool, value);
  return value;
}

const toolRowCache = new WeakMap<TimelineTool, ReturnType<typeof activityToolRow>>();
function cachedToolRow(tool: TimelineTool): ReturnType<typeof activityToolRow> {
  const cached = toolRowCache.get(tool);
  if (cached) return cached;
  const value = activityToolRow(tool);
  toolRowCache.set(tool, value);
  return value;
}

const toolPathCache = new WeakMap<TimelineTool, string | undefined>();
function cachedToolPath(tool: TimelineTool): string | undefined {
  if (toolPathCache.has(tool)) return toolPathCache.get(tool);
  const value = tool.fileChange?.path ?? tool.path ?? (tool.display?.kind === "file_io" ? tool.display.path : undefined)
    ?? (tool.args as { path?: string } | null)?.path;
  toolPathCache.set(tool, value);
  return value;
}

export function groupSummary(phases: ActivityPhase[], running: boolean, thinkingSeconds?: number) {
  const counts = new Map<string, number>();
  const files = new Set<string>();
  const spans: [number, number][] = [];
  let duration = 0;
  let tools = 0;
  let description: string | undefined;
  let thinking = 0;
  let waiting = false;
  let liveStep = 0;
  let thinkingLive = false;
  let startedAt: number | undefined;
  for (const phase of phases) {
    if (phase.kind === "thinking") {
      thinking++;
      thinkingLive ||= running && phase.items.some(({ step }) => step.kind === "reasoning" && !step.completed);
    }
    for (const { step } of phase.items) {
      const start = Date.parse((step.kind === "tool" ? step.tool.timestamp : step.startedAt) ?? "");
      const ms = step.kind === "tool" ? step.tool.durationMs : step.durationMs;
      if (Number.isFinite(start)) startedAt = Math.min(startedAt ?? start, start);
      if (ms !== undefined && Number.isFinite(ms) && ms > 0) {
        if (Number.isFinite(start)) spans.push([start, start + ms]);
        else duration += ms;
      }
      if (step.kind !== "tool") continue;
      const tool = step.tool;
      tools++;
      if (tools === 1) description = cachedToolDescription(tool);
      waiting ||= waitsForPermission(tool);
      if (running && (tool.status === "running" || tool.status === "waiting")) liveStep = tools;
      const edit = tool.tool === "Edit" || tool.tool === "Write" || tool.tool === "apply_patch";
      if (edit) {
        const path = cachedToolPath(tool);
        if (typeof path === "string" && path && tool.status === "success") {
          files.add(path);
          continue;
        }
      }
      const verb = phase.kind === "exploring" ? "查看" : edit ? "修改"
        : phase.kind === "running" || tool.tool === "run_script" || tool.tool === "exec" ? "运行" : cachedToolRow(tool).verb;
      counts.set(verb, (counts.get(verb) ?? 0) + 1);
    }
  }
  // 并行调用只计一次重叠时间，缺少时间戳时使用各步骤自身的耗时。
  let end = -Infinity;
  for (const [start, finish] of spans.sort((a, b) => a[0] - b[0])) {
    duration += Math.max(0, finish - Math.max(start, end));
    end = Math.max(end, finish);
  }
  const live = liveStep > 0 || thinkingLive;
  const singleTitle = tools === 1 && !waiting && !live ? description : undefined;
  const activePhase = liveStep ? phases.findLast(phase => phase.items.some(({ step }) =>
    step.kind === "tool" && (step.tool.status === "running" || step.tool.status === "waiting"))) : undefined;
  const activeLabel = activePhase && phaseLabel(activePhase, true);
  const title = waiting ? "等待你批准" : liveStep ? activeLabel?.verb ?? "执行中" : thinkingLive ? "思考中"
    : tools ? singleTitle || `用了 ${tools} 个工具` : "已思考";
  const parts: string[] = [];
  if (activeLabel?.rest && !waiting) parts.push(activeLabel.rest);
  else if (!live && tools && !singleTitle) {
    for (const [verb, count] of counts) parts.push(`${verb} ${count}`);
    if (files.size) parts.push(`修改 ${files.size} 个文件`);
    if (thinking) parts.push(`思考 ${thinking}`);
    if (duration > 0) parts.push(duration < 50 ? `${duration}ms` : `${formatLatencySeconds(duration)} 秒`);
  } else if (!live && !tools && phases[0]) {
    const seconds = phaseThinkingSeconds(phases[0]) ?? thinkingSeconds;
    if (seconds && seconds > 0) parts.push(seconds < 0.05 ? "不足 0.1 秒" : `${Math.round(seconds * 10) / 10} 秒`);
  }
  return { title, detail: parts.join(" · "), waiting, live, thinking, startedAt: liveStep && !waiting ? startedAt : undefined };
}
