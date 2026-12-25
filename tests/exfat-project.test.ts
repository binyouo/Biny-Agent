import assert from "node:assert/strict";
import filesystem, { promises as fs, type BigIntStats } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { atomicWriteUtf8File, deleteBoundRegularFile, moveBoundRegularFile, snapshotRegularFile } from "../src/tools/file/safeFileIo.js";
import { withLocalFileWriteLock } from "../src/utils/localFileLock.js";

const unsupported = (): never => { throw Object.assign(new Error("operation not supported"), { code: "ENOTSUP" }); };

async function project(t: TestContext): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "biny-exfat-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("磁盘不支持硬链接时照常新建、修改和移动文件", async (t) => {
  const root = await project(t), file = path.join(root, "a.txt"), moved = path.join(root, "b.txt");
  t.mock.method(fs, "link", async () => unsupported());
  await atomicWriteUtf8File(file, "one", null);
  assert.equal(await fs.readFile(file, "utf8"), "one");

  const before = await snapshotRegularFile(file);
  await atomicWriteUtf8File(file, "two!", before);
  assert.equal(await fs.readFile(file, "utf8"), "two!");
  await assert.rejects(atomicWriteUtf8File(file, "three", before), /changed before/u, "已经变化的文件不覆盖");

  await moveBoundRegularFile(file, moved, await snapshotRegularFile(file));
  assert.equal(await fs.readFile(moved, "utf8"), "two!");
  assert.deepEqual(await fs.readdir(root), ["b.txt"], "不留下临时文件和占位文件");
});

test("磁盘不支持硬链接时，不覆盖别的程序刚刚新建的文件", async (t) => {
  const root = await project(t), source = path.join(root, "source.txt"), target = path.join(root, "target.txt");
  await fs.writeFile(source, "source");
  const link = t.mock.method(fs, "link", async () => { await fs.writeFile(target, "external"); unsupported(); });
  await assert.rejects(atomicWriteUtf8File(target, "mine", null), /appeared before/u);
  assert.equal(await fs.readFile(target, "utf8"), "external");
  await fs.unlink(target);
  await assert.rejects(moveBoundRegularFile(source, target, await snapshotRegularFile(source)), /appeared before/u);
  assert.equal(await fs.readFile(target, "utf8"), "external");
  assert.equal(await fs.readFile(source, "utf8"), "source");
  await fs.unlink(target);

  link.mock.mockImplementation(async () => unsupported());
  const rename = t.mock.method(fs, "rename", async () => { throw Object.assign(new Error("disk removed"), { code: "EIO" }); });
  await assert.rejects(atomicWriteUtf8File(target, "mine", null), /disk removed/u);
  rename.mock.restore();
  assert.deepEqual(await fs.readdir(root), ["source.txt"], "没写成时不留下空文件");
});

test("Windows 的 exFAT 上文件改名后编号改变时，仍能移动和删除", async (t) => {
  const root = await project(t), file = path.join(root, "a.txt"), moved = path.join(root, "b.txt");
  await fs.writeFile(file, "one");
  const { rename, lstat, open } = fs;
  let renames = 0n;
  const renumber = (stat: BigIntStats): BigIntStats => Object.assign(stat, { ino: stat.ino + (stat.isFile() ? renames : 0n) });
  t.mock.method(fs, "link", async () => unsupported());
  t.mock.method(fs, "rename", async (...args: Parameters<typeof rename>) => { await rename(...args); renames += 1n; });
  t.mock.method(fs, "lstat", async (target: string) => renumber(await lstat(target, { bigint: true })));
  t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    const handle = await open(...args), stat = handle.stat.bind(handle);
    return Object.assign(handle, { stat: async () => renumber(await stat({ bigint: true })) });
  });

  await moveBoundRegularFile(file, moved, await snapshotRegularFile(file));
  assert.deepEqual(await fs.readdir(root), ["b.txt"]);
  await deleteBoundRegularFile(moved, await snapshotRegularFile(moved));
  assert.equal(renames, 2n);
  assert.deepEqual(await fs.readdir(root), []);
});

test("macOS 的 exFAT 上 SQLite 先写入一个字节、文件编号随之改变时，仍能加锁", { skip: process.platform === "win32" && "Windows 没有这里要核对的文件权限" }, async (t) => {
  const root = await project(t), authority = path.join(root, "state.lock.authority.sqlite");
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const lstat = filesystem.lstatSync;
  t.after(() => {
    Object.defineProperty(process, "platform", platform);
    filesystem.lstatSync = lstat;
    syncBuiltinESMExports();
  });
  // 第一次查看时文件是空的；再次查看时 SQLite 已经打开过它。
  let checked = false;
  filesystem.lstatSync = ((...args: Parameters<typeof lstat>) => {
    if (args[0] !== authority) return lstat(...args);
    if (checked && lstat(authority).size === 0) filesystem.writeFileSync(authority, "S");
    checked = true;
    const stat = lstat(...args);
    if (stat?.size === 0) stat.ino = 2 ** 64;
    return stat;
  }) as typeof lstat;
  Object.defineProperty(process, "platform", { value: "darwin" });
  syncBuiltinESMExports();

  let inside = 0;
  const run = async (): Promise<void> => await withLocalFileWriteLock(root, "state.lock", async () => {
    assert.equal(++inside, 1);
    await fs.writeFile(path.join(root, "result"), "saved");
    inside -= 1;
  });
  await run();
  assert.equal((await fs.stat(authority)).size, 1);
  await Promise.all([run(), run(), run()]);

  await fs.writeFile(authority, "other data");
  await assert.rejects(run(), /must be an empty/u);
});
