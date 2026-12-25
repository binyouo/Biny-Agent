import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { AgentModel } from "../agent/core/types.js";
import { generateNativeText, nativeJsonMessages } from "../llm/nativeJson.js";
import { isModelServiceUnavailable } from "../llm/toolModelRequest.js";
import { buildActivitySummary } from "./summary.js";
import { ANALYSIS_MAX_RETRIES, ANALYSIS_RETRIES_PER_PASS, retryDelayMs } from "./alma/analysisRetry.js";
import type {
  ActivityAnalysisCommit,
  ActivityAnalysisReference,
  ActivityAnalysisEntityDetails,
  ActivityAnalysisPerson,
  ActivityAnalysisReportRow,
  ActivityEventSummary,
  ActivityPendingAnalysisSession,
  ActivityReportSourceSession,
  ActivitySessionAnalysis,
  ActivityStore
} from "./store.js";

export const ACTIVITY_ANALYSIS_MIN_SESSION_DURATION_MS = 30_000;
export const ACTIVITY_ANALYSIS_MIN_EVENTS = 20;
export const ACTIVITY_ANALYSIS_MIN_SNAPSHOTS = 3;
export const ACTIVITY_ANALYSIS_MAX_OCR_CHARS = 18_000;
export const ACTIVITY_ANALYSIS_MAX_EVENTS_IN_PROMPT = 80;
export const ACTIVITY_TRIVIAL_SUMMARY = "零星活动";
export const ACTIVITY_ANALYSIS_FAILED_SUMMARY = "活动分析失败";

const KNOWN_PROJECT_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const KNOWN_PROJECT_LIMIT = 20;
const ACTIVITY_ANALYSIS_VERSION = "activity-session-analysis/v5";

const analysisReferenceSchema = z.object({
  label: z.string().trim().min(1).max(160).optional(),
  ref: z.string().trim().min(1).max(160).optional(),
  repo: z.string().trim().min(1).max(200).optional(),
  number: z.number().int().positive().optional(),
  url: z.string().trim().min(1).max(500).optional(),
  title: z.string().trim().min(1).max(300).optional()
});

const analysisCommitSchema = z.object({
  label: z.string().trim().min(1).max(160).optional(),
  ref: z.string().trim().min(1).max(160).optional(),
  repo: z.string().trim().min(1).max(200).optional(),
  hash: z.string().trim().min(1).max(120).optional(),
  message: z.string().trim().min(1).max(500).optional(),
  url: z.string().trim().min(1).max(500).optional()
});

const analysisPersonSchema = z.union([
  z.string().trim().min(1).max(120),
  z.object({
    handle: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(160).optional()
  })
]);

const memoryCandidateSchema = z.object({
  type: z.enum(["project", "feedback", "reference", "user"]),
  content: z.string().trim().min(1).max(240),
  why: z.string().trim().max(200).default("")
});

const analysisEntityDetailsSchema = z.object({
  prs: z.array(analysisReferenceSchema).max(32).default([]),
  issues: z.array(analysisReferenceSchema).max(32).default([]),
  commits: z.array(analysisCommitSchema).max(64).default([]),
  people: z.array(analysisPersonSchema).max(32).default([]),
  identifiers: z.array(z.string().trim().min(1).max(200)).max(64).default([]),
  repos: z.array(z.string().trim().min(1).max(200)).max(32).default([]),
  versions: z.array(z.string().trim().min(1).max(60)).max(32).default([]),
  events: z.array(z.string().trim().min(1).max(300)).max(32).default([]),
  decisions: z.array(z.string().trim().min(1).max(500)).max(32).default([]),
  urls: z.array(z.string().trim().min(1).max(500)).max(64).default([])
});

const analysisOutputSchema = z.object({
  project: z.string().trim().min(1).max(120).nullish(),
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().min(1).max(800).optional(),
  summary: z.string().trim().min(1).max(1_000).optional(),
  topics: z.array(z.string().trim().min(1).max(40)).max(5).default([]),
  prs: z.array(analysisReferenceSchema).max(32).default([]),
  issues: z.array(analysisReferenceSchema).max(32).default([]),
  people: z.array(analysisPersonSchema).max(32).default([]),
  versions: z.array(z.string().trim().min(1).max(60)).max(32).default([]),
  decisions: z.array(z.string().trim().min(1).max(500)).max(32).default([]),
  entities: z.union([
    z.array(z.string().trim().min(1).max(200)).max(64),
    analysisEntityDetailsSchema
  ]).default([]),
  highlights: z.array(z.string().trim().min(1).max(200)).max(3).default([]),
  commits: z.array(analysisCommitSchema).max(64).default([]),
  identifiers: z.array(z.string().trim().min(1).max(200)).max(64).default([]),
  repos: z.array(z.string().trim().min(1).max(200)).max(32).default([]),
  events: z.array(z.string().trim().min(1).max(300)).max(32).default([]),
  urls: z.array(z.string().trim().min(1).max(500)).max(64).default([]),
  memoryCandidates: z.array(memoryCandidateSchema).max(16).default([]),
  worth: z.boolean().default(false),
  worthMemory: z.boolean().default(false),
  worthKnowledge: z.boolean().default(false),
  isMeeting: z.boolean().default(false),
  storageTier: z.enum(["ephemeral", "standard", "important"]).default("standard"),
  confidence: z.number().min(0).max(1).default(0)
});

type AnalysisOutput = z.infer<typeof analysisOutputSchema>;

export type ActivityAnalysisOutcome =
  | { status: "analyzed"; analysis: ActivitySessionAnalysis; cached: boolean }
  | { status: "trivial"; analysis: ActivitySessionAnalysis }
  | { status: "skipped"; reason: "session_not_ended" | "no_model" | "session_changed" }
  | { status: "error"; error: string; serviceUnavailable?: boolean };

export interface ActivityMemoryCandidate {
  type: "project" | "feedback" | "reference" | "user";
  content: string;
  why: string;
}

export interface ActivityMemoryWriteContext {
  sessionId: string;
  analyzedAt: string;
  project?: string;
  model: AgentModel;
  signal?: AbortSignal;
  checkpoint?: () => Promise<void>;
}

export interface ActivityAnalyzerDeps {
  store: ActivityStore;
  model?: AgentModel;
  signal?: AbortSignal;
  checkpoint?: () => Promise<void>;
  now?: () => Date;
  writeMemories?: (
    candidates: readonly ActivityMemoryCandidate[],
    context: ActivityMemoryWriteContext
  ) => Promise<void>;
  onAnalyzed?: (analysis: ActivitySessionAnalysis, session: ActivityPendingAnalysisSession, signal?: AbortSignal) => Promise<void>;
  deferProjection?: (task: Promise<void>) => void;
}

export interface ActivitySweepResult {
  evaluated: number;
  analyzed: number;
  trivial: number;
  blocked: number;
  errors: number;
  /** 模型服务不可用时本轮提前停止，其余会话保持 pending；调用方据此退避。 */
  serviceUnavailable: boolean;
}

export interface ActivityReportRange {
  startIso: string;
  endIso: string;
  label: string;
}

export interface ActivityReportResult {
  date: string;
  startIso: string;
  endIso: string;
  markdown: string;
  narrativeModel?: string;
  sessionCount: number;
  analyzedNow: number;
  pendingModel: number;
  blocked: boolean;
  message?: string;
  cached?: boolean;
  stats: ActivityReportStats;
}

const reportCacheGenerations = new WeakMap<ActivityReportResult, { generation?: string; sourceHash?: string }>();

export interface ActivityReportStats {
  sessionCount: number;
  analyzedCount: number;
  totalActiveMinutes: number;
  clusterCount: number;
  topApps: Array<{ app: string; minutes: number }>;
}

const ANALYSIS_SYSTEM_PROMPT = String.raw`
You analyze one session of a user's on-screen activity and extract rich, citable structure for a later work-journal generator.

Respond ONLY with a single JSON object — no prose, no markdown fence, no commentary.

Schema:
{
  "worth": boolean,
  "title": string,                     // <=80 chars, concrete, names things ("Review PR #282 screen-capture service")
  "description": string,               // 2-4 sentences; WHAT got done and WHY; avoid filler like "browsed", "looked at"
  "project": string | null,            // canonical project/codebase/workspace this belongs to (e.g. "example-app", "tokenspeed", "littlebird"). null if unclear/mixed.
  "topics": string[],                  // 1-5 short tags for clustering ("grpc", "activity-recorder", "onboarding-flow")
  "highlights": string[],              // 1-3 ultra-short bullets of accomplishments/decisions ("Shipped PR #282 activity recorder", "Decided to self-host grpc proto"). Empty if nothing concrete.
  "entities": {
    "prs":         [{"label": string, "ref"?: string, "repo"?: string, "url"?: string}],  // e.g. {"label":"PR #282","ref":"282","repo":"example-org/example-repo","url":"https://..."}
    "issues":      [{"label": string, "ref"?: string, "repo"?: string, "url"?: string}],
    "commits":     [{"label": string, "ref"?: string, "repo"?: string, "url"?: string}],
    "people":      [{"handle": string, "name"?: string}], // people other than the user themselves. Include @mentions from Slack/GitHub/Twitter.
    "identifiers": string[],           // file names, function names, type names, proto names, config keys, CLI subcommands worth quoting verbatim
    "repos":       string[],           // "org/repo" slugs
    "versions":    string[],           // "v0.0.760", "1.24.1"
    "events":      string[],           // meeting/event names ("refactor standup")
    "decisions":   string[],           // short phrases describing decisions reached
    "urls":        string[]            // full URLs visible in this session (browser or OCR)
  },
  "memoryCandidates": [                // ZERO OR MORE durable facts worth long-term recall. Default is []. See rules below.
    {
      "type": "project" | "feedback" | "reference" | "user",
      "content": string,               // ONE clean, self-contained fact (<= 200 chars). See "content style" rules. This is stored verbatim and shown to the user — make it elegant.
      "why": string                    // <= 160 chars. INTERNAL gate only — never stored in the fact. Justify why this survives 6+ months. If you cannot, set content to "" and drop it.
    }
  ],
  "worthKnowledge": boolean,           // reusable knowledge (docs, APIs, code techniques)
  "isMeeting": boolean                 // true if this session was a sync meeting (Zoom/Meet/Teams/Feishu call)
}

Rules:
- "worth" must be false for idle scrolling, random browsing, system idle, transient app switches, or empty OCR.
- Be specific. Prefer "Merged PR #282 (activity-recorder service) into main" over "Worked on a project".
- Every entity you list MUST appear verbatim in the OCR/events/visits. Never invent a PR number, person, version, or URL.
- Identifiers: only things a technical reader would recognize as named code/config (e.g. "spec_verify_ct", "tokenspeed-grpc-proto"). Skip common English words.
- If you can't attribute a project, set "project" to null. Do not guess.
- Return arrays even when empty — never omit keys in "entities".

memoryCandidates rules (CRITICAL — the bar is HIGH; the great majority of sessions must produce []):
- Default is the empty array. Emitting [] is the correct, expected outcome for normal work sessions. Only emit a candidate when a fact would still earn its place in a hand-curated memory list 6+ months from now, WITHOUT replaying the timeline.
- Each candidate is ONE durable fact / preference / decision / reference — never a recap of what happened this session.
- The "why" field is your INTERNAL precision gate. Write it first, honestly. If the strongest "why" you can muster is "it happened" or "might be useful", that is a fail → drop the candidate (do not emit it). The "why" is NOT stored anywhere; it only forces you to justify durability.
- Types:
  - "project"   = a standing fact/decision/constraint about ongoing work. (e.g. "The project defaults to disabling MCPHub because auto-loaded MCP servers confused users.")
  - "feedback"  = the user's stated, reusable preference about how they work or want to be helped. (e.g. "User prefers Linode over Hetzner for EU regions due to past billing reliability.")
  - "reference" = a pointer to an external system/dashboard/doc the user returns to repeatedly. (e.g. "Zeabur billing dashboard (zeabur.com/billing) is where saved cards and invoice history live.")
  - "user"      = stable info about the user's role/expertise/responsibilities.

CONTENT STYLE (this is stored verbatim and shown to the user — it must read as a clean, elegant knowledge-base entry):
- Write it as a STANDALONE third-person fact about the world/project/user. Not a diary entry, not a task, not a sentence about "this session".
- NO narration verbs about the user's clicks: never start with or contain "User browsed / checked / looked at / opened / reviewed / triaged / investigated / spent time on".
- NO timeline or session framing: no timestamps, durations, "today", "this session", "while working", "was seen".
- NO first person ("I", "we"). Present tense. Name concrete things (projects, services, URLs, decisions) so the fact is self-explanatory with zero context.
- Self-contained: a reader who never saw the session must fully understand it. Resolve pronouns and vague referents.
- Examples:
  - ❌ "User opened Zeabur to investigate a $6 payment failure."   ✅ "Zeabur billing dashboard (zeabur.com/billing) holds saved cards and invoice history."
  - ❌ "Spent 20 minutes reviewing PR #282."                        ✅ (usually emit [] — a single review pass is not durable)
  - ❌ "User decided to use grpc."                                  ✅ "The project self-hosts the tokenspeed grpc proto rather than pulling it from the upstream registry."
  - ❌ "Was looking at the activity-recorder code."                 ✅ (emit [] — code details are derivable from the repo)

DO NOT emit candidates for any of the following — emit [] instead:
- Timeline facts: "User browsed/checked/looked-at/triaged X". The activity log already captures this.
- One-time operational tasks: a failed payment retry, a single PR review pass, an email triage round.
- Code patterns, file paths, function names, architecture details — derivable from the code.
- Commit/PR summaries, who-changed-what — git history is authoritative.
- Debugging steps or fix recipes — the fix lives in the diff/commit message.
- Anything that would feel embarrassing, obvious, or noisy to find in a curated memory list 6 months later.

When in doubt, emit []. One clean durable fact is worth more than ten plausible ones; a noisy memory store is far worse than a sparse one.
`;

export async function analyzeActivitySession(
  deps: ActivityAnalyzerDeps,
  sessionId: string,
  force = false
): Promise<ActivityAnalysisOutcome> {
  await deps.checkpoint?.();
  deps.signal?.throwIfAborted();
  const { store } = deps;
  const snapshot = store.readAnalysisSnapshot(sessionId);
  if (!snapshot) return { status: "skipped", reason: "session_not_ended" };
  const { session, events } = snapshot;
  const semanticEventCount = events.filter((event) => event.eventType !== "screenshot_ocr").length;
  const inputHash = activityAnalysisInputHash(session.appNames, events);
  const existing = snapshot.analysis;
  if (!force && existing && existing.inputHash === inputHash) {
    if (existing.analysisStatus === "skipped" && existing.summary === ACTIVITY_TRIVIAL_SUMMARY) {
      return { status: "trivial", analysis: existing };
    }
    if (existing.analysisStatus === "failed") {
      return { status: "error", error: "LLM did not return parseable JSON" };
    }
    return { status: "analyzed", analysis: existing, cached: true };
  }
  const now = deps.now?.() ?? new Date();
  const analyzedAt = now.toISOString();

  if (
    session.durationMs < ACTIVITY_ANALYSIS_MIN_SESSION_DURATION_MS
    && semanticEventCount < ACTIVITY_ANALYSIS_MIN_EVENTS
    && session.snapshotCount < ACTIVITY_ANALYSIS_MIN_SNAPSHOTS
  ) {
    const analysis = buildTrivialAnalysis(session, semanticEventCount, analyzedAt, inputHash);
    if (!store.commitAnalysisIfCurrent(snapshot, { analysis })) {
      return { status: "skipped", reason: "session_changed" };
    }
    return { status: "trivial", analysis };
  }
  if (!deps.model) {
    if (!store.commitAnalysisIfCurrent(snapshot, { status: "skipped", details: { description: "No tool model configured." } })) {
      return { status: "skipped", reason: "session_changed" };
    }
    return { status: "skipped", reason: "no_model" };
  }
  const model = deps.model;
  const knownProjects = store.listRecentProjects(
    new Date(now.getTime() - KNOWN_PROJECT_LOOKBACK_MS).toISOString(),
    KNOWN_PROJECT_LIMIT
  );

  let parsed: AnalysisOutput | undefined;
  let failure: string | undefined;
  let serviceUnavailable = false;
  try {
    parsed = await requestSessionAnalysis(
      model,
      session,
      events,
      snapshot.ocrTexts,
      deps.signal,
      deps.checkpoint
    );
    deps.signal?.throwIfAborted();
    if (!parsed) failure = "LLM did not return parseable JSON";
  } catch (error) {
    await deps.checkpoint?.();
    deps.signal?.throwIfAborted();
    failure = errorMessage(error);
    serviceUnavailable = isModelServiceUnavailable(error);
  }
  // 服务不可用与会话内容无关：保持原状态，恢复后由周期 sweep 重试，不记成需要显式重试的 failed。
  if (serviceUnavailable) return { status: "error", error: failure ?? "Model service unavailable", serviceUnavailable };
  if (!parsed) {
    const error = failure ?? "LLM did not return parseable JSON";
    // 手动重新分析失败时，保留原来已经成功的结果。
    if (force && (existing?.analysisStatus === "analyzed" || existing?.analysisStatus === "not_worth")) return { status: "error", error };
    if (!store.commitAnalysisIfCurrent(snapshot, { status: "failed", details: { model: model.modelId, error, analyzedAt } })) {
      return { status: "skipped", reason: "session_changed" };
    }
    store.recordAnalysisFailure(session.id, retryDelayMs, now.getTime());
    return { status: "error", error };
  }

  const entityDetails = normalizeEntityDetails(parsed);
  const genericEntities = Array.isArray(parsed.entities)
    ? parsed.entities
    : uniqueStrings([
      ...entityDetails.repos,
      ...entityDetails.identifiers,
      ...entityDetails.events,
      ...entityDetails.prs.flatMap(referenceEntityLabels),
      ...entityDetails.issues.flatMap(referenceEntityLabels),
      ...entityDetails.commits.flatMap(commitEntityLabels)
    ]);
  const summary = parsed.summary?.trim() || parsed.description?.trim() || parsed.title?.trim() || ACTIVITY_ANALYSIS_FAILED_SUMMARY;
  const memoryCandidates = parsed.memoryCandidates;
  const project = normalizeProject(parsed.project, knownProjects);
  const analysis: ActivitySessionAnalysis = {
    sessionId: session.id,
    analyzedAt,
    analyzerModel: model.modelId,
    analysisStatus: parsed.worth ? "analyzed" : "not_worth",
    project,
    title: parsed.title?.trim() || deriveTitle(summary),
    description: parsed.description?.trim() || summary,
    summary,
    topics: parsed.topics,
    prs: entityDetails.prs,
    issues: entityDetails.issues,
    people: normalizePeople(entityDetails.people),
    versions: entityDetails.versions,
    decisions: entityDetails.decisions,
    entities: genericEntities,
    highlights: parsed.highlights,
    commits: entityDetails.commits,
    identifiers: entityDetails.identifiers,
    repos: entityDetails.repos,
    events: entityDetails.events,
    urls: entityDetails.urls,
    entityDetails,
    worthMemory: parsed.worth && memoryCandidates.length > 0,
    worthKnowledge: parsed.worth && parsed.worthKnowledge,
    isMeeting: parsed.isMeeting,
    storageTier: parsed.storageTier,
    confidence: parsed.confidence,
    sourceEventCount: semanticEventCount,
    inputHash
  };
  if (!store.commitAnalysisIfCurrent(snapshot, { analysis })) {
    return { status: "skipped", reason: "session_changed" };
  }
  store.clearAnalysisRetry(session.id);
  if (parsed.worth) {
    const projection = projectActivityAnalysis(deps, analysis, session, memoryCandidates);
    if (deps.deferProjection) deps.deferProjection(projection);
    else await projection;
  }
  deps.signal?.throwIfAborted();
  return { status: "analyzed", analysis, cached: false };
}

async function projectActivityAnalysis(deps: ActivityAnalyzerDeps, analysis: ActivitySessionAnalysis,
  session: ActivityPendingAnalysisSession, memoryCandidates: ActivityMemoryCandidate[]): Promise<void> {
  await deps.checkpoint?.();
  deps.signal?.throwIfAborted();
  if (memoryCandidates.length && deps.writeMemories && deps.model) {
    try {
      await deps.writeMemories(memoryCandidates, {
        sessionId: session.id, analyzedAt: analysis.analyzedAt, project: analysis.project,
        model: deps.model, signal: deps.signal, checkpoint: deps.checkpoint
      });
    } catch {
      console.error("[ActivityAnalyzer] memory write failed", session.id);
    }
  }
  deps.signal?.throwIfAborted();
  if (deps.onAnalyzed) {
    try {
      await deps.onAnalyzed(analysis, session, deps.signal);
    } catch {
      console.error("[ActivityAnalyzer] analysis callback failed", session.id);
    }
  }
  deps.signal?.throwIfAborted();
}

export async function analyzePendingActivitySessions(
  deps: ActivityAnalyzerDeps,
  limit = 10
): Promise<ActivitySweepResult> {
  await deps.checkpoint?.();
  deps.signal?.throwIfAborted();
  deps.store.mergePendingAdjacent();
  const pending = deps.store.listSessionsPendingAnalysis(limit);
  // 失败的会话等够时间后再试，每轮只补几条；没有工具模型时不动它们。
  const retries = deps.model
    ? deps.store.listRetryableFailedSessions((deps.now?.() ?? new Date()).getTime(), ANALYSIS_MAX_RETRIES, ANALYSIS_RETRIES_PER_PASS)
    : [];
  const queue = [...pending.map(({ id }) => id), ...retries];
  const result: ActivitySweepResult = { evaluated: queue.length, analyzed: 0, trivial: 0, blocked: 0, errors: 0, serviceUnavailable: false };
  const projections: Promise<void>[] = [];
  const scopedDeps: ActivityAnalyzerDeps = {
    ...deps,
    deferProjection: (task) => {
      projections.push(task.then(undefined, () => {
        if (!deps.signal?.aborted) console.error("[ActivityAnalyzer] projection failed");
      }));
    }
  };
  try {
    for (const [index, sessionId] of queue.entries()) {
      deps.signal?.throwIfAborted();
      try {
        const outcome = await analyzeActivitySession(scopedDeps, sessionId);
        if (outcome.status === "analyzed") result.analyzed += 1;
        else if (outcome.status === "trivial") result.trivial += 1;
        else if (outcome.status === "skipped") result.blocked += 1;
        else if (outcome.status === "error") result.errors += 1;
        if (outcome.status === "error" && outcome.serviceUnavailable) {
          result.serviceUnavailable = true;
          break;
        }
      } catch {
        deps.signal?.throwIfAborted();
        result.errors += 1;
      }
      if (index < queue.length - 1) await delay(3_000, undefined, { signal: deps.signal });
    }
  } finally {
    await Promise.all(projections);
  }
  deps.signal?.throwIfAborted();
  return result;
}

export async function buildActivityReport(
  deps: ActivityAnalyzerDeps,
  date: string,
  options: { force?: boolean; skeletonOnly?: boolean } = {}
): Promise<ActivityReportResult> {
  await deps.checkpoint?.();
  deps.signal?.throwIfAborted();
  const now = deps.now?.() ?? new Date();
  const range = resolveActivityReportRange(date, now);
  const remaining = deps.store.listSessionsPendingAnalysisForDateRange(range.startIso, range.endIso, 200);
  const source = deps.store.listReportSourceForDateRange(range.startIso, range.endIso);
  const sourceHash = createHash("sha256").update(JSON.stringify([source, remaining.length])).digest("hex");
  if (!options.force && !options.skeletonOnly) {
    const cached = deps.store.getSummary("daily", range.label)?.stats;
    const generatedAt = cached?.reportGeneratedAt;
    if (typeof cached?.report === "string" && typeof generatedAt === "number" && cached.reportStats && cached.reportState
      && cached.reportState.sourceHash === sourceHash
      && (range.label !== formatLocalDate(now) || now.getTime() - generatedAt <= 600_000)) {
      const state = cached.reportState;
      return {
        date: range.label,
        startIso: range.startIso,
        endIso: range.endIso,
        markdown: cached.report,
        narrativeModel: state.narrativeModel,
        sessionCount: state.sessionCount,
        analyzedNow: 0,
        pendingModel: state.pendingModel,
        blocked: state.blocked,
        message: state.message,
        stats: cached.reportStats,
        cached: true
      };
    }
  }
  deps.signal?.throwIfAborted();
  const blocked = remaining.length > 0;
  const pendingModel = remaining.length;
  const message = blocked ? `还有 ${String(remaining.length)} 个已结束会话尚未完成分析。` : undefined;
  const { markdown, stats } = renderActivityReport(source, range.label);
  const result: ActivityReportResult = {
    date: range.label,
    startIso: range.startIso,
    endIso: range.endIso,
    markdown,
    sessionCount: stats.analyzedCount,
    analyzedNow: 0,
    pendingModel,
    blocked,
    message,
    stats
  };
  reportCacheGenerations.set(result, { sourceHash });
  persistActivityReport(deps.store, result, now);
  return result;
}

export function isActivityReportCurrent(store: ActivityStore, source: ActivityReportResult): boolean {
  const expectedGeneration = reportCacheGenerations.get(source)?.generation;
  return expectedGeneration !== undefined
    && store.getSummary("daily", source.date)?.stats.reportState?.generation === expectedGeneration;
}

export function persistActivityReport(
  store: ActivityStore,
  result: ActivityReportResult,
  now = new Date(),
  source?: ActivityReportResult
): boolean {
  const expectedGeneration = source === undefined ? undefined : reportCacheGenerations.get(source)?.generation;
  if (source !== undefined && expectedGeneration === undefined) return false;
  const generation = randomUUID();
  const sourceHash = reportCacheGenerations.get(source ?? result)?.sourceHash;
  const committed = store.writeDailyReportCache(result.date, {
    report: result.markdown,
    reportGeneratedAt: now.getTime(),
    reportStats: result.stats,
    reportState: {
      generation,
      sourceHash,
      sessionCount: result.sessionCount,
      pendingModel: result.pendingModel,
      blocked: result.blocked,
      message: result.message,
      narrativeModel: result.narrativeModel
    }
  }, () => buildActivitySummary(store, "daily", result.date, now), expectedGeneration);
  if (committed) reportCacheGenerations.set(result, { generation, sourceHash });
  return committed;
}

export function formatActivityReportResult(result: ActivityReportResult): string {
  const notes: string[] = [];
  if (result.blocked && result.message) notes.push(result.message);
  if (result.pendingModel > 0) {
    notes.push(`还有 ${String(result.pendingModel)} 个已结束会话尚未分析，上面的日记只覆盖已分析的部分。`);
  }
  return [result.markdown, ...notes].join("\n\n");
}

export function formatActivityDailyNote(result: ActivityReportResult): string {
  const report = formatActivityReportResult(result)
    .replace(/^# [^\n]+\n*/u, "")
    .replace(/^## /gmu, "### ")
    .trim();
  return [`# ${result.date} 每日摘要`, "", report].join("\n");
}

export function renderActivityReport(
  sessions: readonly ActivityReportSourceSession[],
  label: string
): { markdown: string; stats: ActivityReportStats } {
  const analyzed = sessions.filter((session) => session.analysis);
  const clusters = clusterReportSessions(analyzed);
  const appDurations = new Map<string, number>();
  for (const session of sessions) {
    for (const [app, duration] of reportAppDurations(session)) {
      appDurations.set(app, (appDurations.get(app) ?? 0) + duration);
    }
  }
  const stats: ActivityReportStats = {
    sessionCount: sessions.length,
    analyzedCount: analyzed.length,
    totalActiveMinutes: Math.round(sessions.reduce((total, session) => total + session.durationMs, 0) / 60_000),
    clusterCount: clusters.length,
    topApps: [...appDurations.entries()]
      .sort((left, right) => right[1] - left[1])
      .slice(0, 5)
      .map(([app, duration]) => ({ app, minutes: Math.round(duration / 60_000) }))
  };
  if (clusters.length === 0) return { markdown: `# ${label} 打工日记\n\n今天没有可分析的活动记录。`, stats };

  const weekday = ["日", "一", "二", "三", "四", "五", "六"][new Date(`${label}T00:00:00`).getDay()];
  const lines = [
    `# ${label} 周${weekday} 打工日记`,
    "",
    `活跃 ${stats.totalActiveMinutes} 分钟，共 ${stats.sessionCount} 个 session（已分析 ${stats.analyzedCount}），分到 ${stats.clusterCount} 个主题。`
      + (stats.topApps.length ? ` 主用：${stats.topApps.map(({ app, minutes }) => `${app} (${minutes}m)`).join("、")}。` : ""),
    ""
  ];
  clusters.sort((left, right) => reportArtifactCount(right) - reportArtifactCount(left) || right.totalMs - left.totalMs);
  for (const cluster of clusters) {
    const heading = cluster.key === "misc"
      ? "其他零碎"
      : cluster.project ?? cluster.topics[0] ?? cluster.sessions[0]?.analysis?.title?.slice(0, 60) ?? "未命名主题";
    lines.push(`## ${heading}`, `_${Math.round(cluster.totalMs / 60_000)} 分钟 · ${cluster.sessions.length} 个 session_`, "");
    const highlights = [...new Set(cluster.sessions.flatMap((session) => session.analysis?.highlights ?? []))].slice(0, 6);
    if (highlights.length) lines.push("**做了什么：**", ...highlights.map((highlight) => `- ${highlight}`), "");
    const entities = renderReportEntities(cluster.entities);
    if (entities) lines.push("**关键信息：**", entities, "");
    lines.push("**时间线：**");
    for (const session of cluster.sessions) {
      const started = new Date(session.startedAt);
      const time = `${String(started.getHours()).padStart(2, "0")}:${String(started.getMinutes()).padStart(2, "0")}`;
      lines.push(`- ${time} · ${Math.max(1, Math.round(session.durationMs / 60_000))}m — ${session.analysis?.title ?? "(未分析)"}`);
      if (session.analysis?.description) lines.push(`  ${session.analysis.description.replace(/\s+/gu, " ").slice(0, 240)}`);
    }
    lines.push("");
  }
  return { markdown: lines.join("\n").trim(), stats };
}

export function resolveActivityReportRange(date: string, now: Date = new Date()): ActivityReportRange {
  const trimmed = date.trim().toLowerCase();
  let base: Date;
  if (trimmed === "today") {
    base = now;
  } else if (trimmed === "yesterday") {
    base = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  } else {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(trimmed);
    if (!match) {
      throw new Error(`无法识别的日期“${date}”。支持 today、yesterday 或 YYYY-MM-DD。`);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    base = new Date(year, month - 1, day);
    if (base.getFullYear() !== year || base.getMonth() !== month - 1 || base.getDate() !== day) {
      throw new Error(`无效日期：${date}。`);
    }
  }
  const start = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  return { startIso: start.toISOString(), endIso: end.toISOString(), label: formatLocalDate(start) };
}

function activityAnalysisInputHash(appNames: readonly string[], events: readonly ActivityEventSummary[]): string {
  const hash = createHash("sha256");
  hash.update(ACTIVITY_ANALYSIS_VERSION);
  hash.update("\0");
  hash.update(JSON.stringify(appNames));
  for (const event of events) {
    hash.update("\0");
    hash.update(event.occurredAt);
    hash.update(" ");
    hash.update(event.eventType ?? "");
    hash.update(" ");
    hash.update(event.application ?? "");
    hash.update(" ");
    hash.update(event.windowTitle ?? "");
    hash.update(" ");
    hash.update(event.url ?? "");
    hash.update(" ");
    hash.update(event.ocrText ?? "");
    hash.update(" ");
    hash.update(event.summary);
  }
  return hash.digest("hex");
}

function buildTrivialAnalysis(
  session: ActivityPendingAnalysisSession,
  sourceEventCount: number,
  analyzedAt: string,
  inputHash: string
): ActivitySessionAnalysis {
  return {
    sessionId: session.id,
    analyzedAt,
    analyzerModel: "none",
    analysisStatus: "skipped",
    title: "零星活动",
    description: ACTIVITY_TRIVIAL_SUMMARY,
    summary: ACTIVITY_TRIVIAL_SUMMARY,
    topics: [],
    prs: [],
    issues: [],
    people: [],
    versions: [],
    decisions: [],
    entities: [],
    highlights: [],
    worthMemory: false,
    worthKnowledge: false,
    isMeeting: false,
    storageTier: "ephemeral",
    confidence: 0,
    sourceEventCount,
    inputHash
  };
}

function parseActivityAnalysisOutput(text: string): AnalysisOutput | undefined {
  const normalized = text.trim();
  const start = normalized.indexOf("{");
  const end = normalized.lastIndexOf("}");
  if (start < 0 || end < start) return undefined;

  let value: unknown;
  try {
    value = JSON.parse(normalized.slice(start, end + 1));
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;

  const entityValue = isRecord(value.entities) ? value.entities : undefined;
  const entityArray = Array.isArray(value.entities) ? normalizeStrings(value.entities, 64, 200) : undefined;
  const result = analysisOutputSchema.safeParse({
    project: typeof value.project === "string" ? value.project.slice(0, 120) : null,
    title: optionalString(value.title, 160),
    description: optionalString(value.description, 800),
    summary: optionalString(value.summary, 1_000),
    topics: normalizeStrings(value.topics, 5, 40),
    prs: normalizeReferences(value.prs, 32),
    issues: normalizeReferences(value.issues, 32),
    people: normalizePeopleValues(value.people, 32),
    versions: normalizeStrings(value.versions, 32, 60),
    decisions: normalizeStrings(value.decisions, 32, 500),
    entities: entityValue ? normalizeEntityGroup(entityValue) : entityArray ?? [],
    highlights: normalizeStrings(value.highlights, 3, 200),
    commits: normalizeCommits(value.commits, 64),
    identifiers: normalizeStrings(value.identifiers, 64, 200),
    repos: normalizeStrings(value.repos, 32, 200),
    events: normalizeStrings(value.events, 32, 300),
    urls: normalizeStrings(value.urls, 64, 500),
    memoryCandidates: normalizeMemoryCandidates(value.memoryCandidates),
    worth: Boolean(value.worth),
    worthMemory: Boolean(value.worthMemory),
    worthKnowledge: Boolean(value.worthKnowledge),
    isMeeting: Boolean(value.isMeeting),
    storageTier: value.storageTier === "ephemeral" || value.storageTier === "important"
      ? value.storageTier
      : "standard",
    confidence: typeof value.confidence === "number" && Number.isFinite(value.confidence)
      ? Math.min(1, Math.max(0, value.confidence))
      : 0
  });
  return result.success ? result.data : undefined;
}

function normalizeEntityGroup(value: Record<string, unknown>): ActivityAnalysisEntityDetails {
  return {
    prs: normalizeReferences(value.prs, 20),
    issues: normalizeReferences(value.issues, 20),
    commits: normalizeCommits(value.commits, 20),
    people: normalizePeopleValues(value.people, 20),
    identifiers: normalizeStrings(value.identifiers, 30, 120),
    repos: normalizeStrings(value.repos, 10, 120),
    versions: normalizeStrings(value.versions, 10, 40),
    events: normalizeStrings(value.events, 10, 80),
    decisions: normalizeStrings(value.decisions, 10, 200),
    urls: normalizeStrings(value.urls, 30, 500).filter((url) => /^https?:\/\//iu.test(url))
  };
}

function normalizeReferences(value: unknown, limit: number): ActivityAnalysisReference[] {
  if (!Array.isArray(value)) return [];
  const result: ActivityAnalysisReference[] = [];
  for (const item of value) {
    const parsed = analysisReferenceSchema.safeParse(item);
    if (!parsed.success) continue;
    result.push(parsed.data);
    if (result.length >= limit) break;
  }
  return result;
}

function normalizeCommits(value: unknown, limit: number): ActivityAnalysisCommit[] {
  if (!Array.isArray(value)) return [];
  const result: ActivityAnalysisCommit[] = [];
  for (const item of value) {
    const parsed = analysisCommitSchema.safeParse(item);
    if (!parsed.success) continue;
    result.push(parsed.data);
    if (result.length >= limit) break;
  }
  return result;
}

function normalizePeopleValues(value: unknown, limit: number): Array<string | { handle: string; name?: string }> {
  if (!Array.isArray(value)) return [];
  const result: Array<string | { handle: string; name?: string }> = [];
  for (const item of value) {
    const parsed = analysisPersonSchema.safeParse(item);
    if (!parsed.success) continue;
    result.push(parsed.data);
    if (result.length >= limit) break;
  }
  return result;
}

function normalizeStrings(value: unknown, limit: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const normalized = item.trim().slice(0, maxLength);
    if (!normalized) continue;
    result.push(normalized);
    if (result.length >= limit) break;
  }
  return result;
}

function normalizeMemoryCandidates(value: unknown): Array<{ type: "project" | "feedback" | "reference" | "user"; content: string; why: string }> {
  if (!Array.isArray(value)) return [];
  const result: Array<{ type: "project" | "feedback" | "reference" | "user"; content: string; why: string }> = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const type = typeof item.type === "string" ? item.type.trim().toLowerCase() : "";
    if (!isMemoryCandidateType(type)) continue;
    const content = typeof item.content === "string" ? item.content.trim().slice(0, 240) : "";
    if (!content) continue;
    const why = typeof item.why === "string" ? item.why.trim().slice(0, 200) : "";
    result.push({ type, content, why });
    if (result.length >= 5) break;
  }
  return result;
}

function optionalString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().slice(0, maxLength);
  return normalized || undefined;
}

function isMemoryCandidateType(value: string): value is "project" | "feedback" | "reference" | "user" {
  return value === "project" || value === "feedback" || value === "reference" || value === "user";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function requestSessionAnalysis(
  model: AgentModel,
  session: ActivityPendingAnalysisSession,
  events: readonly ActivityEventSummary[],
  ocrTexts: readonly string[],
  signal: AbortSignal | undefined,
  checkpoint: (() => Promise<void>) | undefined
): Promise<AnalysisOutput | undefined> {
  const prompt = buildAnalysisPrompt(session, events, ocrTexts);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await checkpoint?.();
    const result = await generateNativeText(model, nativeJsonMessages(ANALYSIS_SYSTEM_PROMPT, prompt), { signal });
    await checkpoint?.();
    try {
      const parsed = parseActivityAnalysisOutput(result.text);
      if (!parsed) throw new Error("analysis output is not parseable");
      return parsed;
    } catch {}
  }
  return undefined;
}

function buildAnalysisPrompt(
  session: ActivityPendingAnalysisSession,
  events: readonly ActivityEventSummary[],
  ocrTexts: readonly string[]
): string {
  const semanticEvents = events.filter((event) => event.eventType !== "screenshot_ocr");
  const promptEvents = semanticEvents.slice(0, ACTIVITY_ANALYSIS_MAX_EVENTS_IN_PROMPT);
  const eventSample = formatEventSample(promptEvents);
  // 按类型另取，不从前 80 条里挑：繁忙会话开头全是切换和点击，网址和标题会被挤掉。
  const windowTitles = semanticEvents.filter((event) => event.eventType === "window_title").slice(0, 400);
  const browserVisits = semanticEvents.filter((event) => event.eventType === "browser_visit").slice(0, 400);
  const windowTitleSample = formatWindowTitleSample(windowTitles);
  const browserVisitSample = formatBrowserVisitSample(browserVisits, windowTitles);
  const ocrPrompt = truncateOcrText(dedupeOcrTexts(ocrTexts).join("\n---\n"), ACTIVITY_ANALYSIS_MAX_OCR_CHARS);
  return [
    `Session ${session.id}`,
    `Started: ${isoTimestamp(session.startedAt)}`,
    `Duration: ${String(Math.round(session.durationMs / 1_000))}s`,
    `Apps: ${session.appNames.join(", ") || "(unknown)"}`,
    `Events: ${String(session.eventCount)}  Snapshots: ${String(session.snapshotCount)}`,
    "",
    "Event sample:",
    eventSample,
    "",
    ...(windowTitleSample ? ["Window titles (frontmost app state):", windowTitleSample, ""] : []),
    ...(browserVisitSample ? ["Browser visits (URL + tab title):", browserVisitSample, ""] : []),
    "OCR text (deduped across frames):",
    ocrPrompt || "(no OCR text)"
  ].join("\n");
}

function formatEventSample(events: readonly ActivityEventSummary[]): string {
  const lines: string[] = [];
  for (const event of events) {
    const eventType = event.eventType ?? "activity";
    if (eventType === "browser_visit" || eventType === "window_title") continue;
    const time = formatEventTime(event.occurredAt, 19);
    const application = event.application ? `[${event.application}]` : "";
    const kind = eventType === "click"
      ? "click"
      : eventType === "keypress"
        ? "key"
        : eventType === "app_focus"
          ? "focus"
          : eventType;
    lines.push([time, application, kind].filter(Boolean).join(" "));
  }
  return lines.slice(0, 40).join("\n");
}

function formatBrowserVisitSample(events: readonly ActivityEventSummary[], titles: readonly ActivityEventSummary[]): string {
  const lines: string[] = [];
  let previousUrl: string | undefined;
  for (const event of events) {
    if (event.eventType !== "browser_visit" || !event.url || event.url === previousUrl) continue;
    previousUrl = event.url;
    const title = browserVisitTitle(event, titles);
    const titleSuffix = title ? `  —  ${title.slice(0, 140)}` : "";
    lines.push(`${formatEventTime(event.occurredAt, 16)} ${event.url}${titleSuffix}`);
    if (lines.length >= 30) break;
  }
  return lines.join("\n");
}

function formatWindowTitleSample(events: readonly ActivityEventSummary[]): string {
  const lines: string[] = [];
  let previousKey: string | undefined;
  for (const event of events) {
    if (event.eventType !== "window_title") continue;
    const title = event.windowTitle?.trim();
    if (!title) continue;
    const key = `${event.application ?? ""}||${title}`;
    if (key === previousKey) continue;
    previousKey = key;
    lines.push(`${formatEventTime(event.occurredAt, 16)} [${event.application ?? "?"}] ${title.slice(0, 180)}`);
    if (lines.length >= 40) break;
  }
  return lines.join("\n");
}

function browserVisitTitle(event: ActivityEventSummary, events: readonly ActivityEventSummary[]): string | undefined {
  const directTitle = event.windowTitle?.trim();
  if (directTitle) return directTitle;
  return events.find((candidate) => candidate.eventType === "window_title"
    && candidate.occurredAt === event.occurredAt
    && candidate.application === event.application)?.windowTitle?.trim();
}

function formatEventTime(value: string, end: number): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(11, end) : value;
}

function isoTimestamp(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : value;
}

function dedupeOcrTexts(texts: readonly string[]): string[] {
  const result: string[] = [];
  let previous: string | undefined;
  for (const text of texts) {
    if (previous !== undefined && textSimilarity(previous, text) > 0.9) continue;
    result.push(text);
    previous = text;
  }
  return result;
}

function textSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  const leftTokens = new Set(left.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/u).filter(Boolean));
  const rightTokens = new Set(right.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/u).filter(Boolean));
  if (!leftTokens.size || !rightTokens.size) return 0;
  let intersection = 0;
  for (const token of leftTokens) if (rightTokens.has(token)) intersection += 1;
  return intersection / (leftTokens.size + rightTokens.size - intersection);
}

function truncateOcrText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n… [truncated]`;
}

function normalizeProject(project: string | null | undefined, knownProjects: readonly string[]): string | undefined {
  const trimmed = project?.trim();
  if (!trimmed) return undefined;
  const known = knownProjects.find((candidate) => candidate.toLowerCase() === trimmed.toLowerCase());
  return known ?? trimmed;
}

function normalizeEntityDetails(output: AnalysisOutput): ActivityAnalysisEntityDetails {
  const grouped = Array.isArray(output.entities) ? undefined : output.entities;
  const prs = output.prs.length ? output.prs : grouped?.prs ?? [];
  const issues = output.issues.length ? output.issues : grouped?.issues ?? [];
  const commits = output.commits.length ? output.commits : grouped?.commits ?? [];
  const people = output.people.length ? output.people : grouped?.people ?? [];
  return {
    prs,
    issues,
    commits,
    people,
    identifiers: output.identifiers.length ? output.identifiers : grouped?.identifiers ?? [],
    repos: output.repos.length ? output.repos : grouped?.repos ?? [],
    versions: output.versions.length ? output.versions : grouped?.versions ?? [],
    events: output.events.length ? output.events : grouped?.events ?? [],
    decisions: output.decisions.length ? output.decisions : grouped?.decisions ?? [],
    urls: output.urls.length ? output.urls : grouped?.urls ?? []
  };
}

type AnalysisPerson = z.infer<typeof analysisPersonSchema>;

function normalizePeople(values: readonly AnalysisPerson[]): string[] {
  return uniqueStrings(values.map((value) => {
    if (typeof value === "string") return value;
    const name = value.name?.trim();
    return name ? `${value.handle} (${name})` : value.handle;
  }));
}

function referenceEntityLabels(reference: ActivityAnalysisReference): string[] {
  return [reference.label, reference.ref, reference.repo, reference.title, reference.url]
    .filter((value): value is string => Boolean(value));
}

function commitEntityLabels(commit: ActivityAnalysisCommit): string[] {
  return [commit.label, commit.ref, commit.repo, commit.hash, commit.message, commit.url]
    .filter((value): value is string => Boolean(value));
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function deriveTitle(summary: string): string {
  const firstSentence = summary.split(/[。.!?！？]/u, 1)[0]?.trim() || summary.trim();
  return firstSentence.slice(0, 240);
}

interface ReportEntities {
  prs: ActivityAnalysisReference[];
  issues: ActivityAnalysisReference[];
  commits: ActivityAnalysisCommit[];
  people: Array<{ handle: string; name?: string }>;
  identifiers: string[];
  repos: string[];
  versions: string[];
  decisions: string[];
}

interface ReportCluster {
  key: string;
  project?: string;
  sessions: ActivityReportSourceSession[];
  entities: ReportEntities;
  topics: string[];
  totalMs: number;
}

function emptyReportEntities(): ReportEntities {
  return { prs: [], issues: [], commits: [], people: [], identifiers: [], repos: [], versions: [], decisions: [] };
}

function mergeReportEntities(target: ReportEntities, row: ActivityAnalysisReportRow): void {
  const details = row.entityDetails;
  const mergeRefs = (targetRows: ActivityAnalysisReference[], sourceRows: ActivityAnalysisReference[]): void => {
    const keys = new Set(targetRows.map((item) => `${item.repo ?? ""}#${item.ref ?? item.number ?? item.label ?? ""}`));
    for (const item of sourceRows) {
      const key = `${item.repo ?? ""}#${item.ref ?? item.number ?? item.label ?? ""}`;
      if (!keys.has(key)) { keys.add(key); targetRows.push(item); }
    }
  };
  mergeRefs(target.prs, details?.prs ?? row.prs);
  mergeRefs(target.issues, details?.issues ?? row.issues);
  for (const value of details?.people ?? row.people) {
    const person = reportPerson(value);
    const existing = target.people.find((item) => item.handle.toLowerCase() === person.handle.toLowerCase());
    if (!existing) target.people.push(person);
    else if (!existing.name) existing.name = person.name;
  }
  const commits = details?.commits ?? row.commits ?? [];
  for (const item of commits) {
    if (!target.commits.some((current) => `${current.repo ?? ""}#${current.ref ?? current.hash ?? current.label ?? ""}`
      === `${item.repo ?? ""}#${item.ref ?? item.hash ?? item.label ?? ""}`)) target.commits.push(item);
  }
  for (const [name, values] of [
    ["identifiers", details?.identifiers ?? row.identifiers ?? []],
    ["repos", details?.repos ?? row.repos ?? []], ["versions", details?.versions ?? row.versions],
    ["decisions", details?.decisions ?? row.decisions]
  ] as const) {
    const bucket = target[name];
    const seen = new Set(bucket.map((value) => value.toLowerCase()));
    for (const value of values) {
      if (!seen.has(value.toLowerCase())) { seen.add(value.toLowerCase()); bucket.push(value); }
    }
  }
}

function reportTokens(session: ActivityReportSourceSession): Set<string> {
  const row = session.analysis;
  if (!row) return new Set();
  const details = row.entityDetails;
  const tokens = new Set<string>();
  if (row.project) tokens.add(`proj:${row.project.toLowerCase()}`);
  for (const topic of row.topics) tokens.add(`topic:${topic.toLowerCase()}`);
  for (const repo of details?.repos ?? row.repos ?? []) tokens.add(`repo:${repo.toLowerCase()}`);
  for (const id of details?.identifiers ?? row.identifiers ?? []) tokens.add(`id:${id.toLowerCase()}`);
  for (const pr of details?.prs ?? row.prs) if (pr.repo) tokens.add(`repo:${pr.repo.toLowerCase()}`);
  for (const person of details?.people ?? row.people) tokens.add(`person:${reportPerson(person).handle.toLowerCase()}`);
  for (const url of session.browserUrls) {
    try {
      const host = new URL(url).host.replace(/^www\./u, "");
      if (!/^(google\.com|bing\.com|duckduckgo\.com)$/iu.test(host)) tokens.add(`host:${host}`);
    } catch {}
  }
  return tokens;
}

function clusterTokens(cluster: ReportCluster): Set<string> {
  const tokens = new Set<string>();
  if (cluster.project) tokens.add(`proj:${cluster.project.toLowerCase()}`);
  for (const topic of cluster.topics) tokens.add(`topic:${topic.toLowerCase()}`);
  for (const repo of cluster.entities.repos) tokens.add(`repo:${repo.toLowerCase()}`);
  for (const id of cluster.entities.identifiers) tokens.add(`id:${id.toLowerCase()}`);
  for (const pr of cluster.entities.prs) if (pr.repo) tokens.add(`repo:${pr.repo.toLowerCase()}`);
  for (const person of cluster.entities.people) tokens.add(`person:${person.handle.toLowerCase()}`);
  for (const session of cluster.sessions) {
    for (const token of reportTokens(session)) if (token.startsWith("host:")) tokens.add(token);
  }
  return tokens;
}

function tokenSimilarity(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let common = 0;
  for (const token of left) if (right.has(token)) common += 1;
  return common / (left.size + right.size - common);
}

function clusterReportSessions(sessions: readonly ActivityReportSourceSession[]): ReportCluster[] {
  const clusters: ReportCluster[] = [];
  const add = (cluster: ReportCluster, session: ActivityReportSourceSession): void => {
    const row = session.analysis!;
    cluster.sessions.push(session);
    cluster.totalMs += session.durationMs;
    mergeReportEntities(cluster.entities, row);
    for (const topic of row.topics) if (!cluster.topics.includes(topic)) cluster.topics.push(topic);
  };
  for (const session of [...sessions].sort((left, right) => left.startedAt.localeCompare(right.startedAt))) {
    const row = session.analysis!;
    let target: ReportCluster | undefined;
    if (row.project) {
      target = clusters.find((cluster) => cluster.key === `proj:${row.project!.toLowerCase()}`);
    } else {
      const tokens = reportTokens(session);
      let similarity = 0;
      for (const cluster of clusters) {
        const score = tokenSimilarity(tokens, clusterTokens(cluster));
        if (score > similarity) { similarity = score; target = cluster; }
      }
      if (similarity < 0.18) target = undefined;
    }
    if (!target) {
      target = { key: row.project ? `proj:${row.project.toLowerCase()}` : `sess:${session.id}`,
        project: row.project, sessions: [], entities: emptyReportEntities(), topics: [], totalMs: 0 };
      clusters.push(target);
    }
    add(target, session);
  }
  const short: ReportCluster[] = [];
  const retained: ReportCluster[] = [];
  for (const cluster of clusters) {
    const hasArtifact = reportArtifactCount(cluster) + cluster.entities.decisions.length > 0;
    if (cluster.sessions.length === 1 && cluster.totalMs < 180_000 && !hasArtifact) short.push(cluster);
    else retained.push(cluster);
  }
  if (short.length <= 1) return [...retained, ...short];
  const misc: ReportCluster = { key: "misc", sessions: [], entities: emptyReportEntities(), topics: [], totalMs: 0 };
  for (const cluster of short) {
    for (const session of cluster.sessions) add(misc, session);
  }
  return [...retained, misc];
}

function reportArtifactCount(cluster: ReportCluster): number {
  return cluster.entities.prs.length + cluster.entities.issues.length;
}

function reportAppDurations(session: ActivityReportSourceSession): Map<string, number> {
  const durations = new Map<string, number>();
  if (session.focusEvents.length === 0) {
    const apps = session.appNames.map((app) => app.trim()).filter(Boolean);
    for (const app of apps) durations.set(app, (durations.get(app) ?? 0) + session.durationMs / apps.length);
    return durations;
  }
  const events = [...session.focusEvents].sort((left, right) => left.at.localeCompare(right.at));
  let cursor = Date.parse(session.startedAt);
  let currentApp = events[0]?.app;
  for (const event of events) {
    const at = Date.parse(event.at);
    if (currentApp) durations.set(currentApp, (durations.get(currentApp) ?? 0) + Math.max(0, at - cursor));
    cursor = at;
    currentApp = event.app ?? currentApp;
  }
  if (currentApp) durations.set(currentApp, (durations.get(currentApp) ?? 0)
    + Math.max(0, Date.parse(session.endedAt ?? session.startedAt) - cursor));
  return durations;
}

function renderReportEntities(entities: ReportEntities): string {
  const link = (value: ActivityAnalysisReference | ActivityAnalysisCommit): string => {
    const ref = value.ref ?? ("number" in value && value.number !== undefined ? String(value.number) : undefined)
      ?? ("hash" in value ? value.hash : undefined);
    const label = (value.label ?? `${value.repo ?? ""}${ref ? `#${ref}` : ""}${"title" in value && value.title ? ` ${value.title}` : ""}`.trim()) || "引用";
    return value.url ? `[${label}](${value.url})` : label;
  };
  const lines: string[] = [];
  if (entities.prs.length) lines.push(`- **PRs**: ${entities.prs.map(link).join("、")}`);
  if (entities.issues.length) lines.push(`- **Issues**: ${entities.issues.map(link).join("、")}`);
  if (entities.commits.length) lines.push(`- **Commits**: ${entities.commits.map(link).join("、")}`);
  if (entities.people.length) lines.push(`- **人**: ${entities.people.map(({ handle, name }) => name && name !== handle ? `${name} (${handle})` : handle).join("、")}`);
  if (entities.versions.length) lines.push(`- **版本**: ${entities.versions.map((value) => `\`${value}\``).join("、")}`);
  if (entities.identifiers.length) lines.push(`- **关键标识**: ${entities.identifiers.slice(0, 12).map((value) => `\`${value}\``).join("、")}`);
  if (entities.decisions.length) lines.push(`- **决定/产出**:\n  - ${entities.decisions.join("\n  - ")}`);
  return lines.join("\n");
}

function reportPerson(value: ActivityAnalysisPerson): { handle: string; name?: string } {
  if (typeof value !== "string") return { ...value };
  const legacy = /^(\S+) \(([^()]+)\)$/u.exec(value);
  return legacy ? { handle: legacy[1]!, name: legacy[2] } : { handle: value };
}

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
