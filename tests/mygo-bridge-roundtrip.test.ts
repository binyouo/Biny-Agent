import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";

test("共享桌面档案通过实际写入后保持每个字节", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "mygo-profile-"));
  t.after(async () => rm(home, { recursive: true, force: true }));
  const file = path.join(home, "desktop-state.json");
  const bytes = await readFile(new URL("./fixtures/mygo-ui/desktop-state.json", import.meta.url));
  await writeFile(file, bytes);
  const before = await stat(file);
  const state = new DesktopStateStore(file);
  await state.load();
  await state.setFilePanelWidth(state.filePanelWidth());
  assert.notEqual((await stat(file)).ino, before.ino, "必须经历原子替换，跳过保存不能算通过");
  assert.deepEqual(await readFile(file), bytes);
});
