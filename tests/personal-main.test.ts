/** 个人助手主对话指针：全局一条，可以指向任意项目里的会话；只认出主对话所在项目和「个人」工作区。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { isPersonalWorkspace, personalStateDir, readPersonalMain, readPersonalMainPointer, writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { agentDir, sessionFilePath } from "../src/session/store.js";

async function temporaryRoot(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-main-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  return root;
}

async function createSession(root: string, sessionId: string): Promise<void> {
  const file = sessionFilePath(root, sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "");
}

test("only the project holding the main conversation sees it, and only while the conversation exists", async t => {
  await rm(personalStateDir(), { recursive: true, force: true });
  const home = await temporaryRoot(t);
  const project = await temporaryRoot(t);
  assert.equal(await readPersonalMainPointer(home), undefined, "no pointer before the personal assistant is used");
  assert.equal(await isPersonalWorkspace(home), false);

  await writePersonalMainPointer(home, "20261204-main", home);
  assert.equal(await readPersonalMainPointer(home), undefined, "a pointer to a deleted conversation is ignored");
  assert.equal(await isPersonalWorkspace(home), true, "the personal folder keeps its rules while the conversation is being recreated");
  await createSession(home, "20261204-main");
  assert.equal(await readPersonalMainPointer(home), "20261204-main");
  assert.equal(await readPersonalMainPointer(project), undefined);

  await createSession(project, "project-chat");
  await writePersonalMainPointer(project, "project-chat", home);
  assert.deepEqual(await readPersonalMain(), { version: 1, persistenceRoot: path.resolve(project), sessionId: "project-chat", homeRoot: path.resolve(home) });
  assert.equal(await readPersonalMainPointer(project), "project-chat");
  assert.equal(await readPersonalMainPointer(home), undefined, "the old project stops posting into the conversation");
  assert.equal(await isPersonalWorkspace(home), true);
  assert.equal(await isPersonalWorkspace(project), true);
  assert.equal(await isPersonalWorkspace(await temporaryRoot(t)), false);

  await assert.rejects(writePersonalMainPointer(home, "../escape"), /Invalid/u);
  await writeFile(path.join(personalStateDir(), "main.json"), JSON.stringify({ version: 1, persistenceRoot: "relative", sessionId: "project-chat" }));
  assert.equal(await readPersonalMainPointer(project), undefined, "a tampered pointer is not followed");
});

test("the pointer from the previous version keeps working until Desktop writes the shared one, which removes it", async t => {
  await rm(personalStateDir(), { recursive: true, force: true });
  const home = await temporaryRoot(t);
  await createSession(home, "legacy-main");
  await mkdir(agentDir(home), { recursive: true });
  await writeFile(path.join(agentDir(home), "personal-main"), "legacy-main\n");
  assert.equal(await readPersonalMainPointer(home), "legacy-main");
  assert.equal(await isPersonalWorkspace(home), true);
  await writeFile(path.join(agentDir(home), "personal-main"), "../escape\n");
  assert.equal(await readPersonalMainPointer(home), undefined, "a tampered legacy pointer is not followed");

  await writePersonalMainPointer(home, "legacy-main", home);
  assert.equal(await readPersonalMainPointer(home), "legacy-main");
  await assert.rejects(import("node:fs/promises").then(fs => fs.stat(path.join(agentDir(home), "personal-main"))), /ENOENT/u);
});
