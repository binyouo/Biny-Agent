/** 头像状态：情绪文本到表情的映射、听歌的时机、旁边那句话，以及主进程服务把疲劳、情绪、运行事件和后台任务合成一个状态。 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { EmotionStorage } from "../src/agent/context/emotionStorage.js";
import { FatigueService } from "../src/agent/context/fatigue.js";
import { DesktopPersonalPresence } from "../src/desktop/electron/main/DesktopPersonalPresence.js";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";
import { buildPersonalOverview, type PersonalOverview, type PersonalOverviewRun } from "../src/runtime/personalOverview.js";
import { createRemotePeerApi, type RemoteHostProvider } from "../src/remote/api.js";
import { listeningToMusic, musicIdleMs, musicPlayMs, personalMood, personalPresenceText, surprisedMs, type PersonalPresence } from "../src/runtime/personalPresence.js";

const feeling = (mood: string, valence = 6, energy = 6): { mood: string; valence: number; energy: number } => ({ mood, valence, energy });

test("认得出的情绪词决定表情，认不出按分值", () => {
  assert.equal(personalMood(feeling("有点害羞"), 0), "shy");
  assert.equal(personalMood(feeling("Frustrated but okay"), 0), "annoyed");
  assert.equal(personalMood(feeling("说不上来", 8, 8), 0), "excited");
  assert.equal(personalMood(feeling("说不上来", 8, 4), 0), "happy");
  assert.equal(personalMood(feeling("说不上来", 2), 0), "upset");
  // 词的一部分和否定说法都不算。
  assert.equal(personalMood(feeling("slow morning"), 0), "calm");
  assert.equal(personalMood(feeling("unhappy", 3), 0), "low");
  assert.equal(personalMood(feeling("不开心", 3), 0), "low");
  assert.equal(personalMood(feeling("not happy", 3), 0), "low");
  // 吃惊很快过去；已经衰减到默认值的情绪只看分值。
  assert.equal(personalMood(feeling("惊讶"), surprisedMs), "surprised");
  assert.equal(personalMood(feeling("惊讶"), surprisedMs + 1), "calm");
  assert.equal(personalMood(feeling("生气"), undefined), "calm");
});

test("安静十分钟后听一会儿歌，犯困和睡着时不听", () => {
  assert.equal(listeningToMusic("awake", musicIdleMs - 1), false);
  assert.equal(listeningToMusic("awake", musicIdleMs), true);
  assert.equal(listeningToMusic("tired", musicIdleMs + musicPlayMs - 1), true);
  assert.equal(listeningToMusic("awake", musicIdleMs + musicPlayMs), false);
  assert.equal(listeningToMusic("awake", musicIdleMs + 30 * 60_000), true);
  assert.equal(listeningToMusic("sleepy", musicIdleMs), false);
  assert.equal(listeningToMusic("sleeping", musicIdleMs), false);
  assert.equal(listeningToMusic("awake", Number.NaN), false);
});

test("头像旁的状态文字", () => {
  assert.equal(personalPresenceText({ vital: "awake", act: "idle" }), "");
  assert.equal(personalPresenceText({ vital: "tired", act: "work" }), "有点累 · 在干活");
  assert.equal(personalPresenceText({ vital: "sleeping", act: "work" }), "睡着 · 后台在跑");
  assert.equal(personalPresenceText({ vital: "awake", act: "listen" }), "在听");
});

// 疲劳有夜间加成；把时钟平移到今天中午，测试在半夜跑也一样。
const clockOffset = new Date().setHours(12, 0, 0, 0) - Date.now();
const now = (): Date => new Date(Date.now() + clockOffset);
const main = { projectId: "home", sessionId: "main" };
const event = (type: string, extra: Record<string, unknown> = {}): AgentHostEvent => ({ type, sessionId: "main", runId: "r1", ...extra }) as unknown as AgentHostEvent;
const run = (id: string, status: PersonalOverviewRun["status"], extra: Partial<PersonalOverviewRun> = {}): PersonalOverviewRun =>
  ({ id, kind: "dispatch", title: id, status, startedAt: now().toISOString(), ...extra });

async function fixture(t: TestContext, options: { emotion?: string; lastMessageMinutesAgo?: number } = {}): Promise<{
  service: DesktopPersonalPresence; seen: PersonalPresence[]; overview: PersonalOverview; agentDir: string; running: { value: boolean };
  until(expected: Partial<PersonalPresence>): Promise<void>;
}> {
  const agentDir = await mkdtemp(path.join(os.tmpdir(), "biny-presence-"));
  const emotionDir = path.join(agentDir, "emotions");
  await mkdir(path.join(emotionDir, "context"), { recursive: true });
  const last = new Date(now().getTime() - (options.lastMessageMinutesAgo ?? 1) * 60_000).toISOString();
  const fatigueFile = path.join(agentDir, "fatigue.json");
  const fatigue = new FatigueService({ agentDir, now });
  await writeFile(fatigueFile, JSON.stringify({ ...await fatigue.read(), lastMessageTime: last }));
  const overview = buildPersonalOverview({ now: now(), backgroundRuns: [], routineRuns: [], notices: [], automations: [], approvals: [], checkInAutomationId: "check-in" });
  const running = { value: true };
  const service = new DesktopPersonalPresence({
    main: async () => main, overview: async () => overview, running: () => running.value,
    fatigue, emotions: new EmotionStorage({ configDir: agentDir, now }), agentDir, now
  });
  t.after(async () => { service.close(); await rm(agentDir, { recursive: true, force: true }); });
  const seen: PersonalPresence[] = [];
  service.subscribe((presence) => seen.push(presence));
  const until = async (expected: Partial<PersonalPresence>): Promise<void> => {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const current = await service.current();
      if (Object.entries(expected).every(([key, value]) => current[key as keyof PersonalPresence] === value)) return;
      if (Date.now() > deadline) assert.fail(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(current)}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  return { service, seen, overview, agentDir, running, until };
}

test("主对话的一轮：在想、在干活、在说、等你，结束后回到待着；别的会话不影响", async (t) => {
  const { service, until, running } = await fixture(t);
  await until({ act: "idle", vital: "awake" });
  service.observe("home", event("run.started"));
  await until({ act: "think" });
  service.observe("home", event("tool.started", { tool: "Read" }));
  await until({ act: "work" });
  service.observe("home", event("tool.started", { tool: "AskUserQuestion" }));
  await until({ act: "wait" });
  service.observe("home", event("assistant.delta"));
  await until({ act: "speak" });
  service.observe("other", event("run.completed"));
  await until({ act: "speak" });
  service.observe("home", event("run.completed"));
  await until({ act: "idle" });
  service.observe("home", event("run.failed"));
  await until({ act: "fail" });
  service.acknowledge();
  await until({ act: "idle" });
  // Host 断开、没等到结束事件时不会一直显示在想。
  service.observe("home", event("run.started"));
  await until({ act: "think" });
  running.value = false;
  await until({ act: "idle" });
});

test("后台任务：在跑、等确认、做完亮一下、失败留到看过", async (t) => {
  const { service, overview, until } = await fixture(t);
  overview.runs = [run("old", "failed")];
  await until({ act: "idle" });
  const poke = (): void => { service.observe("work", event("run.started", { sessionId: "bg" })); };
  overview.runs = [run("old", "failed"), run("a", "running")];
  poke();
  await until({ act: "work" });
  overview.approvals = [{ projectId: "home", sessionId: "bg", requestId: "p", title: "预订" }] as PersonalOverview["approvals"];
  poke();
  await until({ act: "wait" });
  overview.approvals = [];
  overview.runs = [run("old", "failed"), run("a", "completed", { endedAt: now().toISOString() })];
  poke();
  await until({ act: "done" });
  overview.runs = [run("a", "failed", { endedAt: now().toISOString() })];
  poke();
  await until({ act: "fail" });
  service.acknowledge();
  await until({ act: "idle" });
});

test("安静久了听歌；疲劳文件一变就推送", { skip: process.platform !== "darwin" }, async (t) => {
  const { seen, agentDir, until } = await fixture(t, { lastMessageMinutesAgo: 11 });
  await until({ act: "music" });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const before = seen.length;
  const file = path.join(agentDir, "fatigue.json");
  await writeFile(file, JSON.stringify({ ...await new FatigueService({ agentDir, now }).read(), lastMessageTime: now().toISOString() }));
  const deadline = Date.now() + 5_000;
  while (seen.length === before && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(seen.at(-1)?.act, "idle", "来了新消息就停下");
});

test("手机要过一次以后才收到推送；看过没做成就收起；断开后不再推", async () => {
  const working: PersonalPresence = { vital: "awake", act: "work", mood: "calm" };
  const listeners = new Set<(presence: PersonalPresence) => void>();
  let acknowledged = 0;
  const provider = { personalPages: { presence: {
    read: async () => working,
    subscribe: (listener: (presence: PersonalPresence) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    acknowledge: () => { acknowledged += 1; }
  } } } as unknown as RemoteHostProvider;
  const sent: unknown[] = [];
  const api = createRemotePeerApi(provider, (value) => sent.push(value));
  const identified = await api.handle({ id: randomUUID(), method: "identify", device: { id: randomUUID(), name: "Test phone" } }) as { personalPresence?: boolean };
  assert.equal(identified.personalPresence, true, "只有声明支持时手机才会请求");
  assert.equal(listeners.size, 0, "没要过的手机不推送");
  assert.deepEqual(await api.handle({ id: randomUUID(), method: "personal.presence" }), working);
  assert.deepEqual(await api.handle({ id: randomUUID(), method: "personal.presence", seen: true }), working);
  assert.equal(listeners.size, 1);
  assert.equal(acknowledged, 1);
  for (const listener of listeners) listener(working);
  assert.deepEqual(sent, [{ t: "personal.presence", presence: working }]);
  await api.close();
  assert.equal(listeners.size, 0);
});
