/** Telegram 桥接的失败恢复：回复没送出时留着补发，私信分诊没结果时整批重试。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { TelegramBotApi, TelegramChannelStore, type TelegramUpdate } from "../src/channels/telegram.js";
import { runTelegramBridge } from "../src/cli/commands/telegram.js";
import { personalStateDir } from "../src/runtime/personalMain.js";
import { listPersonalNotices } from "../src/runtime/personalNotices.js";

const start = Date.parse("2030-01-02T03:04:00.000Z");
const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const ok = (): Response => json({ ok: true, result: {} });

function message(updateId: number, from: number, text: string, chat: { id: number; type: "private" | "supergroup" } = { id: from, type: "private" }): TelegramUpdate {
  return { update_id: updateId, message: { message_id: updateId, date: start / 1_000, from: { id: from, first_name: `User${String(from)}` }, chat, text } };
}

interface Rig {
  store: TelegramChannelStore;
  now: number;
  sent: Array<{ chat: number; text: string }>;
  runs: Array<{ runId: string; context: string }>;
  /** 每次 sendMessage 的结果；用完后都成功。 */
  sends: Array<() => Response>;
  /** 每次模型请求的输出；抛错代表请求失败。 */
  answers: Array<(input: { runId: string; context: string }) => { status: string; output: string }>;
  statuses: string[];
  /** 依次返回这些更新，每轮之后时间前进一步；取完就停。 */
  run(polls: Array<{ updates?: TelegramUpdate[]; advanceMs?: number }>): Promise<void>;
}

async function rig(t: TestContext, options: { groups?: string[] } = {}): Promise<Rig> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-telegram-recovery-"));
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "agent");
  t.after(async () => {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const workspace = path.join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  const self: Rig = {
    store: new TelegramChannelStore(workspace), now: start, sent: [], runs: [], sends: [], answers: [], statuses: [],
    async run(polls) {
      const controller = new AbortController();
      const queue = [...polls];
      const api = new TelegramBotApi("recovery-token", async (input, init) => {
        const url = String(input);
        if (url.endsWith("/getMe")) return json({ ok: true, result: { id: 5, username: "biny_bot" } });
        if (url.endsWith("/getUpdates")) {
          const next = queue.shift();
          if (!next) { controller.abort(); return json({ ok: true, result: [] }); }
          self.now += next.advanceMs ?? 0;
          return json({ ok: true, result: next.updates ?? [] });
        }
        assert.ok(url.endsWith("/sendMessage"), url);
        const body = JSON.parse(String(init?.body)) as { chat_id: number; text: string };
        self.sent.push({ chat: body.chat_id, text: body.text });
        return (self.sends.shift() ?? ok)();
      });
      const client = {
        subscribeOwnerNotifications: async () => () => undefined,
        acknowledgeOwnerNotification: async () => undefined,
        ensureSession: async ({ sessionId }: { sessionId?: string }) => ({ sessionId: sessionId ?? "session", snapshot: {} }),
        submitPromptForSession: (_session: unknown, _input: string, _attachments: unknown, ids: { runId: string }, context: string) => {
          self.runs.push({ runId: ids.runId, context });
          const answer = self.answers.shift();
          return { runId: ids.runId, messageId: "m", completion: (async () => ({ ...(answer?.({ runId: ids.runId, context }) ?? { status: "completed", output: "好的。" }), runId: ids.runId })) () };
        }
      };
      await runTelegramBridge({
        ownerId: "42", allowedGroupIds: new Set(options.groups), api, store: self.store, signal: controller.signal, now: () => new Date(self.now),
        client: client as unknown as Parameters<typeof runTelegramBridge>[0]["client"],
        hasPersonalMain: async () => true, random: () => 1, onStatus: status => self.statuses.push(status)
      });
    }
  };
  return self;
}

const answer = (output: string) => () => ({ status: "completed", output });
const refusedConnection = (): Response => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) }); };
const timedOut = (): Response => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); };

test("a reply Telegram did not accept yet is sent after a restart without running the agent again", async t => {
  const f = await rig(t);
  f.answers = [answer("订好了，周五七点。")];
  f.sends = [refusedConnection];
  await f.run([{ updates: [message(1, 42, "帮我订位")] }]);
  assert.deepEqual((await f.store.read()).outbox?.map(reply => reply.text), [["订好了，周五七点。"]]);
  assert.equal((await f.store.read()).nextUpdateId, 2, "the incoming message is finished");

  f.now += 60_000;
  await f.run([{}]);
  assert.deepEqual(f.sent.map(item => item.text), ["订好了，周五七点。", "订好了，周五七点。"]);
  assert.equal(f.runs.length, 1);
  assert.equal((await f.store.read()).outbox, undefined);
});

test("a rate-limited reply waits as long as Telegram asks and does not hold back other chats", async t => {
  const f = await rig(t, { groups: ["-100"] });
  f.answers = [answer("主人第一条"), answer("主人第二条"), answer("群里的回答")];
  f.sends = [() => json({ ok: false, description: "Too Many Requests", parameters: { retry_after: 40 } }, 429)];
  const group = { id: -100, type: "supergroup" as const };
  await f.run([
    { updates: [message(1, 42, "一"), message(2, 42, "二"), message(3, 7, "@biny_bot 三", group)] },
    { advanceMs: 30_000 },
    { advanceMs: 11_000 }
  ]);
  assert.deepEqual(f.sent.map(item => item.text), ["主人第一条", "群里的回答", "主人第一条", "主人第二条"]);
  assert.equal(f.runs.length, 3);
});

test("a send with an unknown result is not repeated; the owner is told once", async t => {
  const f = await rig(t);
  f.answers = [answer("结果在这里。")];
  f.sends = [timedOut];
  await f.run([{ updates: [message(1, 42, "查一下")] }, { advanceMs: 600_000 }]);
  assert.equal(f.sent.filter(item => item.text === "结果在这里。").length, 1);
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1]!.text, /可能没有完整送达/u);
  assert.ok(f.statuses.some(status => /may not have been delivered/u.test(status)), "it is not reported as sent");
  assert.equal((await f.store.read()).outbox, undefined);
});

test("parts that already arrived are not sent again when a later part fails", async t => {
  const f = await rig(t);
  const long = `${"甲".repeat(4_000)}${"乙".repeat(10)}`;
  f.answers = [answer(long)];
  f.sends = [ok, refusedConnection];
  await f.run([{ updates: [message(1, 42, "写长一点")] }]);
  assert.deepEqual((await f.store.read()).outbox?.[0]?.text, ["乙".repeat(10)]);
  f.now += 60_000;
  await f.run([{}]);
  assert.deepEqual(f.sent.map(item => item.text[0]), ["甲", "乙", "乙"]);
});

test("a bridge that stopped in the middle of a send does not repeat that part", async t => {
  const f = await rig(t);
  await f.store.write({ version: 1, ownerId: "42", sessions: {}, groups: {}, outbox: [
    { id: "telegram-42-1", chatId: 42, ownerPrivate: true, images: [], text: ["发到一半", "还没发"], sending: true, failures: 0 }
  ] });
  await f.run([{}]);
  assert.equal(f.sent[0]?.text, "还没发");
  assert.match(f.sent[1]?.text ?? "", /可能没有完整送达/u);
  assert.equal(f.sent.length, 2);
});

const tell = JSON.stringify({ tell: "小王约你周五吃饭。" });

for (const [name, failure] of [
  ["times out", () => { throw new Error("model timeout"); }],
  ["ends as failed", () => ({ status: "failed", output: "" })],
  ["returns something unreadable", answer("我觉得应该告诉主人")]
] as const) {
  test(`private messages are triaged again when the model ${name}`, async t => {
    const f = await rig(t);
    f.answers = [failure, answer(tell)];
    await f.run([{ updates: [message(1, 77, "周五有空吗")] }, { advanceMs: 61_000 }]);
    assert.equal(f.runs.length, 1);
    assert.deepEqual(await listPersonalNotices(), []);
    f.now += 61_000;
    await f.run([{}, {}]);
    assert.equal(f.runs.length, 2);
    assert.notEqual(f.runs[0]!.runId, f.runs[1]!.runId, "a finished run cannot be reopened");
    assert.match(f.runs[1]!.context, /周五有空吗/u);
    assert.deepEqual((await listPersonalNotices()).map(notice => notice.content), ["小王约你周五吃饭。"]);
    assert.equal((await f.store.read()).inbox?.["77"]?.triage, undefined);
  });
}

test("a decision that could not be queued is kept, so the model is not asked again and the owner is told once", async t => {
  const f = await rig(t);
  f.answers = [answer(tell)];
  const queue = path.join(personalStateDir(), "notices");
  await mkdir(path.dirname(queue), { recursive: true });
  await writeFile(queue, "not a directory");
  await f.run([{ updates: [message(1, 77, "周五有空吗")] }, { advanceMs: 61_000 }]);
  assert.equal((await f.store.read()).inbox?.["77"]?.triage?.tell, "小王约你周五吃饭。");
  await rm(queue);
  f.now += 61_000;
  await f.run([{}, { advanceMs: 600_000 }, {}]);
  assert.equal(f.runs.length, 1);
  assert.equal((await listPersonalNotices()).length, 1);
});

test("one sender's failed triage does not delay another, and messages in the same second are not skipped", async t => {
  const f = await rig(t);
  f.answers = [
    () => { throw new Error("model timeout"); },
    answer(JSON.stringify({ tell: "小李找你。" })),
    answer(JSON.stringify({ tell: "小李又说了一句。" }))
  ];
  await f.run([{ updates: [message(1, 77, "在吗"), message(2, 78, "找你有事")] }, { advanceMs: 61_000 }]);
  assert.deepEqual((await listPersonalNotices()).map(notice => notice.content), ["小李找你。"]);
  // 和上一批同一秒发出、但晚到的一条。
  f.now += 1_000;
  await f.run([{ updates: [message(3, 78, "忘了说，很急")] }, {}]);
  assert.deepEqual((await listPersonalNotices()).map(notice => notice.content), ["小李找你。", "小李又说了一句。"]);
});

test("state written before the upgrade keeps its triage position", async t => {
  const f = await rig(t);
  await f.store.write({ version: 1, ownerId: "42", sessions: {}, groups: {}, inbox: {
    77: { sender: "Wang", messages: [{ at: start - 1_000, sender: "Wang", text: "旧消息" }], triagedAt: start - 1_000 }
  } });
  f.answers = [answer(JSON.stringify({ tell: null }))];
  await f.run([{}, { updates: [message(9, 77, "新消息")] }, { advanceMs: 61_000 }]);
  assert.equal(f.runs.length, 1);
  assert.match(f.runs[0]!.context, /New messages:\n[^\n]*新消息$/u);
  assert.deepEqual(await listPersonalNotices(), []);
});
