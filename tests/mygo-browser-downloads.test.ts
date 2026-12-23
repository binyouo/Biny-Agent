import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { BrowserDownload } from "../src/desktop/bridge/browserDownloads.js";

const downloads = mkdtempSync(path.join(os.tmpdir(), "biny-downloads-"));
after(() => { rmSync(downloads, { recursive: true, force: true }); });

class Item extends EventEmitter {
  saved: string | undefined;
  constructor(private readonly name: string) { super(); }
  getFilename(): string { return this.name; }
  setSavePath(file: string): void { this.saved = file; }
}
const app = Object.assign(new EventEmitter(), { getPath: () => downloads });
const defaultSession = new EventEmitter();
Object.assign(globalThis, { __downloadsElectron: { app, session: { defaultSession } } });
const hooks = registerHooks({ load(url, context, next) {
  return /\/electron\/index\.js$/u.test(url)
    ? { format: "module", shortCircuit: true, source: "export const { app, session } = globalThis.__downloadsElectron;" }
    : next(url, context);
} });
const { saveBrowserDownloads } = await import("../src/desktop/bridge/browserDownloads.js");
hooks.deregister();

let decision: "ask" | "save" | "deny" = "save";
const reported: BrowserDownload[] = [];
saveBrowserDownloads(() => decision, (download) => { reported.push(download); });
const browsing = new EventEmitter();
app.emit("session-created", browsing);
app.emit("session-created", defaultSession);
function start(name: string): { item: Item; prevented: boolean } {
  const item = new Item(name);
  let prevented = false;
  browsing.emit("will-download", { preventDefault: () => { prevented = true; } }, item, {});
  return { item, prevented };
}

test("panel tabs save straight into Downloads and never overwrite a file", () => {
  assert.equal(defaultSession.listenerCount("will-download"), 0, "应用自己的页面不受影响");
  writeFileSync(path.join(downloads, "report.pdf"), "existing");
  const first = start("report.pdf").item, second = start("report.pdf").item;
  assert.deepEqual([first.saved, second.saved], [path.join(downloads, "report (2).pdf"), path.join(downloads, "report (3).pdf")], "还没落盘的下载也占着名字");
  first.emit("done", {}, "completed");
  second.emit("done", {}, "interrupted");
  assert.deepEqual(reported.map(({ state, path: file }) => `${state} ${path.basename(file)}`), [
    "started report (2).pdf", "started report (3).pdf", "completed report (2).pdf", "failed report (3).pdf"
  ]);
  assert.equal(start("../../outside.sh").item.saved, path.join(downloads, "outside.sh"));
});

test("windows keep the system save panel, unattended pages cannot write files", () => {
  reported.length = 0;
  decision = "ask";
  assert.deepEqual({ ...start("a.zip"), item: undefined }, { item: undefined, prevented: false });
  decision = "deny";
  const refused = start("a.zip");
  assert.equal(refused.prevented, true);
  assert.equal(refused.item.saved, undefined);
  assert.deepEqual(reported, []);
});
