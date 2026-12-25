/** 新会话的第一条消息被后台接受后才写进磁盘，这之间也能打开会话。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createFileConfigStore } from "../src/config/store.js";
import { DesktopProjectService } from "../src/desktop/electron/main/DesktopProjectService.js";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";
import { DesktopUserDataStore } from "../src/desktop/electron/main/DesktopUserDataStore.js";
import type { InteractiveRuntimeSnapshot } from "../src/runtime/agentEvents.js";
import { createSessionId } from "../src/session/recorder.js";
import { createSessionFile } from "../src/session/store.js";

test("第一条消息落盘前打开会话，得到空的历史和正在运行的状态", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-session-starting-"));
  try {
    const workspace = path.join(root, "workspace");
    await mkdir(workspace);
    const state = new DesktopStateStore(path.join(root, "state.json"));
    await state.load();
    const projects = new DesktopProjectService(state, new DesktopUserDataStore(path.join(root, "data")), createFileConfigStore({ workspaceRoot: workspace }));
    const project = await projects.createProject(workspace);
    const sessionId = createSessionId();
    const startedAt = "2026-12-25T04:12:12.000Z";
    const snapshot: InteractiveRuntimeSnapshot = {
      revision: 1, permissionMode: "ask",
      state: { kind: "runs", activeRun: { sessionId, runId: "run", messageId: "message", input: "你好", status: "running", startedAt } },
      info: { sessionId, workspaceRoot: workspace, sessionFile: path.join(workspace, `${sessionId}.jsonl`),
        provider: "mock", modelLabel: "Mock", reasoningLabel: "Off", modelAlias: "mock", thinking: "off" }
    };
    const opened = async (): Promise<void> => {
      const document = await projects.openSession(project, sessionId, [snapshot], new Map(), true);
      assert.deepEqual(document.events, []);
      assert.equal(document.session.status, "running");
      assert.equal(document.session.createdAt, startedAt);
    };
    await opened();
    // 文件已经建好，但还没写进第一条消息。
    await createSessionFile(await projects.dataRoot(project), sessionId, Buffer.alloc(0));
    await opened();

    const idle: InteractiveRuntimeSnapshot = { ...snapshot, state: { kind: "idle" } };
    await assert.rejects(projects.openSession(project, sessionId, [idle], new Map(), true), /Session not found/u);
    await assert.rejects(projects.openSession(project, createSessionId(), [snapshot], new Map(), true), /Session not found/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
