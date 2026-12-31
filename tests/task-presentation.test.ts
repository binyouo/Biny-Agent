import assert from "node:assert/strict";
import { test } from "node:test";
import { activityToolRow } from "../src/presentation/chatModel.js";
import { type TimelineTool } from "../src/presentation/sessionTimeline.js";
import { createSubagentTool } from "../src/extensions/subagent.js";
import { SubagentTaskManager } from "../src/runtime/SubagentTaskManager.js";
import { defaultConfig } from "../src/config/schema.js";
import { ToolRegistry } from "../src/tools/registry.js";
import type { ToolUpdate } from "../src/tools/types.js";

const task: TimelineTool = { id: "child", tool: "Task", args: { task: "检查缓存的失效边界", agent: "reviewer" }, status: "running", updates: [] };
test("委派执行从工具进度发出排队、执行和终态，结果保持原始返回值", async () => {
  const manager = new SubagentTaskManager({ maxConcurrentSubagents: 1, timeoutMs: 1000, execute: async () => "检查完成" });
  const updates: ToolUpdate[] = [];
  try {
    const tool = createSubagentTool({ workspaceRoot: "/tmp", config: defaultConfig, toolRegistry: new ToolRegistry(),
      getModelSettings() { throw new Error("Model must stay behind the injected worker boundary"); },
      async runTask(input, context) {
        const unsubscribe = manager.subscribe((snapshot) => context.onUpdate?.({ kind: "status", customKind: "subagent", customData: { status: snapshot.status } }));
        try { return await manager.run(input.task); } finally { unsubscribe(); }
      }
    });
    const execution = await tool.resolveExecution(tool.schema.parse({ task: "检查缓存" }));
    assert.ok("execute" in execution);
    assert.equal(await execution.execute({ toolCallId: "parent", operationId: "operation", onUpdate: (update) => updates.push(update) }), "检查完成");
    assert.deepEqual(updates.filter((update) => update.customKind === "subagent").map((update) => (update.customData as { status: string }).status), ["queued", "running", "completed"]);
  } finally { await manager.close(); }
});
test("子代理摘要读取实际 task 参数", () => {
  assert.equal(activityToolRow(task).object, "检查缓存的失效边界");
});
