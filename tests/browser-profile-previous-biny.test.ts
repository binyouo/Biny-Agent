import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { listBrowserProfiles } from "../src/desktop/electron/main/browserProfileCookies.js";

test("旧版 Biny 的浏览器登录可以作为导入来源", async (t) => {
  const base = await mkdtemp(path.join(os.tmpdir(), "biny-previous-login-"));
  t.after(async () => { await rm(base, { recursive: true, force: true }); });
  assert.deepEqual(await listBrowserProfiles(base), []);
  const partition = path.join(base, "Biny", "Partitions", "biny-browser");
  await mkdir(partition, { recursive: true });
  assert.deepEqual(await listBrowserProfiles(base), [], "没有 Cookie 数据库时不列出");
  await writeFile(path.join(partition, "Cookies"), "");
  const [profile] = await listBrowserProfiles(base);
  assert.equal(profile?.profilePath, partition);
  assert.equal(profile.keychainService, "Biny Safe Storage");
});
