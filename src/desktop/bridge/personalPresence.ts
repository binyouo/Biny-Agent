/**
 * 个人助手头像的状态来源：疲劳值和情绪来自各 Host 写的状态文件，活动来自主对话的运行事件和后台任务汇总。
 * 算出的三个值（见 runtime/personalPresence.ts）变化时通知界面。
 *
 * 疲劳随时间退、白天睡满两小时自动醒，所以每分钟重算一次；其余时候跟着文件变化和运行事件走。没有订阅者时不读也不监听。
 */
import { watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { EmotionStorage } from "../../agent/context/emotionStorage.js";
import { BASE_DECAY_MS, CONTEXT_DECAY_MS } from "../../agent/context/emotionTypes.js";
import { FatigueService } from "../../agent/context/fatigue.js";
import { globalAgentDir } from "../../config/paths.js";
import { isTerminalRunEvent, type AgentHostEvent } from "../../runtime/agentEvents.js";
import type { PersonalOverview, PersonalOverviewRun } from "../../runtime/personalOverview.js";
import { listeningToMusic, personalMood, restingPresence, surprisedMs, type PersonalActivity, type PersonalPresence } from "../../runtime/personalPresence.js";

export interface PersonalPresenceSources {
  /** 当前主对话；还没用过个人助手时为空，不为查看创建。 */
  main(): Promise<{ projectId: string; sessionId: string } | undefined>;
  overview(): Promise<PersonalOverview>;
  /** 主对话是否还在运行；用来收掉 Host 断开后没等到结束事件的状态。 */
  running(projectId: string, sessionId: string): boolean;
  /** 「拟人陪伴」是否打开；关掉后头像只反映活动，不带情绪和疲劳。 */
  companion(): Promise<boolean>;
  fatigue?: FatigueService;
  emotions?: EmotionStorage;
  agentDir?: string;
  now?: () => Date;
}

const tickMs = 60_000;
/** 后台有任务在跑时查得勤一些：交给别的项目的任务由那边的 Host 记状态，这里收不到事件。 */
const activeTickMs = 15_000;
const overviewSettleMs = 800;
/** 主对话的活动至少停留这么久再换，连着调几个工具时不来回跳。 */
const activityDwellMs = 400;
const doneMs = 4_000;

type Conversation = Extract<PersonalActivity, "think" | "speak" | "work" | "wait">;

export class PersonalPresenceService {
  private readonly listeners = new Set<(presence: PersonalPresence) => void>();
  private readonly fatigue: FatigueService;
  private readonly emotions: EmotionStorage;
  private readonly agentDir: string;
  private readonly now: () => Date;
  private readonly watchers = new Map<string, FSWatcher>();
  private presence: PersonalPresence = restingPresence;
  private main: { projectId: string; sessionId: string } | undefined;
  private conversation: Conversation | undefined;
  private shownConversation: { act: Conversation | undefined; at: number } = { act: undefined, at: 0 };
  private background: "work" | "wait" | undefined;
  private finished: { act: "done" | "fail"; until: number } | undefined;
  /** 见过的后台运行状态；第一次读到的都算旧的，不为启动前结束的任务变脸。 */
  private known: Map<string, PersonalOverviewRun["status"]> | undefined;
  private busyAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private overviewTimer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly sources: PersonalPresenceSources) {
    this.fatigue = sources.fatigue ?? new FatigueService();
    this.emotions = sources.emotions ?? new EmotionStorage();
    this.agentDir = sources.agentDir ?? globalAgentDir();
    this.now = sources.now ?? (() => new Date());
  }

  subscribe(listener: (presence: PersonalPresence) => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) void this.refresh(true);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  }

  async current(): Promise<PersonalPresence> {
    await this.refresh(this.known === undefined);
    return this.presence;
  }

  /** 用户看过没做成的结果后收起。 */
  acknowledge(): void {
    if (this.finished?.act !== "fail") return;
    this.finished = undefined;
    void this.refresh(false);
  }

  /** 各项目 Host 的运行事件；逐字输出很密，只在活动真的变化时重算。 */
  observe(projectId: string, event: AgentHostEvent | undefined): void {
    if (this.closed || this.listeners.size === 0 || !event) return;
    if (event.type === "run.started" || event.type === "permission.requested" || event.type === "permission.resolved" || isTerminalRunEvent(event)) this.scheduleOverview();
    if (!this.main || projectId !== this.main.projectId || event.sessionId !== this.main.sessionId) return;
    if (isTerminalRunEvent(event)) {
      this.conversation = undefined;
      this.busyAt = this.now().getTime();
      if (event.type === "run.failed") this.finished = { act: "fail", until: Infinity };
      void this.refresh(false);
      return;
    }
    const next = conversationActivity(event);
    if (next === undefined || next === this.conversation) return;
    // 新的一轮开始，上一次的结果不用再挂着。
    if (event.type === "run.started") this.finished = undefined;
    this.conversation = next;
    void this.refresh(false);
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
    this.stop();
  }

  private stop(): void {
    clearTimeout(this.timer);
    clearTimeout(this.overviewTimer);
    this.overviewTimer = undefined;
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    this.known = undefined;
    this.conversation = undefined;
    this.finished = undefined;
  }

  private scheduleOverview(): void {
    this.overviewTimer ??= setTimeout(() => { this.overviewTimer = undefined; void this.refresh(true); }, overviewSettleMs);
  }

  private refresh(readOverview: boolean): Promise<void> {
    const next = this.queue.then(async () => await this.compute(readOverview));
    // 状态只影响头像；读不到时保留上一次的样子，下一次重算再试。
    this.queue = next.catch(() => undefined);
    return this.queue;
  }

  private async compute(readOverview: boolean): Promise<void> {
    if (this.closed) return;
    this.main = await this.sources.main();
    if (readOverview && this.main) this.applyOverview(await this.sources.overview().catch(() => undefined));
    const { lastMessageTime } = await this.fatigue.read();
    const companion = await this.sources.companion();
    const { fatigue, level: tiredness } = this.fatigue.status();
    const level = companion ? tiredness : restingPresence.vital;
    const now = this.now();
    const time = now.getTime();
    const emotion = await this.emotions.readBlended(this.main?.sessionId, fatigue, now);
    const age = time - Date.parse(emotion.updatedAt);
    const settled = !(age <= (emotion.source === "base" ? BASE_DECAY_MS : CONTEXT_DECAY_MS));
    const mood = companion ? personalMood(emotion, settled ? undefined : age) : restingPresence.mood;
    if (this.conversation && this.main && !this.sources.running(this.main.projectId, this.main.sessionId)) this.conversation = undefined;
    if (this.finished && this.finished.until <= time) this.finished = undefined;
    const conversation = this.steadyConversation(time);
    const busy = this.background === "wait" ? "wait" : conversation ?? this.finished?.act ?? this.background;
    if (busy) this.busyAt = time;
    const act = busy ?? (listeningToMusic(level, time - Math.max(this.busyAt, Date.parse(lastMessageTime))) ? "music" : "idle");
    if (this.listeners.size > 0) {
      this.watchState();
      this.schedule(Math.min(
        this.background ? activeTickMs : tickMs,
        mood === "surprised" ? surprisedMs - age + 50 : Infinity,
        this.finished ? this.finished.until - time : Infinity,
        conversation !== this.conversation ? this.shownConversation.at + activityDwellMs - time : Infinity
      ));
    }
    if (act === this.presence.act && mood === this.presence.mood && level === this.presence.vital) return;
    this.presence = { vital: level, act, mood };
    for (const listener of this.listeners) listener(this.presence);
  }

  private steadyConversation(time: number): Conversation | undefined {
    const shown = this.shownConversation;
    if (this.conversation !== shown.act && (shown.act === undefined || this.conversation === "wait" || time - shown.at >= activityDwellMs)) {
      this.shownConversation = { act: this.conversation, at: time };
    }
    return this.shownConversation.act;
  }

  private applyOverview(overview: PersonalOverview | undefined): void {
    if (!overview) return;
    const previous = this.known;
    this.known = new Map(overview.runs.map(run => [run.id, run.status]));
    this.background = overview.approvals.length > 0 || overview.runs.some(run => run.status === "waiting") ? "wait"
      : overview.runs.some(run => run.status === "running") ? "work" : undefined;
    if (!previous) return;
    const ended = overview.runs.filter(run => (run.status === "completed" || run.status === "failed") && previous.get(run.id) !== run.status
      && (previous.has(run.id) || Date.parse(run.endedAt ?? run.startedAt) > this.now().getTime() - 2 * tickMs));
    if (ended.some(run => run.status === "failed")) this.finished = { act: "fail", until: Infinity };
    // 没有新内容的例行检查不算做完一件事。
    else if (ended.some(run => !run.quiet && (run.kind === "dispatch" || run.told)) && this.finished?.act !== "fail") this.finished = { act: "done", until: this.now().getTime() + doneMs };
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(this.background !== undefined), Math.max(20, delay));
  }

  /** 状态文件都是写临时文件再改名，所以监听目录。目录还没建时下次重算再试。 */
  private watchState(): void {
    const session = this.main?.sessionId;
    for (const [directory, changed] of [
      [this.agentDir, (name: string) => name.startsWith("fatigue.json")],
      [this.emotions.directory, (name: string) => name.startsWith("base.md")],
      [path.join(this.emotions.directory, "context"), (name: string) => session !== undefined && name.startsWith(`${session}.md`)]
    ] as const) {
      // 换了主对话时 context 目录的判断要跟着变，键里带上会话。
      const key = directory.endsWith("context") ? `${directory}\0${session ?? ""}` : directory;
      if (this.watchers.has(key)) continue;
      for (const [old, watcher] of this.watchers) if (old.startsWith(`${directory}\0`)) { watcher.close(); this.watchers.delete(old); }
      try {
        const watcher = watch(directory, { persistent: false }, (_event, name) => { if (name === null || changed(name)) void this.refresh(false); });
        watcher.on("error", () => { watcher.close(); this.watchers.delete(key); });
        this.watchers.set(key, watcher);
      } catch { /* 目录不存在 */ }
    }
  }
}

/** 主对话的一个运行事件对应的活动；不改变活动的事件返回 undefined。 */
function conversationActivity(event: AgentHostEvent): Conversation | undefined {
  switch (event.type) {
    case "run.started":
    case "reasoning.started":
    case "reasoning.delta":
    case "tool.completed":
    case "tool.failed": return "think";
    case "assistant.delta": return "speak";
    case "tool.started": return event.tool === "AskUserQuestion" ? "wait" : "work";
    case "permission.resolved": return "work";
    case "permission.requested": return "wait";
    default: return undefined;
  }
}
