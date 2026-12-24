import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { prepareEncryptionKey } from "../src/desktop/electron/main/DesktopSafeStorageCredentialStore.js";

const encryptionKeySwitch = "--biny-encryption-key";
type KeyApp = Parameters<typeof prepareEncryptionKey>[0];

/** 代替 Electron：和 Chromium 一样，每次启动都生成一份不同的密钥，过一会儿才写入文件。 */
async function fixture(t: TestContext, source = `
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
const directory = process.argv[process.argv.indexOf("${encryptionKeySwitch}") + 1];
setTimeout(() => writeFileSync(path.join(directory, "Local State"), randomUUID()), 300);
`): Promise<{ generator: string; userData: string; app: KeyApp }> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "biny encryption key ")));
  t.after(async () => { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const generator = path.join(root, "generator.mjs"), userData = path.join(root, "user data");
  await writeFile(generator, source);
  const app = { getAppPath: () => generator, getPath: () => userData } as unknown as KeyApp;
  return { generator, userData, app };
}

test("首次启动前先放好密钥，之后不再改动", async (t) => {
  const { app, userData } = await fixture(t);
  assert.equal(prepareEncryptionKey(app, "win32"), false);
  const key = await readFile(path.join(userData, "Local State"), "utf8");
  assert.match(key, /^[0-9a-f-]{36}$/u);
  assert.deepEqual(await readdir(userData), ["Local State"], "临时目录要清掉");
  assert.equal(prepareEncryptionKey(app, "win32"), false);
  assert.equal(await readFile(path.join(userData, "Local State"), "utf8"), key);
});

test("几个进程同时首次启动，用的是同一份密钥", async (t) => {
  const { generator, userData } = await fixture(t);
  const source = `
    import { readFileSync } from "node:fs";
    import path from "node:path";
    import { prepareEncryptionKey } from ${JSON.stringify(new URL("../src/desktop/electron/main/DesktopSafeStorageCredentialStore.ts", import.meta.url).href)};
    prepareEncryptionKey({ getAppPath: () => ${JSON.stringify(generator)}, getPath: () => ${JSON.stringify(userData)} }, "win32");
    process.stdout.write(readFileSync(path.join(${JSON.stringify(userData)}, "Local State"), "utf8"));
  `;
  const keys = await Promise.all(Array.from({ length: 4 }, async () => await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", source], { cwd: path.dirname(path.dirname(fileURLToPath(import.meta.url))) });
    let output = "", errors = "";
    child.stdout.on("data", (chunk) => { output += String(chunk); });
    child.stderr.on("data", (chunk) => { errors += String(chunk); });
    child.once("error", reject);
    child.once("close", (code) => { if (code === 0) resolve(output); else reject(new Error(errors)); });
  })));
  assert.match(keys[0]!, /^[0-9a-f-]{36}$/u);
  assert.equal(new Set(keys).size, 1);
  assert.deepEqual(await readdir(userData), ["Local State"]);
});

test("没能预先生成密钥时说明后果，不影响启动", async (t) => {
  const { app, userData } = await fixture(t, "process.exit(3);\n");
  const report = t.mock.method(console, "error", () => {});
  assert.equal(prepareEncryptionKey(app, "win32"), false);
  assert.match(String(report.mock.calls[0]?.arguments[0]), /加密密钥/u);
  assert.deepEqual(await readdir(userData), []);
});

test("临时进程只在自己的目录里生成密钥，就绪后退出", async (t) => {
  const { app } = await fixture(t);
  const calls: unknown[] = [];
  process.argv.push(encryptionKeySwitch, "C:\\Users\\me\\AppData\\Roaming\\Biny\\key-1");
  try {
    assert.equal(prepareEncryptionKey({
      ...app, setPath: (name, directory) => { calls.push([name, directory]); }, whenReady: async () => { calls.push("ready"); }, exit: (code) => { calls.push(["exit", code]); }
    }, "win32"), true);
  } finally {
    process.argv.splice(-2);
  }
  await Promise.resolve();
  assert.deepEqual(calls, [["userData", "C:\\Users\\me\\AppData\\Roaming\\Biny\\key-1"], "ready", ["exit", 0]]);
});

test("其他系统的密钥在钥匙串里，不需要预先生成", async (t) => {
  const { app, userData } = await fixture(t);
  for (const platform of ["darwin", "linux"] as const) assert.equal(prepareEncryptionKey(app, platform), false);
  await assert.rejects(readdir(userData), { code: "ENOENT" });
});
