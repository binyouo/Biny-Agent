import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfigFile, saveConfigFile } from "../src/config/loader.js";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { publishSkillVersion, readManagedSkillVersion, rollbackSkillVersion } from "../src/extensions/skillVersions.js";
import { atomicWriteUtf8File } from "../src/tools/file/safeFileIo.js";
import { syncDirectory } from "../src/utils/fs.js";

async function temporaryDirectory(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "biny files 中文 ")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return root;
}

// 反复打开文件，每次停留几毫秒，和别的 Biny 进程、编辑器或杀毒软件读取时一样。
const reader = `const fs = require("node:fs"), pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3);
process.stdout.write("ready");
for (;;) for (const file of process.argv.slice(1)) {
  let descriptor;
  try { descriptor = fs.openSync(file, "r"); } catch { continue; }
  pause(); fs.closeSync(descriptor); pause();
}`;

test("设置和项目文件正被其他程序读取时，仍能保存", { timeout: 60_000 }, async (t) => {
  const root = await temporaryDirectory(t);
  const file = path.join(root, "notes.txt"), config = configSchema.parse(defaultConfig);
  await saveConfigFile(root, config);
  const saved = await loadConfigFile(root);
  await writeFile(file, "0");
  const child = spawn(process.execPath, ["-e", reader, path.join(root, "config.json"), file], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await once(child.stdout, "data");
    for (let round = 1; round <= 40; round += 1) {
      await saveConfigFile(root, config);
      await atomicWriteUtf8File(file, String(round), undefined);
    }
  } finally {
    child.kill();
    await once(child, "exit");
  }
  assert.deepEqual(await loadConfigFile(root), saved);
  assert.equal(await readFile(file, "utf8"), "40");
  assert.deepEqual((await readdir(root)).filter((name) => name.includes("tmp")), [], "不留下临时文件");
});

test("安装、更新和回滚 Skill", async (t) => {
  const root = path.join(await temporaryDirectory(t), "skills");
  await mkdir(root);
  const source = { owner: "example", repository: "skills", branch: "main", directory: "notes" };
  const publish = async (body: string, expectedVersion?: string) => {
    const preparedDirectory = path.join(root, `.prepared-${body}`);
    await mkdir(preparedDirectory);
    await writeFile(path.join(preparedDirectory, "SKILL.md"), body);
    return await publishSkillVersion({ root, name: "notes", preparedDirectory, revision: body.repeat(40), source, expectedVersion });
  };
  const body = async (): Promise<string> => await readFile(path.join(root, "notes", "SKILL.md"), "utf8");
  const first = await publish("a");
  assert.equal(await body(), "a");
  const second = await publish("b", first.id);
  assert.equal(await body(), "b");
  assert.deepEqual(await readManagedSkillVersion(root, "notes"), second);
  assert.equal((await rollbackSkillVersion(root, "notes", second.id)).id, first.id);
  assert.equal(await body(), "a");
  assert.deepEqual((await readdir(root)).filter((name) => name.startsWith(".skill-link-")), [], "不留下旧链接");
});

test("目录变化落盘在各系统上都不报错", async (t) => {
  await syncDirectory(await temporaryDirectory(t));
});
