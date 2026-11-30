import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { ContextBudgetStatus } from "../../../../agent/context/types.js";
import { isTerminalRunEvent, type AgentHostEvent } from "../../../../runtime/agentEvents.js";
import type {
  DesktopAgentEventEnvelope,
  DesktopSessionDocument,
  DesktopSessionWriterConflict,
  DesktopSessionSummary,
  DesktopRecipeSuggestion,
  DesktopWorkspaceSnapshot
} from "../../../protocol.js";
import { createSessionEventBuffer } from "./sessionEventBuffer.js";
import { appendLiveTimelineEvents, liveTimelineEvents } from "../sessionTimeline.js";
import { createDesktopEventBatcher } from "./desktopEventBatcher.js";
import { applyUpdatesToSidebarSessions, applyUpdatesToWorkspace, hasContextStatus } from "./desktopState.js";
import { invalidateToolOptimizationStats } from "../components/settings/toolOptimizationState.js";

export interface RecipeNotice extends DesktopRecipeSuggestion {
  sessionId: string;
}

export interface SkillExtractionCardState {
  sessionId: string;
  runId: string;
  stage: "extracting" | "saving" | "done" | "failed";
  skillName?: string;
  skillDescription?: string;
  updated?: boolean;
}

interface DesktopEventBridgeOptions {
  onRuntimeProjectionChanged?(): Promise<void>;
  activeProjectIdRef: { current: string | undefined };
  selectedSessionIdRef: { current: string | undefined };
  documentRef: RefObject<DesktopSessionDocument | undefined>;
  readSessionCatalog(projectId: string, sessionIds: string[]): Promise<(allowPublish: boolean) => void>;
  onError(error: unknown): void;
  setContextBudget: Dispatch<SetStateAction<ContextBudgetStatus | undefined>>;
  setDocument: Dispatch<SetStateAction<DesktopSessionDocument | undefined>>;
  setRecipeNotices: Dispatch<SetStateAction<RecipeNotice[]>>;
  setSkillExtraction: Dispatch<SetStateAction<SkillExtractionCardState | undefined>>;
  setWriterConflict: Dispatch<SetStateAction<DesktopSessionWriterConflict | undefined>>;
  setSidebarSessions: Dispatch<SetStateAction<DesktopSessionSummary[]>>;
  setWorkspace: Dispatch<SetStateAction<DesktopWorkspaceSnapshot | undefined>>;
  onGenerationStarted(): void;
  onGenerationError(message: string): void;
  onCompactionStarted?(runId: string): void;
  onCompactionFailed?(error: string, cancelled: boolean, runId: string): void;
}

export function useDesktopEventBridge({
  onRuntimeProjectionChanged,
  activeProjectIdRef,
  selectedSessionIdRef,
  documentRef,
  readSessionCatalog,
  onError,
  setContextBudget,
  setDocument,
  setRecipeNotices,
  setSkillExtraction,
  setWriterConflict,
  setSidebarSessions,
  setWorkspace,
  onGenerationStarted,
  onGenerationError,
  onCompactionStarted,
  onCompactionFailed
}: DesktopEventBridgeOptions): (projectId: string) => void {
  const projectRefreshEpochs = useRef(new Map<string, number>());
  const pendingEvents = useRef(createSessionEventBuffer<DesktopAgentEventEnvelope>());
  const replaySelectedEvents = useRef<(() => void) | undefined>(undefined);
  const invalidateProjectRefresh = useCallback((projectId: string): void => {
    projectRefreshEpochs.current.set(projectId, (projectRefreshEpochs.current.get(projectId) ?? 0) + 1);
  }, []);
  const [pendingRefresh, setPendingRefresh] = useState<{
    document: DesktopSessionDocument;
    isCurrent(): boolean;
  }>();

  useEffect(() => {
    let active = true;
    let documentRefreshGeneration = 0;
    const refreshTimers = new Map<string, {
      timer: ReturnType<typeof setTimeout>;
      sessionIds: Set<string>;
      documentSessionIds: Set<string>;
    }>();
    const projectRefreshOrder = new Map<string, { issued: number; applied: number }>();

    const scheduleRefresh = (projectId: string, sessionId: string, refreshDocument = true): void => {
      const existing = refreshTimers.get(projectId);
      if (existing) clearTimeout(existing.timer);
      const sessionIds = existing?.sessionIds ?? new Set<string>();
      const documentSessionIds = existing?.documentSessionIds ?? new Set<string>();
      sessionIds.add(sessionId);
      if (refreshDocument) documentSessionIds.add(sessionId);
      const timer = setTimeout(() => {
        refreshTimers.delete(projectId);
        const epoch = projectRefreshEpochs.current.get(projectId) ?? 0;
        const order = projectRefreshOrder.get(projectId) ?? { issued: 0, applied: 0 };
        projectRefreshOrder.set(projectId, order);
        const request = ++order.issued;
        void readSessionCatalog(projectId, [...sessionIds]).then(async (publishCatalog) => {
          if (!active) return;
          if ((projectRefreshEpochs.current.get(projectId) ?? 0) !== epoch) {
            for (const id of sessionIds) scheduleRefresh(projectId, id, documentSessionIds.has(id));
            return;
          }
          const selectedSessionId = selectedSessionIdRef.current;
          const refreshSelectedDocument = activeProjectIdRef.current === projectId && selectedSessionId !== undefined
            && documentSessionIds.has(selectedSessionId);
          const allowPublish = request > order.applied;
          if (allowPublish) {
            order.applied = request;
          }
          publishCatalog(allowPublish);
          if (refreshSelectedDocument && selectedSessionId) {
            const generation = ++documentRefreshGeneration;
            const requestedDocument = documentRef.current;
            const refreshedDocument = await window.biny.openSession(projectId, selectedSessionId);
            const isCurrent = (): boolean => active && documentRefreshGeneration === generation
              && activeProjectIdRef.current === projectId
              && selectedSessionIdRef.current === selectedSessionId && documentRef.current === requestedDocument;
            if (isCurrent()) setPendingRefresh({ document: refreshedDocument, isCurrent });
          }
        }).catch((error: unknown) => { if (active) onError(error); });
      }, 260);
      refreshTimers.set(projectId, { timer, sessionIds, documentSessionIds });
    };

    const flushSelectedEvents = (projectBatch: DesktopAgentEventEnvelope[]): void => {
      const currentSessionId = selectedSessionIdRef.current;
      const currentEvents: AgentHostEvent[] = [];
      const doc = documentRef.current;
      for (const envelope of projectBatch) {
        const event = envelope.event;
        if (event === undefined || event.type === "session.title") continue;
        if (currentSessionId !== undefined && event.sessionId === currentSessionId
          && doc?.session.id === currentSessionId) currentEvents.push(event);
        else if (event.sessionId !== undefined) pendingEvents.current.hold(event.sessionId, envelope);
      }
      if (currentSessionId && doc?.session.id === currentSessionId) {
        if (doc.events.length > 0 || doc.liveEvents.length > 0) {
          pendingEvents.current.take(currentSessionId, true);
        } else {
          const drained = pendingEvents.current.take(currentSessionId)
            .map((envelope) => envelope.event)
            .filter((event): event is AgentHostEvent => event !== undefined);
          currentEvents.unshift(...drained);
        }
        if (!currentEvents.length) return;
        const recipeNotices = currentEvents.filter((event) => event.type === "recipe.ready");
        if (recipeNotices.length) {
          setRecipeNotices((current) => {
            const seen = new Set(current.map((notice) => notice.id));
            const fresh = recipeNotices
              .filter((event) => !seen.has(event.recipe.id))
              .map((event) => ({ ...event.recipe, sessionId: currentSessionId }));
            return fresh.length ? [...current, ...fresh] : current;
          });
        }
        for (const event of currentEvents) {
          if (event.type === "run.started") setSkillExtraction(undefined);
          if (event.type === "skill_extraction.updated") {
            if (event.stage === "analyzing") continue;
            if (event.stage === "skipped") {
              setSkillExtraction((current) => current?.sessionId === event.sessionId && current.runId === event.runId
                ? undefined : current);
              continue;
            }
            setSkillExtraction({
              sessionId: currentSessionId,
              runId: event.runId,
              stage: event.stage,
              skillName: event.skillName,
              skillDescription: event.skillDescription,
              updated: event.updated
            });
          }
        }
        const timelineSource = recipeNotices.length || currentEvents.some((event) => event.type === "skill_extraction.updated")
          ? currentEvents.filter((event) => event.type !== "recipe.ready" && event.type !== "skill_extraction.updated")
          : currentEvents;
        const timelineEvents = liveTimelineEvents(timelineSource);
        if (timelineEvents.length) {
          setDocument((current) => current?.session.id === currentSessionId
            ? { ...current, liveEvents: appendLiveTimelineEvents(current.liveEvents, timelineEvents) }
            : current);
        }
        const contextEvents = currentEvents.filter(hasContextStatus);
        const latestContext = contextEvents.at(-1);
        if (latestContext) setContextBudget(latestContext.context.budget);
        for (const event of currentEvents) {
          if (event.type === "run.started") {
            onGenerationStarted();
          }
          if (event.type === "run.failed") onGenerationError(event.error.trim() || "生成失败，请重试。");
          if (event.type === "run.incomplete" || event.type === "run.blocked") onGenerationError(event.reason.trim() || "生成失败，请重试。");
          if (event.type === "compact.started") onCompactionStarted?.(event.runId);
          if (event.type === "compact.failed") onCompactionFailed?.(event.error, event.cancelled, event.runId);
        }
      }
    };
    replaySelectedEvents.current = () => flushSelectedEvents([]);

    const flushEvents = (batch: DesktopAgentEventEnvelope[]): void => {
      setSidebarSessions((current) => applyUpdatesToSidebarSessions(current, batch));
      const activeProjectId = activeProjectIdRef.current;
      const projectBatch = activeProjectId
        ? batch.filter((envelope) => envelope.projectId === activeProjectId)
        : [];
      if (projectBatch.length) {
        if (projectBatch.some(({ event, snapshot }) => {
          const sessionId = event?.sessionId ?? snapshot.info.sessionId;
          if (sessionId !== selectedSessionIdRef.current) return false;
          return !event || isTerminalRunEvent(event)
            || (event.type === "tool.completed" || event.type === "tool.failed")
              && (event.tool === "TodoWrite" || event.tool === "PlanDraft" || event.tool === "PlanStart"
                || event.tool === "PlanUpdate" || event.tool === "GoalUpdate");
        })) {
          void onRuntimeProjectionChanged?.().catch(onError);
        }
        setWorkspace((current) => current && current.project.id === activeProjectId
          ? applyUpdatesToWorkspace(current, projectBatch)
          : current);
      }

      flushSelectedEvents(projectBatch);

      if (batch.some(({ event }) => event && isTerminalRunEvent(event))) invalidateToolOptimizationStats(window.biny);

      for (const envelope of batch) {
        const event = envelope.event;
        if (!event && envelope.snapshot.state?.kind === "idle") {
          scheduleRefresh(envelope.projectId, envelope.snapshot.info.sessionId);
        }
        if (event && (isTerminalRunEvent(event) || event.type === "session.title" || event.type === "compact.completed" || event.type === "compact.failed")) {
          scheduleRefresh(envelope.projectId, event.sessionId, event.type !== "session.title");
        }
      }
    };

    const batcher = createDesktopEventBatcher(flushEvents);
    const unsubscribe = window.biny.onAgentEvent(batcher.push);
    return () => {
      active = false;
      replaySelectedEvents.current = undefined;
      unsubscribe();
      batcher.dispose();
      for (const { timer } of refreshTimers.values()) clearTimeout(timer);
      refreshTimers.clear();
    };
  }, [activeProjectIdRef, documentRef, readSessionCatalog, onError, selectedSessionIdRef, setContextBudget, setDocument, setRecipeNotices, setSkillExtraction, setSidebarSessions, setWorkspace, onGenerationError, onGenerationStarted, onCompactionStarted, onCompactionFailed, onRuntimeProjectionChanged]);

  useEffect(() => { replaySelectedEvents.current?.(); });

  useEffect(() => {
    if (!pendingRefresh) return;
    if (pendingRefresh.isCurrent()) {
      setDocument(pendingRefresh.document);
      setWriterConflict(pendingRefresh.document.writerConflict);
    }
    setPendingRefresh(undefined);
  }, [pendingRefresh, setDocument, setWriterConflict]);

  return invalidateProjectRefresh;
}
