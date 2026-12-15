import { removeTestRoot as rm } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ContextMemory } from "../src/agent/context/ContextMemory.js";
import { WorkspaceContext } from "../src/agent/context/WorkspaceContext.js";
import type { AgentMessage, AgentModel, ModelStreamEvent } from "../src/agent/core/types.js";
import { parseSessionEvents } from "../src/session/events.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";

const prompts: string[] = [];
const summary = [
  "## Goal", "- Help with the lease. <!-- evidence:m0 -->",
  "## Constraints & Preferences", "- (none recorded)",
  "## Progress", "### Done", "- (none verified)",
  "### In Progress", "- (none recorded)", "### Blocked", "- (unknown)",
  "## Key Decisions", "- (none recorded)", "## Errors & Fixes", "- (none recorded)",
  "## All User Messages", "- (none recorded)", "## Next Steps", "- (none recorded)",
  "## Open Promises", "- Remind the user on Friday to answer the landlord. <!-- evidence:m1 -->",
  "## Waiting On", "- The landlord's reply about the renewal, since Dec 7. <!-- evidence:m0 -->",
  "## Critical Context", "- (none recorded)"
].join("\n");

const model: AgentModel = testModel({
  provider: "checkpoint-promises-test", modelId: "checkpoint-promises-test",
  stream: async (request) => {
    prompts.push(JSON.stringify(request));
    return (async function* (): AsyncGenerator<ModelStreamEvent> {
      yield { type: "text-delta", text: summary };
      yield { type: "finish", reason: "stop" };
    })();
  }
});

test("compaction keeps open promises and what the conversation waits on", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-checkpoint-promises-"));
  try {
    const memory = new ContextMemory(() => model, new WorkspaceContext(root, [], 32_768, path.join(root, "missing-global.md")), undefined, 8_000, 32_768, undefined, undefined, { keepRecentTokens: 1 });
    const messages: AgentMessage[] = [
      { role: "user", content: "房东还没回续租的邮件" },
      { role: "assistant", content: [{ type: "text", text: "周五我提醒你回房东。" }] },
      { role: "user", content: "好" }
    ];
    memory.replaceHistory(messages);
    const compacted = await memory.compact();
    assert.equal(compacted.compacted, true);
    assert.match(prompts.join("\n"), /## Open Promises/u, "the compaction prompt asks for open promises");
    assert.match(prompts.join("\n"), /## Waiting On/u);
    assert.deepEqual(compacted.checkpoint?.state.promises, ["Remind the user on Friday to answer the landlord."]);
    assert.deepEqual(compacted.checkpoint?.state.waitingOn, ["The landlord's reply about the renewal, since Dec 7."]);
    const claims = compacted.checkpoint?.evidence.filter(claim => claim.field === "promises" || claim.field === "waitingOn") ?? [];
    assert.equal(claims.length, 2, "each new item keeps its evidence");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checkpoints written before the two fields existed still load", () => {
  const [event] = parseSessionEvents(JSON.stringify({
    type: "context_checkpoint", reason: "manual", summary: "## Goal\n- old",
    formatVersion: 1,
    state: { goal: ["old"], constraints: [], done: [], inProgress: [], blocked: [], decisions: [], errorsAndFixes: [], userMessages: [], nextSteps: [], criticalContext: [] },
    firstKeptMessageIndex: 1, tokensBefore: 10, compactedMessages: 1, createdAt: "2026-12-01T00:00:00.000Z"
  }));
  assert.equal(event?.type, "context_checkpoint");
  if (event?.type !== "context_checkpoint") return;
  assert.deepEqual(event.state?.promises, []);
  assert.deepEqual(event.state?.waitingOn, []);
});

test("secrets in promises and waiting items are redacted on disk", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-checkpoint-promises-redact-"));
  const secret = "sk-proj-checkpointpromise1234567890abcdef";
  try {
    await ensureAgentDirs(root);
    const recorder = new SessionRecorder(root, "redact");
    recorder.record({
      type: "context_checkpoint", reason: "manual", summary: "## Goal\n- x", formatVersion: 1,
      state: { goal: [], constraints: [], done: [], inProgress: [], blocked: [], decisions: [], errorsAndFixes: [], userMessages: [], nextSteps: [], criticalContext: [],
        promises: [`Rotate key ${secret}`], waitingOn: [`Reply with token ${secret}`] },
      firstKeptMessageIndex: 1, tokensBefore: 10, compactedMessages: 1, createdAt: "2026-12-01T00:00:00.000Z"
    });
    await recorder.close();
    const raw = await readFile(recorder.filePath, "utf8");
    assert.equal(raw.includes(secret), false);
    const [event] = parseSessionEvents(raw);
    assert.ok(event?.type === "context_checkpoint" && event.state?.promises[0]?.startsWith("Rotate key"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
