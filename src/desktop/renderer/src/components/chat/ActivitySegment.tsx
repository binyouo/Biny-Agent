import React, { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import type { PermissionResult } from "../../../../../permission/PermissionManager.js";
import { activityPhases, groupSummary, phaseText, type ActivityStep } from "../../activityGroup.js";
import { useChatResponseSettings } from "../../chatResponseSettings.js";
import { formatLatencySeconds, phaseThinkingSeconds, thinkingDuration, toolDetailDefaultOpen } from "../../chatModel.js";
import { Collapse } from "../Collapse.js";
import { Icon } from "../Icon.js";
import { MarkdownContent } from "../MarkdownContent.js";
import { WidgetRenderer } from "../WidgetRenderer.js";
import { ToolCallCard } from "./ToolCallCard.js";
import { ToolResultImages } from "./ToolResultImages.js";

interface ActivitySegmentProps {
  steps: ActivityStep[];
  bulk?: { open: boolean };
  running: boolean;
  thinkingSeconds?: number;
  projectId: string;
  sessionId?: string;
  summaryReady?: boolean;
  onPreviewFile(path: string): void;
  onOpenExternal(url: string): void;
  onResolvePermission?(requestId: string, result: PermissionResult): Promise<void>;
}

export const ActivitySegment = memo(function ActivitySegment({
  steps, running, bulk, thinkingSeconds, projectId, sessionId, summaryReady, onPreviewFile, onOpenExternal, onResolvePermission
}: ActivitySegmentProps): React.JSX.Element | null {
  const { collapseThinking, toolDetailExpansion } = useChatResponseSettings();
  const phases = activityPhases(steps);
  const summary = groupSummary(phases, running, thinkingSeconds);
  const tools = steps.flatMap(step => step.kind === "tool" ? [step.tool] : []);
  const [toolChoices, setToolChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const defaultOpen = running || (!collapseThinking && summary.thinking > 0);
  const defaultOpenRef = useRef(new Map<string, boolean>());
  const toggleKeyRef = useRef(new Map<string, string>());
  const toggleTool = useCallback((id: string) => {
    setToolChoices(current => {
      const key = toggleKeyRef.current.get(id) ?? id;
      const next = new Map(current);
      const fallback = defaultOpenRef.current.get(key) ?? false;
      next.set(key, !(current.get(key) ?? fallback));
      return next;
    });
  }, []);
  const [choice, setChoice] = useState<{ open: boolean; bulk?: ActivitySegmentProps["bulk"] }>();
  const [previous, setPrevious] = useState({ running, collapseThinking });
  if (previous.running !== running || previous.collapseThinking !== collapseThinking) {
    setPrevious({ running, collapseThinking });
    setChoice(undefined);
  }
  const open = summary.waiting || ((choice?.bulk === bulk ? choice?.open : undefined) ?? bulk?.open ?? defaultOpen);
  const allThinking = phases.every(phase => phase.kind === "thinking");
  const bodyId = useId();
  const section = useRef<HTMLElement>(null);
  const [generatedTitle, setGeneratedTitle] = useState<string>();
  const rootCalls = phases.flatMap(phase => phase.items.flatMap(({ step }) => step.kind === "tool" ? [step.tool] : []));
  const anchor = rootCalls.length > 1 ? rootCalls[0]?.id : undefined;
  useEffect(() => {
    setGeneratedTitle(undefined);
    const element = section.current;
    if (!summaryReady || running || !element || !sessionId || !anchor || !window.biny?.activitySummary || typeof IntersectionObserver === "undefined") return;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void window.biny.activitySummary(projectId, sessionId, anchor).then(titles => {
        if (active) setGeneratedTitle(titles[anchor]);
      }).catch(() => undefined);
    });
    observer.observe(element);
    return () => { active = false; observer.disconnect(); };
  }, [summaryReady, running, anchor, projectId, sessionId]);
  const links = { projectId, onPreviewFile, onOpenExternal };
  const defaultOpenById = new Map<string, boolean>();
  const toggleKeyByToolId = new Map<string, string>();
  for (const step of steps) {
    if (step.kind !== "tool") continue;
    defaultOpenById.set(step.id, defaultOpen && running && toolDetailDefaultOpen(step.tool.tool, toolDetailExpansion));
    toggleKeyByToolId.set(step.tool.id, step.id);
  }
  useEffect(() => {
    defaultOpenRef.current = defaultOpenById;
    toggleKeyRef.current = toggleKeyByToolId;
  });
  if (!phases.length) return null;

  return (
    <section ref={section} className={`chat-activity${open ? " is-open" : ""}`} data-activity-anchor="" data-running={summary.live || undefined}>
      <button className="chat-activity-summary" type="button" data-activity-toggle="" aria-expanded={open}
        data-all-thinking={allThinking || undefined} data-live={summary.live || summary.waiting || undefined}
        aria-controls={bodyId} disabled={summary.waiting} onClick={() => setChoice({ open: !open, bulk })}>
        {summary.live ? <span aria-hidden="true" className="chat-activity-spinner" /> : <Icon name={tools.length ? "wrench" : "brain"} size={14} />}
        <span className="chat-activity-verb" role={summary.live ? "status" : undefined}>{generatedTitle ?? summary.title}</span>
        <span className="chat-activity-rest">{!generatedTitle ? summary.detail : null}{summary.startedAt !== undefined ? <Elapsed start={summary.startedAt} /> : null}</span>
        <span className="chat-activity-chevron"><Icon name="chevron" size={12} /></span>
      </button>
      <Collapse className="chat-activity-collapse" open={open}>
        <div id={bodyId}>
          {open ? <div className="chat-activity-rail">
            {phases.map((phase, index) => <div className="chat-activity-phase" key={phase.items[0]!.step.id}>
              {phase.kind === "thinking" ? (
                <ThinkingText {...links} text={phaseText(phase)} showLabel={!allThinking && !(running && index === phases.length - 1)} seconds={phaseThinkingSeconds(phase) ?? (summary.thinking === 1 ? thinkingSeconds : undefined)} />
              ) : phase.items.map(({ step }) => {
                if (step.kind !== "tool") return null;
                const key = step.id;
                const show = toolChoices.get(key) ?? defaultOpenById.get(key) ?? false;
                return <ToolCallCard {...links} key={step.id} tool={step.tool} open={show}
                  onToggle={toggleTool} onResolvePermission={onResolvePermission} />;
              })}
            </div>)}
          </div> : null}
        </div>
      </Collapse>
      {tools.map(tool => <ToolResultImages key={tool.id} result={tool.result} />)}
      {tools.filter(tool => tool.tool === "WidgetRenderer").map(tool => <WidgetRenderer key={`widget-${tool.id}`} tool={tool} running={running} onOpenExternal={onOpenExternal} />)}
    </section>
  );
}, (previous, next) => previous.running === next.running
  && previous.summaryReady === next.summaryReady
  && previous.bulk === next.bulk
  && previous.thinkingSeconds === next.thinkingSeconds
  && previous.sessionId === next.sessionId
  && previous.projectId === next.projectId
  && previous.onOpenExternal === next.onOpenExternal
  && previous.onPreviewFile === next.onPreviewFile
  && previous.onResolvePermission === next.onResolvePermission
  && previous.steps.length === next.steps.length
  && previous.steps.every((step, index) => step === next.steps[index]));

function Elapsed({ start }: { start: number }): React.JSX.Element {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return <>{` · ${formatLatencySeconds(now - start)} 秒`}</>;
}

const ThinkingText = memo(function ThinkingText({ text, showLabel, seconds, ...links }: Pick<ActivitySegmentProps, "projectId" | "onPreviewFile" | "onOpenExternal"> & {
  text: string;
  showLabel: boolean;
  seconds?: number;
}): React.JSX.Element {
  const time = thinkingDuration(seconds);
  return <div className="chat-activity-thinking">
    {showLabel ? <div className="chat-think-label"><span className="chat-think-label-verb">已思考</span>{time ? <span className="chat-think-label-time">{time}</span> : null}</div> : null}
    <div className="chat-think-body"><MarkdownContent {...links} breaks content={text} variant="is-thinking" /></div>
  </div>;
});
