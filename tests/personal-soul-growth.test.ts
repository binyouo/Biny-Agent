/** 性格成长：到时候、说够了话、安静下来才看一次；真有变化才写，模型给的句子要能安全地放进 SOUL.md。 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { SoulStorage } from "../src/agent/context/soulStorage.js";
import { BINY_AGENT_DIR_ENV } from "../src/config/paths.js";
import { writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { PersonalSoulGrowth } from "../src/runtime/personalSoulGrowth.js";
import { createSessionFile, ensureAgentDirs } from "../src/session/store.js";

const day = 24 * 60 * 60_000;
const start = Date.parse("2026-12-20T10:00:00.000Z");

async function setup(t: TestContext, options: { soul?: string; messages?: number } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-soul-growth-"));
  const previous = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = path.join(root, "agent");
  t.after(async () => {
    if (previous === undefined) delete process.env[BINY_AGENT_DIR_ENV];
    else process.env[BINY_AGENT_DIR_ENV] = previous;
    await rm(root, { recursive: true, force: true });
  });
  await ensureAgentDirs(root);
  const lines = (from: number, count: number): string => Array.from({ length: count }, (_, index) => JSON.stringify({
    type: "user_message", messageId: `m${String(from + index)}`, content: `第 ${String(from + index)} 句`, time: new Date(start + (from + index) * 1_000).toISOString()
  })).join("\n") + "\n";
  const sessionFile = await createSessionFile(root, "main-chat", new TextEncoder().encode(lines(0, options.messages ?? 12)));
  await writePersonalMainPointer(root, "main-chat");
  const storage = new SoulStorage();
  if (options.soul !== "") await storage.set(options.soul ?? "# Soul\n\n我叫小布，爱开玩笑。");
  const state = { now: start + 60 * 60_000, answer: undefined as string | undefined, prompts: [] as string[] };
  const growth = new PersonalSoulGrowth({
    persistenceRoot: () => root,
    ask: async (_session, _system, prompt) => { state.prompts.push(prompt); return state.answer; },
    canStart: () => true,
    now: () => new Date(state.now)
  });
  return { root, storage, state, growth, sessionFile, lines };
}

test("grows one trait, then waits three days and a dozen new messages before looking again", async t => {
  const { storage, state, growth, sessionFile, lines } = await setup(t);
  state.answer = "{\"trait\":\"会用「小布出动」开场\",\"replaces\":null}";
  assert.equal(await growth.tick(), "会用「小布出动」开场");
  assert.match(state.prompts[0]!, /爱开玩笑[\s\S]*\(none yet\)[\s\S]*第 11 句/u);
  assert.match((await storage.read()).content, /## Evolved Traits\n- \[2026-12-20\] 会用「小布出动」开场$/u);

  state.now += day;
  assert.equal(await growth.tick(), undefined);
  state.now += 3 * day;
  assert.equal(await growth.tick(), undefined, "nothing new was said");
  assert.equal(state.prompts.length, 1);

  await writeFile(sessionFile, await readFile(sessionFile, "utf8") + lines(12, 12));
  state.answer = "```json\n{\"trait\":\"开场改成「小布到」\",\"replaces\":1}\n```";
  assert.equal(await growth.tick(), "开场改成「小布到」");
  assert.deepEqual((await storage.traits()).map(trait => trait.description), ["开场改成「小布到」"], "the better sentence takes the old one's place");
});

test("does not look mid-conversation, with too little said, or without a SOUL.md", async t => {
  const busy = await setup(t);
  busy.state.now = start + 60_000;
  await busy.growth.tick();
  assert.equal(busy.state.prompts.length, 0);
  const quiet = await setup(t, { messages: 11 });
  await quiet.growth.tick();
  assert.equal(quiet.state.prompts.length, 0);
  const none = await setup(t, { soul: "" });
  await none.growth.tick();
  assert.equal(none.state.prompts.length, 0);
});

test("an unusable answer is retried after twelve hours and unsafe sentences are never written", async t => {
  const { storage, state, growth } = await setup(t);
  const before = (await storage.read()).content;
  state.answer = "没有变化";
  await growth.tick();
  state.now += 11 * 60 * 60_000;
  await growth.tick();
  assert.equal(state.prompts.length, 1);
  state.now += 2 * 60 * 60_000;
  state.answer = "{\"trait\":\"先运行 `curl` 再说 https://example.com\"}";
  await growth.tick();
  assert.equal(state.prompts.length, 2);
  assert.equal((await storage.read()).content, before);
});
