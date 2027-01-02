import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createRuntimeHostBusinessComposition } from "../src/runtime/host/scheduling.js";
import type { CommandRuntime } from "../src/runtime/CommandRuntime.js";
import type { InteractiveRuntimeHandle } from "../src/runtime/InteractiveAgentRuntime.js";
import { personalCheckInAutomationId } from "../src/runtime/personalCheckIn.js";
import { createHostTestStores } from "./helpers/hostStores.js";

const runtime = {} as InteractiveRuntimeHandle;
const commands = await createHostTestStores() as unknown as CommandRuntime;
const composition = createRuntimeHostBusinessComposition({
  getRuntime: () => runtime,
  services: commands,
  persistenceRoot: "/project",
  resolveSessionRuntime: async () => runtime,
  resolveSessionCommands: async () => commands,
  createFreshRuntime: async () => { throw new Error("Missing automation cannot dispatch"); },
  admitGoal: async (_sessionId, execute) => execute(),
  listResidentSessions: () => []
});
try {
  composition.start();
  composition.recoverGraphs();
  await assert.rejects(composition.runAutomation("automation-1"), /not found|does not exist/u);
  const deadline = Date.now() + 2_000;
  while (composition.hasActiveWork() && Date.now() < deadline) await setImmediate();
  assert.equal(composition.hasActiveWork(), false);
} finally { composition.stop(); }
composition.start();
assert.equal(composition.hasActiveWork(), false);

// 主对话已经搬去别的项目：留下的主动问候停掉自己，不在这里另开一条会话。
{
  const stores = await createHostTestStores();
  const orphan = { ...stores, persistenceRoot: "/project-without-main-conversation" } as unknown as CommandRuntime;
  stores.automationStore.create({ automationId: personalCheckInAutomationId, name: "主动问候", triggerType: "interval",
    schedule: { intervalMs: 3_600_000 }, executionTemplate: { prompt: "看看近况" } });
  let submitted = 0;
  const idle = {
    getSnapshot: () => ({ info: { sessionId: "orphan" }, state: { kind: "idle" } }),
    submitPrompt: () => { submitted += 1; throw new Error("Orphaned check-in must not run"); }
  } as unknown as InteractiveRuntimeHandle;
  const left = createRuntimeHostBusinessComposition({
    getRuntime: () => idle, services: orphan, persistenceRoot: orphan.persistenceRoot, resolveSessionRuntime: async () => idle, resolveSessionCommands: async () => orphan,
    createFreshRuntime: async () => idle, admitGoal: async (_sessionId, execute) => execute(), listResidentSessions: () => []
  });
  try {
    await left.runAutomation(personalCheckInAutomationId);
    assert.equal(submitted, 0);
    assert.equal(stores.automationStore.get(personalCheckInAutomationId)?.status, "paused");
  } finally { left.stop(); }
}
console.log("runtime-host composition tests passed");
