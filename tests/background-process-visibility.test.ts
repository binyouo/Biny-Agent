/** 验证后台 Shell 任务的描述透传、实时快照推送及 RuntimeHost 按需读写/停止链路。 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig, type AgentConfig } from "../src/config/schema.js";
import { ManagedProcessService } from "../src/runtime/ManagedProcessService.js";
import { createRunCommandTool } from "../src/tools/shell/runCommand.js";
import { InteractiveAgentRuntime, createInteractiveAgentHost } from "../src/runtime/InteractiveAgentRuntime.js";
import { createCommandRuntime } from "../src/runtime/CommandRuntime.js";
import { startRuntimeHost, connectRuntimeHost } from "../src/runtime/RuntimeHost.js";
import { readyHostClient } from "./helpers/readyHostClient.js";
import type { AgentRuntimeUpdate } from "../src/runtime/agentEvents.js";

async function waitUntil(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for background process condition");
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
}

test("ManagedProcessService 透传 description、支持 listSync 并在生命周期变更时通知订阅者", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "biny-bg-proc-svc-"));
  const service = new ManagedProcessService({ workspaceRoot: workspace, persistenceRoot: workspace });
  let notifications = 0;
  let badListenerCalls = 0;
  const unsubBad = service.subscribe(() => {
    badListenerCalls += 1;
    throw new Error("observer boom");
  });
  const unsub = service.subscribe(() => {
    notifications += 1;
  });
  try {
    const tool = createRunCommandTool({ workspaceRoot: workspace, ignore: [] }, undefined, {}, service);
    const execution = tool.resolveExecution({
      command: `${JSON.stringify(process.execPath)} -e "console.log('deploying'); setTimeout(() => {}, 30000)"`,
      description: "部署生产服务",
      background: true
    });
    const result = await execution.execute({
      signal: undefined,
      onUpdate: undefined,
      deniedPaths: undefined
    } as never);
    assert.equal(result.background, true);
    assert.equal(result.process.description, "部署生产服务");
    assert.equal(result.process.state, "running");
    assert.ok(notifications >= 2, "start 与 running 应触发通知");
    assert.ok(badListenerCalls >= 2, "坏订阅者的异常不能阻断其它订阅者");

    const listed = service.listSync();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.description, "部署生产服务");
    assert.equal(listed[0]?.processId, result.process.processId);

    const beforeStop = notifications;
    const stopped = await service.stop(result.process.processId, "Stopped from test");
    assert.equal(stopped.state, "stopped");
    assert.ok(notifications > beforeStop, "停止进程应触发状态通知");
  } finally {
    unsubBad();
    unsub();
    await service.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

function localTestConfig(): AgentConfig {
  return {
    ...structuredClone(defaultConfig),
    defaultModel: "local-test",
    providers: { local: { type: "ollama", baseUrl: "http://127.0.0.1:1/v1", requiresApiKey: false } },
    models: { "local-test": { ...defaultConfig.models["deepseek-v4-flash"]!, provider: "local", model: "local-test" } }
  };
}

test("InteractiveAgentRuntime 自动在快照中发布 backgroundProcesses 并随启动、退出与停止更新", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "biny-bg-proc-rt-"));
  const config = localTestConfig();
  const commands = await createCommandRuntime(workspace, {
    configStore: { load: async () => config, save: async () => undefined }
  });
  const runtime = new InteractiveAgentRuntime(commands);
  const snapshots: AgentRuntimeUpdate["snapshot"][] = [];
  const unsub = runtime.subscribe((update) => snapshots.push(update.snapshot));
  try {
    assert.equal(runtime.getSnapshot().backgroundProcesses, undefined, "无后台进程时不携带空数组");

    const started = await commands.managedProcesses.start({
      command: `${JSON.stringify(process.execPath)} -e "console.log('step 1'); setTimeout(() => { console.log('done'); }, 120)"`,
      displayCommand: "npm run deploy",
      description: "发布站点"
    });

    await waitUntil(() => snapshots.some((snap) =>
      snap.backgroundProcesses?.some((item) => item.processId === started.processId && item.state === "running")
    ));
    const runningSnapshot = runtime.getSnapshot().backgroundProcesses?.find((item) => item.processId === started.processId);
    assert.equal(runningSnapshot?.description, "发布站点");
    assert.equal(runningSnapshot?.command, "npm run deploy");

    await waitUntil(() => runtime.getSnapshot().backgroundProcesses?.some((item) =>
      item.processId === started.processId && item.state === "exited" && item.exitCode === 0
    ) === true);
  } finally {
    unsub();
    await runtime.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

test("RuntimeHost 支持按需查询后台进程输出与停止，且不冷启未驻留会话", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "biny-bg-proc-host-"));
  const configDir = path.join(workspace, "config");
  const config = localTestConfig();
  const local = await createInteractiveAgentHost(workspace, {
    configStore: { load: async () => config, save: async () => undefined }
  });
  const server = await startRuntimeHost(workspace, async () => local, {
    createRuntime: async () => { throw new Error("unexpected session creation"); },
    configDir
  });
  const client = await readyHostClient(await connectRuntimeHost(workspace, {
    clientId: "desktop-test",
    surface: "desktop",
    spawnOptions: { workspaceRoot: workspace, configDir }
  }));
  try {
    const primarySessionId = client.getSnapshot().info.sessionId;
    const unknownList = await client.processList("non-existent-session");
    assert.deepEqual(unknownList, []);
    await assert.rejects(
      client.processOutput("non-existent-session", "00000000-0000-4000-8000-000000000000"),
      /后台进程已结束或不在当前运行时中/u
    );

    const started = await local.commands.managedProcesses.start({
      command: `${JSON.stringify(process.execPath)} -e "console.log('deploy line 1'); setInterval(() => {}, 1000)"`,
      displayCommand: "pnpm deploy",
      description: "部署后端"
    });

    await waitUntil(() => client.getSnapshot(primarySessionId).backgroundProcesses?.some((item) =>
      item.processId === started.processId && item.state === "running"
    ) === true);

    const list = await client.processList(primarySessionId);
    assert.equal(list.length, 1);
    assert.equal(list[0]?.description, "部署后端");

    let inspected = await client.processOutput(primarySessionId, started.processId, { fromEnd: true });
    const deadline = Date.now() + 10_000;
    while (!inspected.output.content.includes("deploy line 1")) {
      assert.ok(Date.now() < deadline, "Timed out waiting for background process log output");
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      inspected = await client.processOutput(primarySessionId, started.processId, { fromEnd: true });
    }
    assert.equal(inspected.process.processId, started.processId);
    assert.match(inspected.output.content, /deploy line 1/u);

    const stopped = await client.stopProcess(primarySessionId, started.processId, "Stopped from Desktop");
    assert.equal(stopped.state, "stopped");
    await waitUntil(() => client.getSnapshot(primarySessionId).backgroundProcesses?.some((item) =>
      item.processId === started.processId && item.state === "stopped"
    ) === true);
  } finally {
    await client.close();
    await server.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
