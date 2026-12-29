import assert from "node:assert/strict";
import { link, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { GoBackendFallbackLog } from "../src/runtime/goBackend/fallbackLog.js";

async function fixture(context: TestContext) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "go-fallback-log-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "go-backend.jsonl");
  const records = async () => (await readFile(file, "utf8")).trimEnd().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
  return { directory, file, records };
}

test("按模块、原因和服务端版本分别计数，只写固定字段", async context => {
  const { directory, file, records } = await fixture(context);
  const log = new GoBackendFallbackLog(directory);
  // 多出来的字段不能进入记录。
  const extra = { message: "/secret/path" };
  for (let index = 0; index < 5; index += 1) log.record({ module: "workspaceScan", reason: "unsupported_glob", serverVersion: "1", ...extra });
  log.record({ module: "workspaceScan", reason: "unsupported_glob", serverVersion: "2" });
  log.record({ module: "usageScan", reason: "unsupported_glob" });
  await log.close();
  await log.close();
  const written = await records();
  assert.deepEqual(written.map(({ t: _time, ...record }) => record), [
    ...[1, 2, 4].map(count => ({ module: "workspaceScan", reason: "unsupported_glob", count, serverVersion: "1" })),
    { module: "workspaceScan", reason: "unsupported_glob", count: 1, serverVersion: "2" },
    { module: "usageScan", reason: "unsupported_glob", count: 1 },
    { module: "workspaceScan", reason: "unsupported_glob", count: 5, serverVersion: "1" }
  ]);
  for (const { t } of written) assert.equal(new Date(t as string).toISOString(), t);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("没有回退时不创建文件", async context => {
  const { directory } = await fixture(context);
  await new GoBackendFallbackLog(directory).close();
  assert.deepEqual(await readdir(directory), []);
});

test("写满后换文件，只保留上一份", async context => {
  const { directory, file } = await fixture(context);
  for (let round = 0; round < 8; round += 1) {
    const log = new GoBackendFallbackLog(directory, 300);
    for (let index = 0; index < 8; index += 1) log.record({ module: "workspaceScan", reason: "internal" });
    await log.close();
  }
  assert.deepEqual((await readdir(directory)).sort(), ["go-backend.jsonl", "go-backend.jsonl.1"]);
  for (const name of [file, `${file}.1`]) assert.ok((await stat(name)).size <= 300);
});

test("目标是软链或硬链接时不写入，也不抛错", { skip: process.platform === "win32" && "requires POSIX links" }, async context => {
  for (const create of [symlink, link]) {
    const { directory, file } = await fixture(context);
    const target = path.join(directory, "target");
    await writeFile(target, "");
    await create(target, file);
    const log = new GoBackendFallbackLog(directory);
    log.record({ module: "workspaceScan", reason: "internal" });
    await log.close();
    assert.equal(await readFile(target, "utf8"), "");
  }
});
