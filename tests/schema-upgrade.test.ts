import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { memorySchema } from "../src/agent/context/memorySchema.js";
import { MemoryStorage } from "../src/agent/context/memoryStorage.js";
import { AGENT_DATABASE_FILE } from "../src/config/paths.js";
import { RuntimeEventAuthority } from "../src/runtime/RuntimeAuthority.js";
import { runtimeSchema } from "../src/runtime/runtimeSchema.js";
import { agentDir } from "../src/session/store.js";
import { currentSchemaVersion, readSchemaVersion, type SchemaStep, type VersionedSchema } from "../src/utils/schemaUpgrade.js";

const noBackfill = { reconcileSessions: false } as const;

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-schema-upgrade-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function appendSteps(t: TestContext, schema: VersionedSchema, ...apply: SchemaStep["apply"][]): void {
  const original = schema.steps.length;
  for (const step of apply) schema.steps.push({ to: currentSchemaVersion(schema) + 1, apply: step });
  t.after(() => { schema.steps.length = original; });
}

/** tests/fixtures/schema 是 v0.1.3 实际建出的表结构，代表已经在用户电脑上的数据库，不随代码更新。 */
async function releasedDatabase(file: string, fixture: string, seed: (database: DatabaseSync) => void): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  try {
    database.exec(await readFile(new URL(`fixtures/schema/${fixture}.sql`, import.meta.url), "utf8"));
    seed(database);
  } finally { database.close(); }
}

function inspect<T>(file: string, read: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(file, { readOnly: true });
  try { return read(database); } finally { database.close(); }
}

function schemaObjects(file: string): string[] {
  return inspect(file, (database) => [
    `version ${String(readSchemaVersion(database))}`,
    ...database.prepare("SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type, name").all()
      .map((row) => `${String(row.type)} ${String(row.name)} ${String(row.sql).replace(/\s+/gu, " ")}`)
  ]);
}

function seedTask(database: DatabaseSync): void {
  database.exec(`
    INSERT INTO task_runs VALUES ('task', 'workspace', NULL, NULL, 'running', '{}', '2026-11-20', '2026-11-20', NULL, 0);
    INSERT INTO task_events VALUES ('event', 'task', NULL, 'created', '{}', '2026-11-20');`);
}

function seedMemory(database: DatabaseSync): void {
  database.exec(`INSERT INTO memories VALUES
    ('fact', 'kept fact', '{"source":"manual","tags":[],"importance":0.5,"durability":"permanent"}', NULL, NULL, NULL,
     '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z', 1, 0, NULL)`);
}

const runtimeFile = (root: string): string => path.join(agentDir(root), "runtime.sqlite");

// 只改建表语句而不追加升级步骤，老用户的库就会缺少改动；此时这两项会失败。
test("a v0.1.3 runtime database ends up with the same schema as a new one", async (t) => {
  const [released, fresh] = [await temporaryRoot(t), await temporaryRoot(t)];
  await releasedDatabase(runtimeFile(released), "runtime-16", seedTask);
  for (const root of [released, fresh]) (await RuntimeEventAuthority.open(root, noBackfill)).close();
  assert.deepEqual(schemaObjects(runtimeFile(released)), schemaObjects(runtimeFile(fresh)));
});

test("a v0.1.3 memory database ends up with the same schema as a new one", async (t) => {
  const [released, fresh] = [await temporaryRoot(t), await temporaryRoot(t)];
  await releasedDatabase(path.join(released, AGENT_DATABASE_FILE), "memory-6", seedMemory);
  const storage = new MemoryStorage(released, { agentDir: released });
  try { assert.deepEqual((await storage.listEntries()).entries.map((entry) => entry.content), ["kept fact"]); }
  finally { storage.close(); }
  const created = new MemoryStorage(fresh, { agentDir: fresh });
  try { await created.writeEntry({ content: "new fact" }); } finally { created.close(); }
  assert.deepEqual(schemaObjects(path.join(released, AGENT_DATABASE_FILE)), schemaObjects(path.join(fresh, AGENT_DATABASE_FILE)));
});

test("runtime steps run once, in order, and keep child rows when a parent table is rebuilt", async (t) => {
  const [released, fresh] = [await temporaryRoot(t), await temporaryRoot(t)];
  await releasedDatabase(runtimeFile(released), "runtime-16", seedTask);
  const applied: string[] = [];
  appendSteps(t, runtimeSchema,
    (database) => { applied.push("add"); database.exec("ALTER TABLE task_runs ADD COLUMN priority INTEGER NOT NULL DEFAULT 3"); },
    (database) => {
      applied.push("rebuild");
      const { sql } = database.prepare("SELECT sql FROM sqlite_schema WHERE name = 'task_runs'").get() as { sql: string };
      database.exec(`${sql.replace("task_runs", "task_runs_next")};
        INSERT INTO task_runs_next SELECT * FROM task_runs;
        DROP TABLE task_runs;
        ALTER TABLE task_runs_next RENAME TO task_runs;`);
    });
  for (let attempt = 0; attempt < 2; attempt++) {
    const authority = await RuntimeEventAuthority.open(released, noBackfill);
    assert.equal(authority.databaseHandle().prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
    authority.close();
  }
  assert.deepEqual(applied, ["add", "rebuild"]);
  inspect(runtimeFile(released), (database) => {
    assert.equal(database.prepare("SELECT priority FROM task_runs WHERE task_run_id = 'task'").get()?.priority, 3);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM task_events").get()?.count, 1);
  });
  (await RuntimeEventAuthority.open(fresh, noBackfill)).close();
  assert.deepEqual(schemaObjects(runtimeFile(released)), schemaObjects(runtimeFile(fresh)));
});

test("a failed step leaves the runtime database untouched and a later start can retry", async (t) => {
  const root = await temporaryRoot(t);
  await releasedDatabase(runtimeFile(root), "runtime-16", seedTask);
  const before = schemaObjects(runtimeFile(root));
  let fail = true;
  appendSteps(t, runtimeSchema,
    (database) => { database.exec("ALTER TABLE task_runs ADD COLUMN priority INTEGER; DELETE FROM task_events;"); },
    () => { if (fail) throw new Error("step failed"); });
  await assert.rejects(RuntimeEventAuthority.open(root, noBackfill), /step failed/u);
  assert.deepEqual(schemaObjects(runtimeFile(root)), before);
  assert.equal(inspect(runtimeFile(root), (database) => database.prepare("SELECT COUNT(*) AS count FROM task_events").get()?.count), 1);
  fail = false;
  const authority = await RuntimeEventAuthority.open(root, noBackfill);
  assert.equal(authority.schemaRevision(), 18);
  authority.close();
});

test("a step that orphans rows is rolled back", async (t) => {
  const root = await temporaryRoot(t);
  await releasedDatabase(runtimeFile(root), "runtime-16", seedTask);
  appendSteps(t, runtimeSchema, (database) => { database.exec("DELETE FROM task_runs"); });
  await assert.rejects(RuntimeEventAuthority.open(root, noBackfill), /dangling references/u);
  inspect(runtimeFile(root), (database) => {
    assert.equal(readSchemaVersion(database), 16);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM task_runs").get()?.count, 1);
  });
});

test("browsing an older project upgrades it before the first writer starts", async (t) => {
  const root = await temporaryRoot(t);
  await releasedDatabase(runtimeFile(root), "runtime-16", seedTask);
  appendSteps(t, runtimeSchema, (database) => { database.exec("ALTER TABLE agent_runs ADD COLUMN label TEXT"); });
  const reader = await RuntimeEventAuthority.openReadOnly(root);
  assert.ok(reader);
  try {
    assert.equal(reader.schemaRevision(), 17);
    assert.throws(() => reader.databaseHandle().exec("DELETE FROM task_runs"), /readonly/u);
  } finally { reader.close(); }
});

test("memory steps upgrade stored facts, and a dropped table is not created again", async (t) => {
  const root = await temporaryRoot(t);
  const file = path.join(root, AGENT_DATABASE_FILE);
  await releasedDatabase(file, "memory-6", (database) => {
    seedMemory(database);
    // 活动记录和记忆共用一个库；已有的悬空引用不该挡住升级。
    database.exec(`PRAGMA foreign_keys = OFF;
      CREATE TABLE activity_sessions (id TEXT PRIMARY KEY);
      CREATE TABLE activity_events (id TEXT PRIMARY KEY, session_id TEXT REFERENCES activity_sessions(id));
      INSERT INTO activity_events VALUES ('orphan', 'missing');`);
  });
  appendSteps(t, memorySchema, (database) => {
    database.exec("ALTER TABLE memories ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0; DROP TABLE memory_metadata;");
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const storage = new MemoryStorage(root, { agentDir: root });
    try { assert.deepEqual((await storage.listEntries()).entries.map((entry) => entry.id), ["fact"]); }
    finally { storage.close(); }
  }
  inspect(file, (database) => {
    assert.equal(readSchemaVersion(database), 7);
    assert.equal(database.prepare("SELECT pinned FROM memories").get()?.pinned, 0);
    assert.equal(database.prepare("SELECT name FROM sqlite_schema WHERE name = 'memory_metadata'").get(), undefined);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM activity_events").get()?.count, 1);
  });
});

test("databases from a newer version are refused unchanged", async (t) => {
  const root = await temporaryRoot(t);
  const file = path.join(root, AGENT_DATABASE_FILE);
  await releasedDatabase(runtimeFile(root), "runtime-16", (database) => { database.exec("PRAGMA user_version = 99"); });
  await releasedDatabase(file, "memory-6", (database) => { database.exec("PRAGMA user_version = 99"); });
  await assert.rejects(RuntimeEventAuthority.open(root, noBackfill), /revision 99.*newer version/u);
  const storage = new MemoryStorage(root, { agentDir: root });
  try { await assert.rejects(storage.listEntries(), /99.*newer version/u); } finally { storage.close(); }
  for (const database of [runtimeFile(root), file]) assert.equal(inspect(database, readSchemaVersion), 99);
});

test("steps must be numbered consecutively", async (t) => {
  const root = await temporaryRoot(t);
  runtimeSchema.steps.push({ to: 18, apply: () => undefined });
  t.after(() => { runtimeSchema.steps.length = 0; });
  await assert.rejects(RuntimeEventAuthority.open(root, noBackfill), /expected 17/u);
});
