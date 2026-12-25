import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as assets from "../src/browser/extensionAssets.js";

test("Chrome 安装入口只启动扩展管理页，参数没有凭据或自动加载标志", async () => {
  const calls: unknown[] = [];
  await assets.openChromeExtensionManager(async (...args) => { calls.push(args); }, "darwin");
  assert.deepEqual(calls, [["/usr/bin/open", ["-a", "Google Chrome", "chrome://extensions/"], { timeout: 5000 }]]);
});

test("Chrome 未安装与平台不支持时给出可操作错误，启动失败不重试", async () => {
  let calls = 0;
  const fail = async () => { calls++; throw new Error("process details"); };
  await assert.rejects(assets.openChromeExtensionManager(fail, "darwin"), /无法打开 Chrome.*chrome:\/\/extensions/);
  assert.equal(calls, 1);
  await assert.rejects(assets.openChromeExtensionManager(fail, "darwin"), { code: "unavailable" });
  assert.equal(calls, 2);
  await assert.rejects(assets.openChromeExtensionManager(fail, "linux"), /macOS.*chrome:\/\/extensions/);
  assert.equal(calls, 2);
});

test("装过扩展时启动后换成随包的文件，版本随内容变化，没装过时不创建目录", async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-extension-"));
  context.after(async () => { await rm(root, { recursive: true, force: true }); });
  const target = path.join(root, "browser-extension");
  assert.equal(await assets.refreshBrowserExtension(target), undefined);
  assert.deepEqual(await readdir(root), []);

  await assets.prepareBrowserExtension(target);
  const current = await assets.refreshBrowserExtension(target);
  assert.match(current!, /^\d+\.\d+\.\d+ \([0-9a-f]{8}\)$/u);
  const manifest = JSON.parse(await readFile(path.join(target, "manifest.json"), "utf8")) as { version_name: string; background: unknown };
  assert.equal(manifest.version_name, current);
  assert.deepEqual(manifest.background, { service_worker: "background.js", type: "module" }, "其余字段照原样保留");

  // 旧版本留下的文件，版本里没有内容摘要。
  await writeFile(path.join(target, "background.js"), "old");
  await writeFile(path.join(target, "manifest.json"), JSON.stringify({ ...manifest, version_name: undefined }));
  assert.equal(await assets.refreshBrowserExtension(target), current);
  assert.equal(await readFile(path.join(target, "background.js"), "utf8"), await readFile(new URL("../src/browser-extension/background.js", import.meta.url), "utf8"));
});

test("安装时换掉旧版文件，凭据只在装过扩展后写入，断开后删除", async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-extension-"));
  context.after(async () => { await rm(root, { recursive: true, force: true }); });
  const target = path.join(root, "browser-extension");
  const credentials = { port: 4321, token: "a".repeat(64) };
  await assets.writeExtensionCredentials(credentials, target);
  assert.deepEqual(await readdir(root), [], "没有装过扩展时不留下凭据");

  await mkdir(target);
  for (const file of ["commands.js", "options.html", "page.js"]) await writeFile(path.join(target, file), "old");
  await assets.prepareBrowserExtension(target);
  const files = await readdir(target);
  assert.ok(files.includes("agent.js") && files.includes("popup.html"));
  assert.ok(!files.some((file) => ["commands.js", "options.html", "page.js", "page.d.ts"].includes(file)));

  await assets.writeExtensionCredentials(credentials, target);
  assert.deepEqual(JSON.parse(await readFile(path.join(target, "config.json"), "utf8")), credentials);
  assert.equal((await stat(path.join(target, "config.json"))).mode & 0o777, 0o600);
  await assets.prepareBrowserExtension(target);
  assert.deepEqual(JSON.parse(await readFile(path.join(target, "config.json"), "utf8")), credentials, "更新扩展不丢凭据");
  await assets.writeExtensionCredentials(undefined, target);
  assert.ok(!(await readdir(target)).includes("config.json"));
});
