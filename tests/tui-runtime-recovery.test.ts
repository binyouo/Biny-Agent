import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TUI, type Terminal } from "@earendil-works/pi-tui";
import { saveConfig } from "../src/config/loader.js";
import { defaultConfig } from "../src/config/schema.js";
import { globalAgentDir, globalConfigDir } from "../src/config/paths.js";
import { createFileConfigStore } from "../src/config/store.js";
import { createInteractiveAgentHost } from "../src/runtime/InteractiveAgentRuntime.js";
import { startRuntimeHost } from "../src/runtime/RuntimeHost.js";
import { runtimeHostPaths } from "../src/runtime/host/lifecycle.js";
import { runtimeHostProtocolVersion } from "../src/runtime/host/protocol.js";
import { BinyTui } from "../src/tui/app.js";
import { readSessionEvents } from "../src/session/events.js";

function createFakeTerminal(): Terminal {
  return {
    start: () => undefined,
    stop: () => undefined,
    drainInput: async () => undefined,
    write: () => undefined,
    columns: 80,
    rows: 24,
    kittyProtocolActive: false,
    moveBy: () => undefined,
    hideCursor: () => undefined,
    showCursor: () => undefined,
    clearLine: () => undefined,
    clearFromCursor: () => undefined,
    clearScreen: () => undefined,
    setTitle: () => undefined,
    setProgress: () => undefined
  };
}

function notifications(app: BinyTui): string[] {
  return app.tuiState.transcript.committed
    .filter((item): item is Extract<typeof item, { kind: "notification" }> => item.kind === "notification")
    .map((item) => item.content);
}

const root = await mkdtemp(path.join(os.tmpdir(), "biny-tui-recovery-"));
const workspaceRoot = await realpath(root);
let host: Awaited<ReturnType<typeof startRuntimeHost>> | undefined;
let app: BinyTui | undefined;
try {
  const paths = runtimeHostPaths(workspaceRoot);
  await mkdir(path.dirname(paths.endpoint), { recursive: true });
  await writeFile(paths.lockPath, `${String(process.pid)}\n`, { encoding: "utf8", mode: 0o600 });
  await writeFile(paths.registrationPath, `${JSON.stringify({
    protocolVersion: runtimeHostProtocolVersion,
    endpoint: paths.endpoint,
    registrationPath: paths.registrationPath,
    lockPath: paths.lockPath,
    rootHash: paths.rootHash,
    persistenceRoot: workspaceRoot,
    configRoot: globalConfigDir(),
    agentRoot: globalAgentDir(),
    hostEpoch: randomUUID(),
    token: "test-token",
    pid: process.pid,
    createdAt: new Date().toISOString()
  })}\n`, { encoding: "utf8", mode: 0o600 });

  app = new BinyTui(new TUI(createFakeTerminal()), workspaceRoot);
  const submit = (text: string): Promise<void> => app!["submit"](text);

  const failedSend = submit("第一次发送");
  app["editor"].setText("下一条草稿");
  await failedSend;
  assert.equal(app["editor"].getText(), "第一次发送\n下一条草稿", "启动失败时保留原消息和新草稿");
  const firstRound = notifications(app);
  assert.ok(firstRound.some((content) => content.includes("尚未就绪")), "应提示 runtime 未就绪");
  assert.ok(
    firstRound.some((content) => /endpoint is unavailable|already running/u.test(content)),
    `通知应包含真实原因，实际：${JSON.stringify(firstRound)}`
  );

  await unlink(paths.registrationPath);
  await unlink(paths.lockPath);
  await saveConfig(workspaceRoot, {
    ...structuredClone(defaultConfig),
    defaultModel: "local-test",
    providers: { local: { type: "ollama", baseUrl: "http://127.0.0.1:1/v1", requiresApiKey: false } },
    models: { "local-test": { ...defaultConfig.models["deepseek-v4-flash"]!, provider: "local", model: "local-test" } },
    heartbeat: { ...defaultConfig.heartbeat, enabled: false }
  }, { globalDir: globalConfigDir() });
  const configStore = createFileConfigStore(workspaceRoot, { globalDir: globalConfigDir() });
  let rejectDraft = true;
  host = await startRuntimeHost(workspaceRoot, (resourceRegistry) => createInteractiveAgentHost(workspaceRoot, {
    persistenceRoot: workspaceRoot,
    configStore,
    resourceRegistry,
    resourceBoot: "background"
  }), {
    workspaceRoot,
    createRuntime: async (sessionId, options) => {
      if (options?.fresh && rejectDraft) {
        rejectDraft = false;
        throw new Error("New session initialization failed.");
      }
      return await createInteractiveAgentHost(workspaceRoot, {
        persistenceRoot: workspaceRoot, configStore, sessionId,
        resourceRegistry: options?.resourceRegistry, resourceBoot: "background"
      });
    },
    configDir: globalConfigDir(),
    resumeInterrupted: false
  });

  await submit("初始化失败时不应误发");
  assert.ok(notifications(app).some(content => content.includes("尚未就绪") && content.includes("New session initialization failed")));
  assert.equal(app.tuiState.sessionId, "");
  const primaryEvents = await readSessionEvents(host.getCurrentRuntime().getSnapshot().info.sessionFile);
  assert.equal(primaryEvents.some(event => event.type === "user_message"), false, "failed initialization must not submit to the existing primary session");

  const stuckCount = notifications(app).filter((content) => content.includes("尚未就绪")).length;
  void submit("第二次发送");
  const deadline = Date.now() + 10_000;
  while (app.tuiState.sessionId === "" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.notEqual(app.tuiState.sessionId, "", "重试后 runtime 应就绪并派发 session.started");
  const stillStuck = notifications(app).filter((content) => content.includes("尚未就绪")).length;
  assert.equal(stillStuck, stuckCount, "恢复后不应再出现「尚未就绪」通知");
} finally {
  await app?.exit();
  await host?.close();
  await rm(workspaceRoot, { recursive: true, force: true });
}
console.log("tui runtime recovery tests passed");
