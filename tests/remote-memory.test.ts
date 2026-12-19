import assert from "node:assert/strict";
import { test } from "node:test";
import { createRemotePeerApi, remoteRequestSchema } from "../src/remote/api.js";
import type { RemoteMemoryChange, RemoteMemoryEntry, RemoteMemoryItem, RemoteMemoryStore } from "../src/remote/memory.js";

const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
const entry = (id: string, content: string, extra: Partial<RemoteMemoryEntry> = {}): RemoteMemoryEntry =>
  ({ id, content, source: "auto", durability: "permanent", updatedAt: "2026-12-01T00:00:00.000Z", ...extra });

async function open(entries: RemoteMemoryEntry[], similar: RemoteMemoryStore["similar"] = async () => []) {
  const changes: RemoteMemoryChange[] = [];
  const memory: RemoteMemoryStore = {
    entries: async (archived, offset, limit) => {
      const items = entries.filter(item => (item.archivedAt !== undefined) === archived);
      return { entries: items.slice(offset, offset + limit), total: items.length };
    },
    similar,
    change: async change => { changes.push(change); }
  };
  const peer = createRemotePeerApi({ list: async () => [], attach: async () => { throw new Error("not attached in this test"); },
    personal: async () => ({ projectId: "personal", sessionId: "main", title: "个人助手" }), memory }, () => undefined);
  const identified = await peer.handle({ id: crypto.randomUUID(), method: "identify", device: { id: crypto.randomUUID(), name: "Test phone" } }) as { features: string[] };
  const call = async (body: Record<string, unknown>) => await peer.handle(remoteRequestSchema.parse({ id: crypto.randomUUID(), ...body })) as { items: RemoteMemoryItem[]; total?: number };
  return { peer, identified, changes, call };
}

test("memories are paged, redacted and linked only to conversations the phone can open", async () => {
  const { peer, identified, call } = await open([
    entry("a", "喜欢简短的回答", { threadId: "main", messageId: "m1" }), entry("b", `key ${secret}`, { source: "manual", threadId: "gone", messageId: "m2" }),
    entry("old", "旧的", { archivedAt: "2026-12-02T00:00:00.000Z" }), ...Array.from({ length: 60 }, (_, index) => entry(`n${index}`, `note ${index}`))]);
  assert.ok(identified.features.includes("memory"));
  const first = await call({ method: "memory.list" });
  assert.equal(first.items.length, 50);
  assert.equal(first.total, 62);
  assert.equal((await call({ method: "memory.list", offset: 50 })).items.length, 12);
  assert.equal(first.items[0]!.session?.id, "main");
  assert.equal(first.items[0]!.messageId, "m1");
  assert.ok(!JSON.stringify(first).includes(secret));
  assert.deepEqual([first.items[1]!.redacted, first.items[1]!.manual, first.items[1]!.session, first.items[1]!.messageId], [true, true, undefined, undefined]);
  assert.deepEqual((await call({ method: "memory.list", archived: true })).items.map(item => item.id), ["old"]);
  await peer.close();
});

test("searching finds text first, adds similar ones, and still works without a vector model", async () => {
  const entries = [entry("tea", "每天早上喝茶"), entry("coffee", "下午喝咖啡"), entry("hidden", `值 ${secret}`)];
  const semantic = await open(entries, async () => ["coffee", "tea", "missing"]);
  assert.deepEqual((await semantic.call({ method: "memory.search", query: "喝茶" })).items.map(item => item.id), ["tea", "coffee"]);
  await semantic.peer.close();
  const plain = await open(entries, async () => { throw new Error("no vector model"); });
  assert.deepEqual((await plain.call({ method: "memory.search", query: "喝" })).items.map(item => item.id), ["tea", "coffee"]);
  assert.deepEqual((await plain.call({ method: "memory.search", query: secret.slice(0, 20) })).items, [], "redacted text cannot be guessed through search");
  await plain.peer.close();
});

test("memory changes are validated and hosts without a memory store refuse them", async () => {
  const { peer, changes, call } = await open([]);
  for (const change of [{ action: "add", content: " " }, { action: "update", content: "x" }, { action: "delete" }, { action: "clear" }, { action: "archive", id: "a", content: "x" }]) {
    assert.equal(remoteRequestSchema.safeParse({ id: crypto.randomUUID(), method: "memory.change", change }).success, false, JSON.stringify(change));
  }
  for (const change of [{ action: "add", content: " 新的 " }, { action: "update", id: "a", content: "改" }, { action: "archive", id: "a" }, { action: "restore", id: "a" }, { action: "delete", id: "a" }]) await call({ method: "memory.change", change });
  assert.deepEqual(changes, [{ action: "add", content: "新的" }, { action: "update", id: "a", content: "改" }, { action: "archive", id: "a" }, { action: "restore", id: "a" }, { action: "delete", id: "a" }]);
  await peer.close();
  const plain = createRemotePeerApi({ list: async () => [], attach: async () => { throw new Error("unused"); } }, () => undefined);
  const identified = await plain.handle({ id: crypto.randomUUID(), method: "identify", device: { id: crypto.randomUUID(), name: "Test phone" } }) as { features: string[] };
  assert.ok(!identified.features.includes("memory"));
  await assert.rejects(plain.handle({ id: crypto.randomUUID(), method: "memory.list" }), /does not share its memory/u);
  await plain.close();
});

test("clearing all memories requires a capable host and explicit confirmation", async () => {
  const { peer: limited, identified, call } = await open([]);
  assert.ok(!identified.features.includes("memoryClear"));
  await assert.rejects(call({ method: "memory.clear", confirmed: true }), /不支持/);
  await limited.close();
  let count = 0;
  const peer = createRemotePeerApi({
    list: async () => [],
    attach: async () => { throw new Error("unused"); },
    memory: {
      entries: async () => ({ entries: [], total: 0 }), similar: async () => [], change: async () => {},
      clear: async () => { count++; }
    }
  }, () => {});
  const info = await peer.handle({ id: crypto.randomUUID(), method: "identify", device: { id: crypto.randomUUID(), name: "Phone" } }) as { features: string[] };
  assert.ok(info.features.includes("memoryClear"));
  assert.equal(remoteRequestSchema.safeParse({ id: crypto.randomUUID(), method: "memory.clear", confirmed: false }).success, false);
  assert.equal(count, 0);
  await peer.handle({ id: crypto.randomUUID(), method: "memory.clear", confirmed: true });
  assert.equal(count, 1);
  await peer.close();
});
