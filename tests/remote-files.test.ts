import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { listRemoteDirectory, readRemoteFile, remoteFileMaxBytes } from "../src/remote/files.js";

async function project(t: TestContext): Promise<{ root: string; outside: string }> {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "biny-remote-files-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, "project");
  const outside = path.join(base, "outside");
  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, "node_modules"));
  await mkdir(outside);
  await writeFile(path.join(outside, "private.txt"), "outside the project");
  return { root, outside };
}

test("the phone lists folders first and never sees credentials, dependencies or links that leave the project", async t => {
  const { root, outside } = await project(t);
  await writeFile(path.join(root, "a.txt"), "a");
  await writeFile(path.join(root, ".env"), "KEY=1");
  await writeFile(path.join(root, "src", "b.ts"), "b");
  await symlink(path.join(root, "src"), path.join(root, "linked"));
  await symlink(outside, path.join(root, "escape"));
  await symlink(path.join(root, "gone"), path.join(root, "dangling"));
  assert.deepEqual(await listRemoteDirectory(root, "."), { path: ".", truncated: false, entries: [
    { name: "linked", path: "linked", directory: true }, { name: "src", path: "src", directory: true }, { name: "a.txt", path: "a.txt", directory: false }] });
  assert.deepEqual((await listRemoteDirectory(root, "src")).entries, [{ name: "b.ts", path: "src/b.ts", directory: false }]);
  for (const requested of ["..", "/", outside, "escape"]) await assert.rejects(listRemoteDirectory(root, requested), /不在项目目录/u, requested);
  await assert.rejects(listRemoteDirectory(root, "node_modules"), /受保护/u);
  await assert.rejects(listRemoteDirectory(root, "gone"), /已经不在/u);
});

test("file reads stay inside the project and refuse credentials", async t => {
  const { root, outside } = await project(t);
  await writeFile(path.join(root, ".env"), "KEY=1");
  await symlink(path.join(outside, "private.txt"), path.join(root, "link.txt"));
  await symlink(path.join(root, ".env"), path.join(root, "settings.txt"));
  for (const requested of ["../outside/private.txt", path.join(outside, "private.txt"), "link.txt"]) await assert.rejects(readRemoteFile(root, requested), /不在项目目录/u, requested);
  for (const requested of [".env", "settings.txt"]) await assert.rejects(readRemoteFile(root, requested), /受保护/u, requested);
  await assert.rejects(readRemoteFile(root, "gone.txt"), /已经不在/u);
  await assert.rejects(readRemoteFile(root, "src"), /不是一个可以查看的文件/u);
});

test("text is redacted, while binary and oversized files only report their size", async t => {
  const { root } = await project(t);
  await writeFile(path.join(root, "notes.md"), "说明\ntoken sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n");
  const text = await readRemoteFile(root, "notes.md");
  assert.equal(text.path, "notes.md");
  assert.match(text.content!, /^说明\n/u);
  assert.ok(!text.content!.includes("abcdefghijklmnopqrstuvwxyz0123456789"));
  await writeFile(path.join(root, "nul.bin"), Buffer.from([65, 0, 66]));
  await writeFile(path.join(root, "latin.txt"), Buffer.from([0xe9, 0x41]));
  assert.deepEqual(await readRemoteFile(root, "nul.bin"), { path: "nul.bin", size: 3, reason: "binary" });
  assert.deepEqual(await readRemoteFile(root, "latin.txt"), { path: "latin.txt", size: 2, reason: "binary" });
  await writeFile(path.join(root, "limit.log"), "x".repeat(remoteFileMaxBytes));
  await writeFile(path.join(root, "huge.log"), "x".repeat(remoteFileMaxBytes + 1));
  assert.equal((await readRemoteFile(root, "limit.log")).content?.length, remoteFileMaxBytes);
  assert.deepEqual(await readRemoteFile(root, "huge.log"), { path: "huge.log", size: remoteFileMaxBytes + 1, reason: "large" });
  await writeFile(path.join(root, "empty.txt"), "");
  assert.deepEqual(await readRemoteFile(root, "empty.txt"), { path: "empty.txt", size: 0, content: "" });
});

test("optional directory details include file sizes and hide dotfiles without exposing protected files", async t => {
  const { root } = await project(t);
  await writeFile(path.join(root, "a.txt"), "中文");
  await writeFile(path.join(root, ".env"), "KEY=secret");
  await writeFile(path.join(root, ".editorconfig"), "root=true");
  const visible = await listRemoteDirectory(root, ".", false);
  assert.deepEqual(visible.entries.map(entry => [entry.name, entry.size]), [["src", undefined], ["a.txt", 6]]);
  const all = await listRemoteDirectory(root, ".", true);
  assert.ok(all.entries.some(entry => entry.name === ".editorconfig"));
  assert.ok(!all.entries.some(entry => entry.name === ".env"));
});
