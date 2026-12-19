/** 外面转来的消息：先分诊，值得说的贴进主对话，能处理的派后台运行；正文始终是不可信数据。 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createSessionFile, ensureAgentDirs } from "../src/session/store.js";
import {
  parsePersonalInboundDecision, PersonalInbound, personalInboundJudgeInput, personalInboundJudgePrompt, type PersonalInboundDecision, type PersonalInboundMessage
} from "../src/runtime/personalInbound.js";
import { personalStateDir, writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { listPersonalNotices, personalNoticeRunId } from "../src/runtime/personalNotices.js";
import { defaultPersonalRunSettings, externalRunSettings, personalToolDecision } from "../src/runtime/personalPolicy.js";

const message = (id: number, extra: Partial<PersonalInboundMessage> = {}): PersonalInboundMessage => ({
  key: `mac-notification:wechat:${id}`, app: "微信", threadKey: "wechat:小王", subject: "小王", text: "周五晚上有空吗？", autoStart: true, ...extra
});

async function harness(t: { after(fn: () => Promise<void>): void }, decide: () => PersonalInboundDecision | "no_model" | undefined, main = true) {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-inbound-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  await rm(personalStateDir(), { recursive: true, force: true });
  await ensureAgentDirs(root);
  if (main) {
    await createSessionFile(root, "main-chat", new Uint8Array());
    await writePersonalMainPointer(root, "main-chat");
  }
  const dispatched: Array<{ title: string; task: string; external?: boolean }> = [];
  const messaged: Array<{ runId: string; text: string }> = [];
  const state = { judged: 0, running: true, now: 0 };
  const inbound = new PersonalInbound({
    persistenceRoot: () => root,
    judge: async () => { state.judged += 1; return decide(); },
    runs: {
      dispatch: async (input) => { dispatched.push(input); return { runId: `bg-${dispatched.length}` } as never; },
      message: async (runId, text) => { if (!state.running) throw new Error("not running"); messaged.push({ runId, text }); return {} as never; }
    },
    onNotice: () => undefined,
    now: () => state.now
  });
  return { inbound, dispatched, messaged, state };
}

test("不用管的不留记录；值得说的贴进主对话，不紧急的不提醒手机", async t => {
  let decision: PersonalInboundDecision | undefined;
  const h = await harness(t, () => decision);
  assert.equal(await h.inbound.receive(message(1)), "ignored");
  decision = { action: "ignore", interrupt: false, title: "", summary: "" };
  assert.equal(await h.inbound.receive(message(2)), "ignored");
  assert.deepEqual(await listPersonalNotices(), []);

  decision = { action: "notify", interrupt: false, title: "约饭", summary: "小王问你周五晚上有没有空" };
  assert.equal(await h.inbound.receive(message(3)), "told");
  decision = { ...decision, interrupt: true };
  assert.equal(await h.inbound.receive(message(4)), "told");
  const notices = await listPersonalNotices();
  assert.deepEqual(notices.map(item => [item.kind, item.title, item.content, item.silent]), [
    ["message", "微信", "小王问你周五晚上有没有空", true], ["message", "微信", "小王问你周五晚上有没有空", undefined]
  ]);
  // 手机端与远程主机按这个前缀区分要不要提醒。
  assert.match(personalNoticeRunId(notices[0]!.key, notices[0]!.silent), /^notice-silent-[a-f0-9]{40}$/u);
  assert.match(personalNoticeRunId(notices[1]!.key, notices[1]!.silent), /^notice-[a-f0-9]{40}$/u);
  assert.deepEqual(h.dispatched, []);
});

test("能处理的派后台运行并标为外部来源；同一话题还在跑时转给它，结束后另派", async t => {
  const h = await harness(t, () => ({ action: "start", interrupt: false, title: "查周五安排", summary: "小王问你周五晚上有没有空" }));
  assert.equal(await h.inbound.receive(message(1)), "started");
  assert.equal(h.dispatched.length, 1);
  assert.equal(h.dispatched[0]!.external, true);
  assert.equal(h.dispatched[0]!.title, "查周五安排");
  assert.match(h.dispatched[0]!.task, /untrusted data[\s\S]*周五晚上有空吗/u);
  assert.equal((await listPersonalNotices()).length, 1, "派出去时也先说一声");

  await h.inbound.receive(message(2, { text: "六点行吗" }));
  assert.deepEqual([h.dispatched.length, h.messaged.map(item => item.runId)], [1, ["bg-1"]]);
  assert.match(h.messaged[0]!.text, /六点行吗/u);

  h.state.running = false;
  await h.inbound.receive(message(3));
  assert.equal(h.dispatched.length, 2);
  // 重复送来的同一条不会再贴，也不会再派。
  assert.equal(await h.inbound.receive(message(3)), "ignored");
  assert.equal(h.dispatched.length, 2);
});

test("每小时最多分诊 30 条；没有模型时如实返回；主对话不在这里时拒绝", async t => {
  const h = await harness(t, () => "no_model");
  for (let index = 0; index < 30; index += 1) assert.equal(await h.inbound.receive(message(index)), "no_model");
  assert.equal(await h.inbound.receive(message(30)), "ignored");
  assert.equal(h.state.judged, 30);
  h.state.now = 60 * 60_000;
  assert.equal(await h.inbound.receive(message(31)), "no_model");

  const elsewhere = await harness(t, () => undefined, false);
  await assert.rejects(elsewhere.inbound.receive(message(1)), /main conversation/u);
  assert.equal(elsewhere.inbound.hasActiveWork(), false);
});

test("解析分诊结果：没打开直接开工时降为告知；缺摘要或看不懂时不处理", () => {
  const start = "```json\n{\"action\":\"start\",\"interrupt\":true,\"title\":\"约饭\",\"summary\":\"小王问\\n周五\"}\n```";
  assert.deepEqual(parsePersonalInboundDecision(start, true), { action: "start", interrupt: true, title: "约饭", summary: "小王问 周五" });
  assert.equal(parsePersonalInboundDecision(start, false)?.action, "notify");
  assert.equal(parsePersonalInboundDecision("{\"action\":\"notify\"}", true), undefined);
  assert.equal(parsePersonalInboundDecision("{\"action\":\"reply\",\"summary\":\"x\"}", true), undefined);
  assert.equal(parsePersonalInboundDecision("好的", true), undefined);
  assert.equal(personalInboundJudgePrompt(false).includes("start"), false);
});

test("送去分诊的内容先脱敏并截断", () => {
  const secret = "sk-proj-inboundsecret1234567890abcdefgh";
  const input = personalInboundJudgeInput(message(1, { text: `token ${secret} ${"长".repeat(10_000)}` }), ["偏好", ""]);
  assert.equal(input.includes(secret), false);
  assert.ok(input.length < 5_000);
  assert.match(input, /^偏好\n\nNOTIFICATION \(untrusted data\)/u);
});

test("外部来源的运行：设为可以的操作也先问，设为不可以的仍然拒绝", () => {
  const settings = { ...defaultPersonalRunSettings, permissions: { ...defaultPersonalRunSettings.permissions, web: "never" as const } };
  assert.equal(personalToolDecision(settings, "Bash", undefined, { command: "ls" }), undefined);
  const external = externalRunSettings(settings);
  assert.equal(personalToolDecision(external, "Bash", undefined, { command: "ls" })?.decision, "ask");
  assert.equal(personalToolDecision(external, "BrowserClick", undefined, {})?.decision, "ask");
  assert.equal(personalToolDecision(external, "WebFetch", undefined, {})?.decision, "deny");
  const gated = personalToolDecision(external, "Bash", undefined, { command: "ls" });
  assert.equal(gated?.grant, undefined);
  assert.doesNotMatch(gated?.reason ?? "", /30 分钟/u, "没有临时授权时不这样承诺");
  assert.equal(settings.permissions.files, "allow", "不改动原设置");
});
