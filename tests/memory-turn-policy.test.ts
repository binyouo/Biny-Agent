import { removeTestRoot as rm } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgentSession } from "../src/agent/AgentSession.js";
import type { AgentModel } from "../src/agent/core/types.js";
import { defaultConfig } from "../src/config/schema.js";
import { BINY_AGENT_DIR_ENV } from "../src/config/paths.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

const root = await mkdtemp(path.join(os.tmpdir(), "biny-memory-turn-policy-"));
const previousGlobalRoot = process.env[BINY_AGENT_DIR_ENV];
process.env[BINY_AGENT_DIR_ENV] = path.join(root, "global");
let agent: AgentSession | undefined;
let releaseExtraction: (() => void) | undefined;
try {
  const workspaceRoot = path.join(root, "workspace");
  await mkdir(workspaceRoot);
  await ensureAgentDirs(workspaceRoot);
  const config = structuredClone(defaultConfig);
  config.context.memory.enabled = true;
  config.context.memory.generateMemories = true;
  const model: AgentModel = testModel({
    provider: "memory-turn-policy-test",
    modelId: "memory-turn-policy-test",
    async stream() {
      return (async function* () {
        yield { type: "start" as const };
        yield { type: "text-delta" as const, text: "ok" };
        yield { type: "finish" as const, reason: "stop" as const };
      })();
    }
  });
  agent = new AgentSession({
    workspaceRoot, config, model, recorder: new SessionRecorder(workspaceRoot, "policy-snapshot"),
    toolRegistry: new ToolRegistry(),
    permissionManager: new PermissionManager({ ...config.permission, source: "test" })
  });
  await agent.initialize();
  assert.equal((await agent.getPersonalizationState()).resolved.contributeMemories, true);
  let enteredExtraction!: () => void;
  const extractionEntered = new Promise<void>((resolve) => { enteredExtraction = resolve; });
  const extractionGate = new Promise<void>((resolve) => { releaseExtraction = resolve; });
  const observedTurns: string[] = [];
  agent.getLocalMemory().summarizeAndStoreMemories = async (_messages, options) => {
    observedTurns.push(options.turnId);
    enteredExtraction();
    await extractionGate;
    return { created: [], deleted: [] };
  };

  const first = await agent.runTask("Remember the first completed turn and its original policy.");
  assert.equal(first.status, "completed", JSON.stringify(first));
  let deadline!: ReturnType<typeof setTimeout>;
  try {
    await Promise.race([
      extractionEntered,
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error("memory task did not reach extraction")), 10_000);
      })
    ]);
  } finally {
    clearTimeout(deadline);
  }
  config.context.memory.generateMemories = false;
  await agent.runTask("A later turn changes the active policy.");
  releaseExtraction();
  await agent.close();
  agent = undefined;
  assert.equal(observedTurns.length, 1, "only the completed turn that enabled contribution is extracted");
} finally {
  releaseExtraction?.();
  await agent?.close();
  if (previousGlobalRoot === undefined) delete process.env[BINY_AGENT_DIR_ENV];
  else process.env[BINY_AGENT_DIR_ENV] = previousGlobalRoot;
  await rm(root, { recursive: true, force: true });
}
