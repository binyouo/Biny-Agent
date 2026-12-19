import type { ContextStatus } from "../../../../agent/context/types.js";
import type { ModelRuntimeInfo } from "../../../../llm/ModelManager.js";
import { isTerminalRunEvent, type AgentHostEvent } from "../../../../runtime/agentEvents.js";
import type { SessionEvent } from "../../../../session/recorder.js";
import { readReportedCacheUsage, reportedCacheTokenValue } from "../../../../session/metadata.js";
import { publicUserMessage } from "../../../../session/publicMessage.js";
import type {
  DesktopAgentEventEnvelope,
  DesktopProject,
  DesktopSessionDocument,
  DesktopSessionSummary,
  DesktopWorkspaceSnapshot
} from "../../../protocol.js";

export function applyUpdatesToWorkspace(
  workspace: DesktopWorkspaceSnapshot,
  updates: DesktopAgentEventEnvelope[]
): DesktopWorkspaceSnapshot {
  const projectUpdates = updates.filter((update) => update.projectId === workspace.project.id);
  if (!projectUpdates.length) return workspace;
  const sessions = applyUpdatesToProjectSessions(workspace.project.id, workspace.sessions, projectUpdates);
  const sameRunState = (
    left: DesktopWorkspaceSnapshot["runtime"] | undefined,
    right: DesktopWorkspaceSnapshot["runtime"] | undefined
  ): boolean => {
    if (left === right) return true;
    if (!left || !right) return false;
    if (left.permissionMode !== right.permissionMode) return false;
    if (left.state.kind !== right.state.kind) return false;
    if (left.state.kind === "runs" && right.state.kind === "runs") {
      if (left.state.activeRun?.runId !== right.state.activeRun?.runId
        || left.state.activeRun?.sessionId !== right.state.activeRun?.sessionId
        || left.state.activeRun?.status !== right.state.activeRun?.status
        || left.state.pendingPermission?.requestId !== right.state.pendingPermission?.requestId
        || left.state.pendingPermission?.sessionId !== right.state.pendingPermission?.sessionId) return false;
    } else if (left.state.kind === "maintenance" && right.state.kind === "maintenance") {
      if (left.state.operation !== right.state.operation) return false;
    }
    if (left.info.sessionId !== right.info.sessionId
      || left.info.provider !== right.info.provider
      || left.info.modelAlias !== right.info.modelAlias
      || left.info.modelLabel !== right.info.modelLabel
      || left.info.thinking !== right.info.thinking
      || left.info.reasoningLabel !== right.info.reasoningLabel) return false;
    if ((left.queuedMessages?.length ?? 0) !== (right.queuedMessages?.length ?? 0)) return false;
    if (left.queuedMessages && right.queuedMessages) {
      for (let i = 0; i < left.queuedMessages.length; i++) {
        if (left.queuedMessages[i]?.messageId !== right.queuedMessages[i]?.messageId
          || left.queuedMessages[i]?.content !== right.queuedMessages[i]?.content) return false;
      }
    }
    if (left.resourceReadiness?.revision !== right.resourceReadiness?.revision
      || left.resourceReadiness?.state !== right.resourceReadiness?.state) return false;
    if (left.sessionGoal?.objective !== right.sessionGoal?.objective
      || left.sessionGoal?.status !== right.sessionGoal?.status) return false;
    if ((left.backgroundProcesses?.length ?? 0) !== (right.backgroundProcesses?.length ?? 0)) return false;
    if (left.backgroundProcesses && right.backgroundProcesses) {
      for (let i = 0; i < left.backgroundProcesses.length; i++) {
        if (left.backgroundProcesses[i]?.processId !== right.backgroundProcesses[i]?.processId
          || left.backgroundProcesses[i]?.state !== right.backgroundProcesses[i]?.state) return false;
      }
    }
    return true;
  };
  const isPureStreamDelta = (event: AgentHostEvent | undefined): boolean =>
    event !== undefined && (event.type === "assistant.delta" || event.type === "reasoning.delta"
      || event.type === "tool.input" || event.type === "tool.progress");

  let runtime = workspace.runtime;
  let sessionRuntimes = workspace.sessionRuntimes;
  let copiedSessionRuntimes = false;
  const writableSessionRuntimes = (): NonNullable<DesktopWorkspaceSnapshot["sessionRuntimes"]> => {
    if (!copiedSessionRuntimes) {
      sessionRuntimes = { ...sessionRuntimes };
      copiedSessionRuntimes = true;
    }
    return sessionRuntimes!;
  };
  let previousPrimarySnapshot = workspace.runtime;
  for (const update of projectUpdates) {
    const snapshot = update.snapshot;
    if (!snapshot) continue;
    const pureDelta = isPureStreamDelta(update.event);
    if (update.primary !== false) {
      if (!pureDelta || !sameRunState(runtime, snapshot)) runtime = snapshot;
    }
    if (
      update.primary !== false
      && snapshot.state.kind === "idle"
      && previousPrimarySnapshot?.state.kind === "maintenance"
      && previousPrimarySnapshot.info.sessionId !== snapshot.info.sessionId
      && sessionRuntimes?.[previousPrimarySnapshot.info.sessionId] === previousPrimarySnapshot
    ) {
      delete writableSessionRuntimes()[previousPrimarySnapshot.info.sessionId];
    }
    const sessionId = update.sessionId ?? snapshot.info.sessionId;
    if (sessionId) {
      const existing = sessionRuntimes && Object.hasOwn(sessionRuntimes, sessionId) ? sessionRuntimes[sessionId] : undefined;
      if (!pureDelta || !sameRunState(existing, snapshot)) {
        Object.defineProperty(writableSessionRuntimes(), sessionId, {
          value: snapshot, enumerable: true, writable: true, configurable: true
        });
      }
    }
    if (update.primary !== false && (!pureDelta || !sameRunState(previousPrimarySnapshot, snapshot))) {
      previousPrimarySnapshot = snapshot;
    }
  }
  if (sessions === workspace.sessions && runtime === workspace.runtime && !copiedSessionRuntimes) {
    return workspace;
  }
  return {
    ...workspace,
    sessions,
    runtime,
    sessionRuntimes,
    permissionMode: workspace.permissionMode
  };
}

function affectsSidebarSession(event: AgentHostEvent | undefined): boolean {
  return event !== undefined && (event.type === "message.user" || event.type === "run.started"
    || event.type === "permission.requested" || event.type === "permission.resolved" || isTerminalRunEvent(event));
}

export function applyUpdatesToSidebarSessions(
  sessions: DesktopSessionSummary[],
  updates: DesktopAgentEventEnvelope[]
): DesktopSessionSummary[] {
  const relevantUpdates = updates.filter((update) => affectsSidebarSession(update.event));
  if (!relevantUpdates.length) return sessions;
  const sessionsByProject = new Map<string, DesktopSessionSummary[]>();
  for (const session of sessions) {
    const group = sessionsByProject.get(session.projectId) ?? [];
    group.push(session);
    sessionsByProject.set(session.projectId, group);
  }
  const updatesByProject = new Map<string, DesktopAgentEventEnvelope[]>();
  for (const update of relevantUpdates) {
    const group = updatesByProject.get(update.projectId) ?? [];
    group.push(update);
    updatesByProject.set(update.projectId, group);
  }
  let changed = false;
  for (const [projectId, projectUpdates] of updatesByProject) {
    const current = sessionsByProject.get(projectId) ?? [];
    const next = applyUpdatesToProjectSessions(projectId, current, projectUpdates);
    if (next !== current) { changed = true; sessionsByProject.set(projectId, next); }
  }
  return changed ? [...sessionsByProject.values()].flat() : sessions;
}

export function replaceProjectSessions(
  sessions: DesktopSessionSummary[],
  projectId: string,
  projectSessions: DesktopSessionSummary[]
): DesktopSessionSummary[] {
  const firstProjectIndex = sessions.findIndex((session) => session.projectId === projectId);
  const remaining = sessions.filter((session) => session.projectId !== projectId);
  const insertAt = firstProjectIndex < 0 ? remaining.length : Math.min(firstProjectIndex, remaining.length);
  return [
    ...remaining.slice(0, insertAt),
    ...[...projectSessions].sort(sessionSort),
    ...remaining.slice(insertAt)
  ];
}

export function mergeProjectSessionPage(
  sessions: DesktopSessionSummary[],
  projectId: string,
  pageSessions: DesktopSessionSummary[]
): DesktopSessionSummary[] {
  const projectSessions = new Map(
    sessions.filter((session) => session.projectId === projectId).map((session) => [session.id, session])
  );
  for (const session of pageSessions) {
    const existing = projectSessions.get(session.id);
    projectSessions.set(
      session.id,
      existing !== undefined && (session.hasChildren === undefined || session.latestRun === undefined)
        ? {
            ...session,
            hasChildren: session.hasChildren ?? existing.hasChildren,
            latestRun: session.latestRun ?? existing.latestRun
          }
        : session
    );
  }
  const firstProjectIndex = sessions.findIndex((session) => session.projectId === projectId);
  const remaining = sessions.filter((session) => session.projectId !== projectId);
  const insertAt = firstProjectIndex < 0 ? remaining.length : Math.min(firstProjectIndex, remaining.length);
  return [
    ...remaining.slice(0, insertAt),
    ...[...projectSessions.values()].sort(sessionSort),
    ...remaining.slice(insertAt)
  ];
}

export function replaceProjectSessionRoots(
  sessions: DesktopSessionSummary[],
  projectId: string,
  rootSessions: DesktopSessionSummary[],
  allProjectSessions: DesktopSessionSummary[],
  loadedRootIds: ReadonlySet<string> = new Set()
): DesktopSessionSummary[] {
  const firstProjectIndex = sessions.findIndex((session) => session.projectId === projectId);
  const currentProjectSessions = new Map(
    allProjectSessions
      .filter((session) => session.projectId === projectId)
      .map((session) => [session.id, session])
  );
  const loadedSessions = sessions.filter((session) => (
    session.projectId === projectId
    && (!session.pinned || session.parentSessionId !== undefined || loadedRootIds.has(session.id))
    && currentProjectSessions.has(session.id)
  )).map((session) => currentProjectSessions.get(session.id)!);
  const otherSessions = sessions.filter((session) => session.projectId !== projectId);
  const pinnedSessions = [...currentProjectSessions.values()].filter((session) => session.pinned);
  const merged = new Map([...rootSessions, ...loadedSessions, ...pinnedSessions].map((session) => [session.id, session]));
  const insertAt = firstProjectIndex < 0 ? otherSessions.length : Math.min(firstProjectIndex, otherSessions.length);
  return [
    ...otherSessions.slice(0, insertAt),
    ...[...merged.values()].sort(sessionSort),
    ...otherSessions.slice(insertAt)
  ];
}

function applyUpdatesToProjectSessions(
  projectId: string,
  currentSessions: DesktopSessionSummary[],
  updates: DesktopAgentEventEnvelope[]
): DesktopSessionSummary[] {
  if (!updates.some((update) => affectsSidebarSession(update.event))) return currentSessions;
  const sessions = [...currentSessions];
  let changed = false;
  const sessionIndexes = new Map(sessions.map((session, index) => [session.id, index]));
  const upsert = (session: DesktopSessionSummary): void => {
    changed = true;
    const index = sessionIndexes.get(session.id);
    if (index === undefined) {
      sessionIndexes.set(session.id, sessions.length);
      sessions.push(session);
      return;
    }
    sessions[index] = session;
  };
  for (const update of updates) {
    const event = update.event;
    if (!event) continue;
    const visibleInput = event.type === "message.user" ? publicUserMessage(event.content) : "";
    let session = sessions[sessionIndexes.get(event.sessionId) ?? -1];
    if (!session && event.type === "message.user") {
      session = syntheticSession(projectId, event.sessionId, visibleInput);
      upsert(session);
    }
    if (session && event.type === "message.user") {
      session = {
        ...session,
        title: session.title === "新任务" ? titleFromInput(visibleInput) : session.title,
        firstUserMessage: session.firstUserMessage || visibleInput,
        status: "running",
        updatedAt: event.timestamp
      };
      upsert(session);
    }
    if (session && event.type === "run.started") {
      session = { ...session, status: "running", updatedAt: event.timestamp };
      upsert(session);
    }
    if (session && event.type === "permission.requested") {
      session = { ...session, status: "waiting_permission", updatedAt: event.timestamp };
      upsert(session);
    }
    if (session && event.type === "permission.resolved") {
      session = { ...session, status: "running", updatedAt: event.timestamp };
      upsert(session);
    }
    if (session && isTerminalRunEvent(event)) {
      upsert({
        ...session,
        status: event.type === "run.failed"
          ? "failed"
          : event.type === "run.blocked"
            ? "blocked"
            : event.type === "run.incomplete"
              ? "incomplete"
              : event.type === "run.cancelled"
                ? "cancelled"
                : event.type === "run.aborted" ? "aborted" : "completed",
        resumable: event.type === "run.incomplete" || event.type === "run.blocked"
          ? event.resumable
          : undefined,
        updatedAt: event.timestamp
      });
    }
  }
  return changed ? sessions.sort(sessionSort) : currentSessions;
}

export function lastReportedInputTokens(document?: Pick<DesktopSessionDocument, "events">): number | undefined {
  if (!document) return undefined;
  let latest: number | undefined;
  for (const event of document.events) {
    if (event.type !== "assistant_message" || event.auditOnly) continue;
    const projection = readReportedCacheUsage(event.usage ?? {});
    if (projection) {
      latest = projection.latestRequestRecorded === true ? reportedCacheTokenValue(projection.latestRequestInputTokens) : undefined;
      continue;
    }
    const inputTokens = event.usage?.latestRequestInputTokens ?? event.usage?.inputTokens;
    if (inputTokens !== undefined) latest = inputTokens;
  }
  return latest;
}

export function hasContextStatus(event: AgentHostEvent): event is AgentHostEvent & { context: ContextStatus } {
  return event.type === "context.updated" || event.type === "compact.completed";
}

export function updateRuntimeInfo(
  workspace: DesktopWorkspaceSnapshot | undefined,
  info: ModelRuntimeInfo
): DesktopWorkspaceSnapshot | undefined {
  if (!workspace) return workspace;
  return {
    ...workspace,
    selectedModel: info,
    requiresModelConfiguration: false,
    runtimeError: undefined,
    pickerModels: workspace.pickerModels.map(model => model.alias === info.modelAlias ? { ...model, defaultThinking: info.thinking } : model)
  };
}

export function syntheticSession(projectId: string, sessionId: string, input: string): DesktopSessionSummary {
  const now = new Date().toISOString();
  return {
    id: sessionId,
    projectId,
    fileName: `${sessionId}.jsonl`,
    title: titleFromInput(input),
    firstUserMessage: input,
    lastAssistantMessage: "",
    eventCount: 0,
    createdAt: now,
    updatedAt: now,
    pinned: false,
    status: "running",
    resumable: undefined
  };
}

export function mergeProject(projects: DesktopProject[], next: DesktopProject): DesktopProject[] {
  const index = projects.findIndex((project) => project.id === next.id);
  if (index < 0) return [next, ...projects];
  const copy = [...projects];
  copy[index] = next;
  return copy;
}

export function applyProjectOrder(projects: DesktopProject[], projectIds: string[]): DesktopProject[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const seen = new Set<string>();
  const ordered: DesktopProject[] = [];
  for (const projectId of projectIds) {
    const project = byId.get(projectId);
    if (!project || seen.has(projectId)) continue;
    ordered.push(project);
    seen.add(projectId);
  }
  for (const project of projects) {
    if (!seen.has(project.id)) ordered.push(project);
  }
  return ordered;
}

export function eventsBeforeUserMessage(events: SessionEvent[], userMessageIndex: number): SessionEvent[] {
  let seen = 0;
  for (const [index, event] of events.entries()) {
    if (event.type !== "user_message" || event.auditOnly) continue;
    if (seen === userMessageIndex) return events.slice(0, index);
    seen += 1;
  }
  return events;
}

export function eventsThroughUserMessage(events: SessionEvent[], userMessageIndex: number): SessionEvent[] {
  let seen = 0;
  for (const [index, event] of events.entries()) {
    if (event.type !== "user_message" || event.auditOnly) continue;
    if (seen === userMessageIndex) return events.slice(0, index + 1);
    seen += 1;
  }
  return events;
}

function sessionSort(left: DesktopSessionSummary, right: DesktopSessionSummary): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
  return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
}

function titleFromInput(input: string): string {
  return input.replace(/\s+/g, " ").trim().slice(0, 64) || "新任务";
}
