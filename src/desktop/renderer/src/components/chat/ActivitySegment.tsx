import { useChatResponseSettings } from "../../chatResponseSettings.js";
import { useSteadyValue } from "./useSteadyValue.js";
import React, { memo, useCallback, useMemo, useState } from "react";
import type { PermissionResult } from "../../../../../permission/PermissionManager.js";
import {
  buildActivityPhases,
  phaseLabel,
  phaseThinkingSeconds,
  type ActivityPhase,
  type ActivityPhaseItem,
  type ActivityPhaseKind,
  type ActivityPhaseLabel,
} from "../../chatModel.js";
import type { IconName } from "../Icon.js";
import { reasoningDetailText, reasoningExpandable, reasoningSummaryLine } from "../../reasoningPresentation.js";
import type { TimelineReasoningStep, TimelineToolStep } from "../../sessionTimeline.js";
import { Icon } from "../Icon.js";
import { MarkdownContent } from "../MarkdownContent.js";
import { toolCallTree } from "../../toolCallTree.js";
import { ToolCallCard } from "./ToolCallCard.js";
import { Collapse } from "../Collapse.js";
import { ToolResultImages } from "./ToolResultImages.js";
import { WidgetRenderer } from "../WidgetRenderer.js";

export type ActivitySegmentStep = TimelineToolStep | TimelineReasoningStep;

function SteadyText({ text }: { text: string }): React.JSX.Element {
  return <>{useSteadyValue(text, text)}</>;
}

const PHASE_ICONS: Record<ActivityPhaseKind, IconName> = {
  thinking: "brain",
  exploring: "search",
  making: "edit",
  running: "terminal",
  generic: "wrench",
};

const MAX_VISIBLE_PHASES = 8;

interface ActivitySegmentProps {
  steps: ActivitySegmentStep[];
  running: boolean;
  thinkingSeconds?: number;
  projectId: string;
  onPreviewFile(path: string): void;
  onOpenExternal(url: string): void;
  onResolvePermission?(requestId: string, result: PermissionResult): Promise<void>;
}

export const ActivitySegment = memo(function ActivitySegment({
  steps,
  running,
  thinkingSeconds,
  projectId,
  onPreviewFile,
  onOpenExternal,
  onResolvePermission,
}: ActivitySegmentProps): React.JSX.Element | null {
  const { collapseThinking } = useChatResponseSettings();
  const items: ActivityPhaseItem[] = useMemo(
    () => {
      const calls = toolCallTree(steps.flatMap(step => step.kind === "tool" ? [step.tool] : []));
      const byId = new Map(calls.map(tool => [tool.id, tool]));
      return steps.flatMap<ActivityPhaseItem>((step, index) => {
        if (step.kind !== "tool") return [{ step, index }];
        const tool = byId.get(step.tool.id);
        return tool ? [{ step: { ...step, tool }, index }] : [];
      });
    },
    [steps]
  );
  const phases = useMemo(() => buildActivityPhases(items), [items]);
  const segmentKey = steps[0]?.id ?? "activity";
  const [openTools, setOpenTools] = useState<ReadonlySet<string>>(() => new Set());
  const toggleTool = useCallback((id: string) => setOpenTools(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  const forcedToolIds = useMemo(() => {
    const ids = new Set<string>();
    for (const { step } of items) {
      if (step.kind === "tool" && [step.tool, ...(step.tool.children ?? [])].some(tool => tool.permission && !tool.permission.resolved)) ids.add(step.tool.id);
    }
    return ids;
  }, [items]);
  const pendingPhaseIndex = forcedToolIds.size > 0
    ? phases.findIndex((phase) => phase.items.some(({ step }) => step.kind === "tool" && forcedToolIds.has(step.tool.id)))
    : -1;

  const isLive = (phase: ActivityPhase): boolean => running && phase.items.some(({ step }) =>
    step.kind === "reasoning" ? !step.completed : step.kind === "tool" && (step.tool.status === "running" || step.tool.status === "waiting")
  );
  const labelFor = (phase: ActivityPhase, seconds?: number) => {
    if (running && phase.items.some(({ step }) => step.kind === "tool" && forcedToolIds.has(step.tool.id))) {
      return { verb: "等待确认", rest: "" };
    }
    return phaseLabel(phase, isLive(phase), seconds);
  };
  const activePhase = phases.findLast(isLive);
  const toolSteps = useMemo(
    () => steps.filter((step): step is Extract<ActivitySegmentStep, { kind: "tool" }> => step.kind === "tool"),
    [steps]
  );
  const allThinking = phases.length > 0 && phases.every((phase) => phase.kind === "thinking");
  const thinkingPhaseCount = phases.filter((phase) => phase.kind === "thinking").length;
  const secondsForThinkingPhase = (phase: ActivityPhase): number | undefined =>
    phaseThinkingSeconds(phase) ?? (thinkingPhaseCount === 1 ? thinkingSeconds : undefined);

  const thinkingIndex = phases.findLastIndex((phase) => phase.kind === "thinking");
  const defaultPhase = !collapseThinking && thinkingIndex >= 0 ? thinkingIndex : null;
  const [selection, setSelection] = useState<{ running: boolean; collapsed: boolean; phase: number | null; timeline: boolean }>({ running, collapsed: collapseThinking, phase: defaultPhase, timeline: !collapseThinking && allThinking });
  if (selection.running !== running || selection.collapsed !== collapseThinking) {
    const keepOpenAfterRun = selection.running && !running && openTools.size > 0;
    setSelection({
      running,
      collapsed: collapseThinking,
      phase: keepOpenAfterRun ? null : defaultPhase,
      timeline: keepOpenAfterRun || (!collapseThinking && allThinking)
    });
  }
  const timelineMode = running || (selection.running === running && selection.timeline);
  const selectedPhase = pendingPhaseIndex >= 0 ? pendingPhaseIndex
    : running ? phases.length - 1 : selection.running === running ? selection.phase : null;
  const railOpen = timelineMode || selectedPhase !== null;
  const close = (): void => setSelection({ running, collapsed: collapseThinking, phase: null, timeline: false });
  const openTimeline = (): void => setSelection({ running, collapsed: collapseThinking, phase: null, timeline: true });
  const openPhase = (index: number): void => setSelection({ running, collapsed: collapseThinking, phase: selectedPhase === index ? null : index, timeline: false });

  if (phases.length === 0) return null;

  const openPhaseOrNull = selectedPhase !== null && selectedPhase >= 0 ? phases[selectedPhase] : null;
  const hiddenCount = Math.max(0, phases.length - MAX_VISIBLE_PHASES);

  const pureThinkingSeconds = allThinking ? secondsForThinkingPhase(phases[0]!) : undefined;
  const headerLabel = openPhaseOrNull && !timelineMode
    ? labelFor(openPhaseOrNull, secondsForThinkingPhase(openPhaseOrNull))
    : activePhase ? labelFor(activePhase) : null;

  return (
    <section className={`chat-activity${railOpen ? " is-open" : ""}`} data-activity-anchor="" data-running={running || undefined}>
      <div className="chat-activity-header">
        <div className={`chat-activity-avatars${phases.length > 1 ? " is-stacked" : ""}`}>
          {hiddenCount > 0 ? (
            <button
              aria-label={`${String(hiddenCount)} 个更早阶段`}
              className="chat-phase-avatar is-overflow"
              data-activity-toggle=""
              disabled={running}
              key={`${segmentKey}-avatar-overflow`}
              onClick={openTimeline}
              title={`${String(hiddenCount)} 个更早阶段（含思考与工具），点击查看时间线`}
              type="button"
            >+{String(hiddenCount)}</button>
          ) : null}
          {phases.slice(hiddenCount).map((phase, visibleIndex) => {
            const index = hiddenCount + visibleIndex;
            const isOpen = selectedPhase === index;
            const isAlive = running && index === phases.length - 1 && isLive(phase);
            return (
              <button
                aria-label={labelFor(phase).verb}
                data-activity-toggle=""
                disabled={running}
                className={`chat-phase-avatar${isOpen ? " is-active" : ""}${isAlive ? " is-alive" : ""}`}
                key={`${segmentKey}-avatar-${String(index)}`}
                onClick={() => openPhase(index)}
                style={phases.length > 1 ? { marginLeft: visibleIndex === 0 ? (hiddenCount > 0 ? 6 : 0) : -7, zIndex: isOpen || isAlive ? 50 : visibleIndex + 1 } : undefined}
                type="button"
              >
                <Icon name={PHASE_ICONS[phase.kind]} size={12} />
              </button>
            );
          })}
        </div>
        {running ? (
          <span className={`chat-activity-label${activePhase && forcedToolIds.size === 0 ? " chat-shimmer-text" : ""}`} role="status">
            <SteadyText text={headerLabel ? `${headerLabel.verb}${headerLabel.rest ? ` ${headerLabel.rest}` : ""}` : ""} />
          </span>
        ) : (
          <>
            <button aria-expanded={railOpen} className="chat-activity-summary" data-activity-toggle="" onClick={() => railOpen ? close() : openTimeline()} type="button">
              {allThinking ? (
                <>
                  <span className="chat-activity-verb">已思考</span>
                  {pureThinkingSeconds !== undefined ? <span className="chat-activity-rest"> {String(pureThinkingSeconds)} 秒</span> : null}
                </>
              ) : headerLabel ? (
                <>
                  <span className="chat-activity-verb">{headerLabel.verb}</span>
                  {headerLabel.rest ? <span className="chat-activity-rest"> {headerLabel.rest}</span> : null}
                </>
              ) : <span className="chat-activity-verb">用了 {String(toolSteps.length)} 个工具</span>}
            </button>
            {!allThinking && phases.length > 1 ? (
              <button
                aria-label="时间线视图"
                aria-expanded={timelineMode}
                aria-pressed={timelineMode}
                className={`chat-activity-mode${timelineMode ? " is-active" : ""}`}
                data-activity-toggle=""
                onClick={() => timelineMode ? setSelection({ running, collapsed: collapseThinking, phase: phases.length - 1, timeline: false }) : openTimeline()}
                title="时间线视图"
                type="button"
              ><Icon name="list-tree" size={14} /></button>
            ) : null}
            <button
              aria-expanded={railOpen}
              aria-label={railOpen ? "收起活动" : "展开活动"}
              className="chat-activity-chevron"
              data-activity-toggle=""
              onClick={() => railOpen ? close() : openTimeline()}
              type="button"
            ><Icon name="chevron" size={14} /></button>
          </>
        )}
      </div>
      <Collapse className="chat-activity-collapse" open={railOpen}>
        {railOpen ? <div className="chat-activity-rail">
          {timelineMode || !openPhaseOrNull
            ? phases.map((phase, index) => {
              const label = labelFor(phase, secondsForThinkingPhase(phase));
              return (
                <div className="chat-activity-phase" key={`${segmentKey}-phase-${String(index)}`}>
                  <PhaseBody
                    compact={{ label, live: isLive(phase) }}
                    onOpenExternal={onOpenExternal}
                    onPreviewFile={onPreviewFile}
                    onResolvePermission={onResolvePermission}
                    phase={phase}
                    openTools={openTools}
                    onToggleTool={toggleTool}
                    projectId={projectId}
                    segmentKey={segmentKey}
                  />
                </div>
              );
            })
            : (
              <PhaseBody
                key={openPhaseOrNull?.items[0]?.step.id}
                onOpenExternal={onOpenExternal}
                onPreviewFile={onPreviewFile}
                onResolvePermission={onResolvePermission}
                phase={openPhaseOrNull}
                openTools={openTools}
                onToggleTool={toggleTool}
                projectId={projectId}
                segmentKey={segmentKey}
              />
            )}
        </div> : null}
      </Collapse>
      {toolSteps.map(({ tool }) => <ToolResultImages key={tool.id} result={tool.result} />)}
      {toolSteps.filter(({ tool }) => tool.tool === "WidgetRenderer").map(({ tool }) => <WidgetRenderer key={`widget-${tool.id}`} tool={tool} running={running} onOpenExternal={onOpenExternal} />)}
    </section>
  );
}, (previous, next) => previous.running === next.running
  && previous.thinkingSeconds === next.thinkingSeconds
  && previous.projectId === next.projectId
  && previous.onOpenExternal === next.onOpenExternal
  && previous.onPreviewFile === next.onPreviewFile
  && previous.onResolvePermission === next.onResolvePermission
  && previous.steps.length === next.steps.length
  && previous.steps.every((step, index) => step === next.steps[index]));

const PhaseBody = memo(function PhaseBody({
  phase,
  compact,
  openTools,
  onToggleTool,
  segmentKey,
  projectId,
  onPreviewFile,
  onOpenExternal,
  onResolvePermission,
}: {
  phase: ActivityPhase;
  compact?: { label: ActivityPhaseLabel; live: boolean };
  openTools: ReadonlySet<string>;
  onToggleTool(id: string): void;
  segmentKey: string;
  projectId: string;
  onPreviewFile(path: string): void;
  onOpenExternal(url: string): void;
  onResolvePermission?(requestId: string, result: PermissionResult): Promise<void>;
}): React.JSX.Element | null {
  if (phase.kind === "thinking") {
    const text = phase.items
      .map(({ step }) => step.kind === "reasoning" ? reasoningDetailText(step) : "")
      .filter(Boolean)
      .join("\n\n");
    if (compact) {
      return (
        <ThinkingChip
          label={compact.label}
          live={compact.live}
          onOpenExternal={onOpenExternal}
          onPreviewFile={onPreviewFile}
          projectId={projectId}
          text={text}
        />
      );
    }
    if (!text) return null;
    return (
      <div className="chat-activity-thinking">
        <MarkdownContent
          content={text}
          onOpenExternal={onOpenExternal}
          onPreviewFile={onPreviewFile}
          projectId={projectId}
          variant="is-thinking"
        />
      </div>
    );
  }
  return (
    <>
      {phase.items.map(({ step }) => {
        if (step.kind !== "tool") return null;
        return (
          <ToolCallCard
            key={`${segmentKey}-row-${step.id}`}
            onOpenExternal={onOpenExternal}
            onPreviewFile={onPreviewFile}
            onResolvePermission={onResolvePermission}
            projectId={projectId}
            tool={step.tool}
            open={openTools.has(step.tool.id)}
            onToggle={onToggleTool}
          />
        );
      })}
    </>
  );
});

const ThinkingChip = memo(function ThinkingChip({
  label,
  live,
  text,
  projectId,
  onPreviewFile,
  onOpenExternal,
}: {
  label: ActivityPhaseLabel;
  live: boolean;
  text: string;
  projectId: string;
  onPreviewFile(path: string): void;
  onOpenExternal(url: string): void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const expandable = !live && reasoningExpandable(text);
  const head = (
    <>
      <span className={`chat-think-label${live ? " chat-shimmer-text" : ""}`}>{label.verb}</span>
      {label.rest ? <span className="chat-think-time">{label.rest}</span> : null}
      <span className="chat-think-summary">{reasoningSummaryLine(text, live ? "live" : "settled")}</span>
      {expandable ? <span aria-hidden="true" className="chat-think-chevron"><Icon name="chevron" size={12} /></span> : null}
    </>
  );
  if (!expandable) return <div className={`chat-think-chip${live ? " is-live" : ""}`}>{head}</div>;
  return (
    <div className={`chat-think${open ? " is-open" : ""}`}>
      <button className="chat-think-chip" aria-expanded={open} data-activity-toggle="" onClick={() => setOpen(current => !current)} type="button">{head}</button>
      {open ? (
        <div className="chat-activity-thinking">
          <MarkdownContent
            content={text}
            onOpenExternal={onOpenExternal}
            onPreviewFile={onPreviewFile}
            projectId={projectId}
            variant="is-thinking"
          />
        </div>
      ) : null}
    </div>
  );
});
