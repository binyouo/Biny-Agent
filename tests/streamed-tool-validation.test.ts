import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { InvalidToolInputError, jsonSchema } from "ai";
import { toolCallRepair } from "../src/agent/core/toolCallRepair.js";
import { ToolExecutionCoordinator } from "../src/agent/toolExecutionCoordinator.js";
import { defaultConfig } from "../src/config/schema.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { createWriteFileTool } from "../src/tools/file/writeFile.js";
import { ToolRegistry } from "../src/tools/registry.js";
import type { JsonObjectSchema } from "../src/tools/schema.js";
import type { JSONSchema7, LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { vercelAgentLoopContinue } from "../src/agent/core/vercelAgentLoop.js";
import type { AgentEvent, AgentTool } from "../src/agent/core/types.js";
import { createVercelLanguageModel } from "../src/llm/vercelModel.js";
import { testModel } from "./helpers/model.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
type Transport = "direct" | "compatible";
type Call = { id: string; name?: string; input: string };

function fixture(calls: Call[], options: { transport?: Transport; noArguments?: boolean; failure?: boolean; midStreamError?: boolean; disconnected?: boolean; agentTool?: AgentTool; parameters?: AgentTool["parameters"]; finishGate?: Promise<void> } = {}) {
  const executions: Array<{ id: string; args: Record<string, unknown> }> = [];
  const events: AgentEvent[] = [];
  let requests = 0;
  const tool: AgentTool = options.agentTool ?? {
    name: "Inspect", description: "Inspect an in-memory fixture",
    parameters: options.parameters ?? (options.noArguments ? { type: "object", properties: {}, additionalProperties: false } : {
      type: "object", properties: { path: { type: "string", minLength: 1 }, count: { type: "integer", minimum: 1 } },
      required: ["path"], additionalProperties: false
    }),
    execute: async (id, args) => { executions.push({ id, args }); return { content: [], terminate: true }; }
  };
  const direct: LanguageModelV4 = {
    specificationVersion: "v4", provider: "fixture", modelId: "fixture", supportedUrls: {},
    doGenerate: async () => { throw new Error("Unexpected generate"); },
    doStream: async () => {
      requests++;
      return { stream: new ReadableStream<LanguageModelV4StreamPart>({ async start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        for (const call of calls) controller.enqueue({ type: "tool-call", toolCallId: call.id, toolName: call.name ?? "Inspect", input: call.input });
        await options.finishGate;
        if (options.disconnected) { controller.error(new Error("fixture connection lost")); return; }
        if (options.failure || options.midStreamError) controller.enqueue({ type: "error", error: new Error("fixture provider failed") });
        controller.enqueue({ type: "finish", finishReason: { unified: options.failure ? "error" : "tool-calls", raw: undefined }, usage });
        controller.close();
      } }) };
    }
  };
  const compatible = () => createVercelLanguageModel({
    providerAlias: "fixture", providerType: "openai-compatible", authMode: "api-key", api: "chat_completions",
    modelId: "fixture", supportsReasoning: false, baseUrl: "https://fixture.invalid/v1", apiKey: "fixture", headers: {},
    fetcher: async () => {
      requests++;
      return new Response(new ReadableStream<Uint8Array>({ async start(controller) {
        const send = (value: unknown) => {
          const bytes = new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
          for (let offset = 0; offset < bytes.length; offset += 3) controller.enqueue(bytes.slice(offset, offset + 3));
        };
        const delta = (toolCalls: unknown[]) => send({ choices: [{ index: 0, delta: { tool_calls: toolCalls }, finish_reason: null }] });
        calls.forEach((call, index) => delta([{ index, id: call.id, type: "function", function: { name: call.name ?? "Inspect", arguments: "" } }]));
        for (let offset = 0; offset < Math.max(0, ...calls.map(call => call.input.length)); offset += 2) {
          calls.forEach((call, index) => {
            if (offset < call.input.length) delta([{ index, function: { arguments: call.input.slice(offset, offset + 2) } }]);
          });
        }
        await options.finishGate;
        if (options.disconnected) { controller.error(new Error("fixture connection lost")); return; }
        if (options.failure || options.midStreamError) send({ error: { message: "fixture provider failed", type: "fixture_error" } });
        if (!options.failure) send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
        controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
        controller.close();
      } }), { headers: { "content-type": "text/event-stream" } });
    }
  });
  const provider = options.transport === "compatible" ? compatible() : direct;
  const done = (async () => {
    for await (const event of vercelAgentLoopContinue(
      { messages: [{ role: "user", content: "Inspect" }], tools: [tool] },
      { model: { provider: "openai-compatible", modelId: "fixture" }, vercelModel: provider, tools: [tool], maxSteps: 2, maxRetries: 0, shouldStopAfterTurn: options.agentTool ? async () => true : undefined }
    )) events.push(event);
  })();
  return { executions, events, done, requests: () => requests };
}

function assertRejectedWithinBudget(run: ReturnType<typeof fixture>): void {
  assert.equal(run.requests(), 2, "known pre-execution failures allow correction within the existing step budget");
  assert.deepEqual(run.executions, [], "invalid calls never dispatch side effects");
  assert.equal(run.events.some(event => event.type === "error" && event.fatal), false);
  assert.equal(run.events.some(event => event.type === "tool_execution_start"), false);
  assert.ok(run.events.some(event => event.type === "error" && event.reason === "step_limit"),
    "repeating invalid calls must exhaust the step budget instead of looping indefinitely");
}

for (const transport of ["direct", "compatible"] as const) {
  for (const duplicate of [
    { name: "Inspect", input: '{"path":"second"}' },
    { name: "inspect", input: '{"filepath":"second"}' },
    { name: "Inspect", input: '{}' },
    { name: "Unavailable", input: '{}' }
  ]) {
    test(`${transport}: duplicate IDs reject the entire batch before execution (${duplicate.name}, ${duplicate.input})`, async () => {
      const run = fixture([
        { id: "unrelated", input: '{"path":"unrelated"}' },
        { id: "duplicate", input: '{"path":"first"}' },
        { id: "duplicate", ...duplicate }
      ], { transport });
      await run.done;
      assert.deepEqual(run.executions, [], "an ambiguous batch must not dispatch any side effects");
      assert.equal(run.requests(), 1, "a protocol identity failure must stop without correction or replay");
      assert.equal(run.events.some(event => event.type === "tool_execution_start"), false);
      assert.ok(run.events.some(event => event.type === "error" && event.fatal && /Duplicate tool call id.*duplicate/u.test(event.error)));
    });
  }

  for (const [label, input] of [
    ["empty required arguments", ""],
    ["missing required property", "{}"],
    ["numeric bound violation", '{"path":"fixture","count":0}'],
    ["top-level null", "null"],
    ["top-level array", "[]"],
    ["incomplete JSON", '{"path":"unfinished'],
    ["invalid repaired value", '{"filepath":"fixture","count":"0"}']
  ]) {
    test(`${transport}: ${label} never reach tool execution`, async () => {
      const run = fixture([{ id: "invalid", input: input! }], { transport });
      await run.done;
      assert.deepEqual(run.executions, []);
      assertRejectedWithinBudget(run);
    });
  }

  for (const [name, input] of [["Unavailable", "{}"], ["inspect", '{"path":"incomplete']]) {
    test(`${transport}: malformed or unknown tool ${name} stays rejected`, async () => {
      const run = fixture([{ id: "invalid-name", name, input: input! }], { transport });
      await run.done;
      assert.deepEqual(run.executions, []);
      assertRejectedWithinBudget(run);
    });
  }

  test(`${transport}: interrupted provider streams do not execute or replay tools`, async () => {
    const run = fixture([{ id: "interrupted", input: '{"path":"fixture"}' }], { transport, disconnected: true });
    await run.done;
    assert.deepEqual(run.executions, []);
    assert.equal(run.requests(), 1);
    assert.equal(run.events.some(event => event.type === "error" && event.fatal), true);
  });

  test(`${transport}: known-tool argument repair is revalidated before execution`, async () => {
    const run = fixture([{ id: "repaired", input: '{"filepath":"fixture","count":"2"}' }], { transport });
    await run.done;
    assert.deepEqual(run.executions, [{ id: "repaired", args: { path: "fixture", count: 2 } }]);
    assert.equal(run.requests(), 1);
    assert.equal(run.events.some(event => event.type === "error"), false);
  });

  test(`${transport}: mixed calls validate and repair independently without duplicating IDs`, async () => {
    const run = fixture([
      { id: "valid", input: '{"path":"first"}' },
      { id: "invalid", input: '{"count":0}' },
      { id: "repaired", name: "inspect", input: '{"filepath":"second","count":"2"}' }
    ], { transport });
    await run.done;
    assert.deepEqual(run.executions, [
      { id: "valid", args: { path: "first" } },
      { id: "repaired", args: { path: "second", count: 2 } }
    ]);
    assert.deepEqual(run.events.filter(event => event.type === "tool_execution_start").map(event => event.toolCallId), ["valid", "repaired"]);
    assert.equal(run.requests(), 1);
  });

  test(`${transport}: legitimate empty arguments execute exactly once`, async () => {
    const run = fixture([{ id: "empty", input: "" }], { transport, noArguments: true });
    await run.done;
    assert.deepEqual(run.executions, [{ id: "empty", args: {} }]);
    assert.equal(run.requests(), 1);
    assert.equal(run.events.some(event => event.type === "error"), false);
  });

  test(`${transport}: terminal provider failure never releases queued tools`, async () => {
    const run = fixture([{ id: "failed", input: '{"path":"fixture"}' }], { transport, failure: true });
    await run.done;
    assert.deepEqual(run.executions, []);
    assert.equal(run.requests(), 1);
    assert.equal(run.events.some(event => event.type === "error" && event.fatal), true);
  });

  test(`${transport}: a mid-stream provider error stops tools even if the stream later finishes with tool calls`, async () => {
    const run = fixture([{ id: "after-error", input: '{"path":"fixture"}' }], { transport, midStreamError: true });
    await run.done;
    assert.deepEqual(run.executions, [], "a step whose stream reported an error must not dispatch side effects");
    assert.equal(run.requests(), 1);
    assert.equal(run.events.some(event => event.type === "tool_execution_start"), false);
    assert.ok(run.events.some(event => event.type === "error" && event.fatal && /fixture provider failed/u.test(event.error)));
  });

  test(`${transport}: interleaved fragmented Unicode calls wait for completion and execute once`, async () => {
    let finish!: () => void;
    const finishGate = new Promise<void>(resolve => { finish = resolve; });
    const expected = [{ id: "first", args: { path: "文件🦋\\quoted\"\n", count: 2 } }, { id: "second", args: { path: "second☃", count: 3 } }];
    const run = fixture(expected.map(call => ({ id: call.id, input: JSON.stringify(call.args) })), { transport, finishGate });
    try {
      for (let i = 0; i < 3; i++) await new Promise<void>(resolve => setImmediate(resolve));
      assert.deepEqual(run.executions, [], "complete JSON alone cannot release tool execution before provider completion");
    } finally {
      finish();
      await run.done;
    }
    assert.deepEqual(run.executions, expected);
    assert.equal(run.requests(), 1);
    assert.equal(run.events.filter(event => event.type === "tool_execution_start").length, 2);
    assert.equal(run.events.some(event => event.type === "error"), false);
  });
}

test("tool IDs are scoped to a provider step and do not limit repeated actions", async () => {
  let requests = 0;
  const calls: string[] = [];
  const tool: AgentTool = {
    name: "Inspect", description: "Inspect fixture", parameters: { type: "object", properties: {} },
    async execute(id) { calls.push(id); return { content: [] }; }
  };
  const model = testModel({
    provider: "fixture", modelId: "step-local-identities",
    async stream() {
      const step = requests++;
      return (async function* () {
        if (step < 2) {
          yield { type: "tool-call" as const, id: "reused", name: "Inspect", arguments: {} };
          yield { type: "tool-call" as const, id: "other", name: "Inspect", arguments: {} };
          yield { type: "finish" as const, reason: "tool-calls" as const };
        } else {
          yield { type: "text-delta" as const, text: "done" };
          yield { type: "finish" as const, reason: "stop" as const };
        }
      })();
    }
  });
  const errors: AgentEvent[] = [];
  for await (const event of vercelAgentLoopContinue(
    { messages: [{ role: "user", content: "Inspect twice" }], tools: [tool] },
    { model, tools: [tool], maxSteps: 3 }
  )) if (event.type === "error") errors.push(event);
  assert.deepEqual(calls, ["reused", "other", "reused", "other"]);
  assert.equal(requests, 3);
  assert.deepEqual(errors, []);
});

for (const mode of ["raw-validation", "approved", "denied", "collision", "duplicate-id", "duplicate-code-mode"] as const) {
  test(`main coordinator retains ${mode} after SDK repair`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "biny-stream-validation-"));
    await ensureAgentDirs(root);
    const config = structuredClone(defaultConfig);
    config.permission.mode = "ask";
    const recorder = new SessionRecorder(root, "validation");
    const registry = new ToolRegistry();
    const resolved: unknown[] = [];
    const executed: unknown[] = [];
    let permissionRequests = 0;
    registry.register({
      name: "Inspect", description: "Fake in-memory write with normal admission",
      parameters: { type: "object", properties: { path: { type: "string" }, count: { type: "integer", minimum: 1 } }, required: ["path"], additionalProperties: false },
      schema: z.object({ path: z.string(), count: z.number().int().min(1).optional() }),
      risk: "write",
      resolveExecution(args) {
        resolved.push(args);
        return { approvalRule: "Inspect", async execute() { executed.push(args); return { ok: true }; } };
      }
    });
    const coordinator = new ToolExecutionCoordinator({
      workspaceRoot: root, config, recorder, toolRegistry: registry,
      confirmPermission: async () => { permissionRequests++; return { approved: mode === "approved" }; }
    }, new PermissionManager(config.permission), () => undefined, () => ({}));
    const agentTool = mode === "duplicate-code-mode"
      ? coordinator.createCodeModeTool()
      : coordinator.createAgentTools().find(tool => tool.name === "Inspect")!;
    try {
      if (mode === "raw-validation") {
        const result = await agentTool.execute("raw-invalid", {});
        assert.equal(result.isError, true, "the coordinator independently rejects invalid arguments even without the SDK fix");
        assert.deepEqual(resolved, []);
        assert.deepEqual(executed, []);
        assert.equal(permissionRequests, 0);
      } else if (mode === "duplicate-id" || mode === "duplicate-code-mode") {
        const input = mode === "duplicate-code-mode"
          ? JSON.stringify({ description: "Inspect fixture", code: 'return await tools.Inspect({path:"fixture"});' })
          : '{"path":"fixture"}';
        const run = fixture([
          { id: "duplicate", name: agentTool.name, input },
          { id: "duplicate", name: agentTool.name, input }
        ], { agentTool });
        await run.done;
        assert.deepEqual(resolved, []);
        assert.deepEqual(executed, []);
        assert.equal(permissionRequests, 0, "ambiguous calls never enter permission admission");
        assert.equal(run.requests(), 1);
        assert.equal(run.events.some(event => event.type === "tool_execution_start"), false);
        assert.ok(run.events.some(event => event.type === "error" && event.fatal && /Duplicate tool call id/u.test(event.error)));
      } else if (mode === "collision") {
        const run = fixture([{ id: "ambiguous-original", input: '{"filepath":"one","path":"two","count":"2"}' }], { agentTool });
        await run.done;
        assert.deepEqual(resolved, []);
        assert.deepEqual(executed, []);
        assert.equal(permissionRequests, 0);
        assert.equal(run.requests(), 1);
        assert.equal(run.events.some(event => event.type === "tool_execution_start"), false);
      } else {
        const run = fixture([{ id: "original-call-id", input: '{"filepath":"fixture","count":"2"}' }], { agentTool });
        await run.done;
        assert.equal(run.requests(), 1);
        assert.deepEqual(run.events.filter(event => event.type === "tool_execution_start").map(event => event.toolCallId), ["original-call-id"]);
        assert.deepEqual(resolved, [{ path: "fixture", count: 2 }]);
        assert.deepEqual(executed, mode === "approved" ? [{ path: "fixture", count: 2 }] : []);
        assert.equal(permissionRequests, 1);
        const result = run.events.find(event => event.type === "tool_execution_end");
        assert.equal(result?.type === "tool_execution_end" ? result.result.isError : undefined, mode !== "approved");
      }
    } finally {
      await coordinator.waitForIdle();
      await recorder.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}

const openInput = {
  path: "fixture", count: "2", scope: "only-this-folder", dryRun: true, filepath: "independent metadata",
  nested: { label: "keep", scope: "nested-folder", dryRun: true, filepath: "nested metadata" }
};
const repairedOpenInput = { ...openInput, count: 2 };
function openParameters(additionalProperties: unknown): JsonObjectSchema {
  const open = additionalProperties === undefined ? {} : { additionalProperties };
  return {
    type: "object", required: ["path"],
    properties: {
      path: { type: "string" }, count: { type: "integer", minimum: 1 },
      nested: { type: "object", properties: { label: { type: "string" } }, ...open }
    }, ...open
  } as JsonObjectSchema;
}
async function repairInput(parameters: AgentTool["parameters"], input: Record<string, unknown>) {
  return await toolCallRepair({
    toolCall: { type: "tool-call", toolCallId: "original", toolName: "Inspect", input: JSON.stringify(input) },
    tools: { Inspect: { inputSchema: jsonSchema(parameters as JSONSchema7) } }, inputSchema: async () => parameters as JSONSchema7,
    instructions: undefined, system: undefined, messages: [],
    error: new InvalidToolInputError({ toolName: "Inspect", toolInput: JSON.stringify(input), cause: new Error("fixture validation") })
  });
}

for (const [label, openness] of [["default-open", undefined], ["explicitly-open", true], ["schema-valued", {}]] as const) {
  test(`direct repair preserves top-level and nested ${label} inputs including alias-looking extras`, async () => {
    const result = await repairInput(openParameters(openness), openInput);
    assert.ok(result);
    assert.equal(result.toolCallId, "original");
    assert.deepEqual(JSON.parse(result.input), repairedOpenInput);
  });
  for (const transport of ["direct", "compatible"] as const) {
    test(`${transport}: ${label} repair keeps every permitted field`, async () => {
      const run = fixture([{ id: "open", input: JSON.stringify(openInput) }], { transport, parameters: openParameters(openness) });
      await run.done;
      assert.deepEqual(run.executions, [{ id: "open", args: repairedOpenInput }]);
      assert.equal(run.requests(), 1);
    });
  }
  test(`MCP-style coordinator receives complete ${label} repaired arguments after permission`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "biny-open-tool-validation-"));
    await ensureAgentDirs(root);
    const config = structuredClone(defaultConfig);
    config.permission.mode = "ask";
    const recorder = new SessionRecorder(root, "open-validation");
    const registry = new ToolRegistry();
    const resolved: unknown[] = [];
    const executed: unknown[] = [];
    const permissionIds: string[] = [];
    registry.register({
      name: "Inspect", description: "Fake MCP-style open schema", parameters: openParameters(openness), schema: z.unknown(), risk: "execute",
      resolveExecution(args) {
        resolved.push(args);
        return { approvalRule: "Inspect", async execute() { executed.push(args); return { ok: true }; } };
      }
    }, "mcp");
    const coordinator = new ToolExecutionCoordinator({
      workspaceRoot: root, config, recorder, toolRegistry: registry,
      confirmPermission: async request => { permissionIds.push(request.toolCallId); return { approved: true }; }
    }, new PermissionManager(config.permission), () => undefined);
    try {
      const agentTool = coordinator.createAgentTools().find(tool => tool.name === "Inspect")!;
      const run = fixture([{ id: "open-original", input: JSON.stringify(openInput) }], { agentTool });
      await run.done;
      assert.deepEqual(resolved, [repairedOpenInput]);
      assert.deepEqual(permissionIds, ["open-original"]);
      assert.deepEqual(executed, [repairedOpenInput]);
      assert.equal(run.requests(), 1);
    } finally {
      await coordinator.waitForIdle();
      await recorder.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}

const closedParameters: AgentTool["parameters"] = {
  type: "object", properties: { path: { type: "string" }, count: { type: "integer" } }, required: ["path"], additionalProperties: false
};
for (const [label, input] of [
  ["alias before canonical", { filepath: "one", path: "two", count: "2" }],
  ["canonical before alias", { path: "two", filepath: "one", count: "2" }],
  ["two aliases", { filepath: "one", filename: "two", count: "2" }]
] as const) {
  test(`direct repair rejects closed-schema ${label} collision instead of guessing`, async () => {
    assert.equal(await repairInput(closedParameters, input), null);
  });
  for (const transport of ["direct", "compatible"] as const) {
    test(`${transport}: closed-schema ${label} collision stays rejected`, async () => {
      const run = fixture([{ id: "collision", input: JSON.stringify(input) }], { transport, parameters: closedParameters });
      await run.done;
      assert.deepEqual(run.executions, []);
      assertRejectedWithinBudget(run);
    });
  }
}

test("direct repair accepts unambiguous aliases only when every field is accounted for", async () => {
  assert.equal(await repairInput(closedParameters, { filepath: "fixture", count: "2", forbidden: true }), null);
  const result = await repairInput(closedParameters, { filepath: "fixture", count: "2" });
  assert.ok(result);
  assert.deepEqual(JSON.parse(result.input), { path: "fixture", count: 2 });
});

for (const transport of ["direct", "compatible"] as const) {
  test(`${transport}: invalid nested open input is rejected without recursive guessing`, async () => {
    const parameters = openParameters(true);
    const run = fixture([{ id: "nested-invalid", input: JSON.stringify({ ...openInput, nested: { label: [], scope: "keep" } }) }], { transport, parameters });
    await run.done;
    assert.deepEqual(run.executions, []);
    assertRejectedWithinBudget(run);
  });
}

for (const shape of [
  { patternProperties: { "^scope": { type: "string" } } },
  { anyOf: [{ properties: { scope: { type: "string" } } }] },
  { $ref: "#/definitions/input", definitions: { input: { type: "object", properties: { scope: { type: "string" } }, additionalProperties: true } } }
]) {
  const parameters = { ...closedParameters, ...shape } as AgentTool["parameters"];
  test(`direct repair declines complex schema ${Object.keys(shape)[0]} rather than rewriting unfamiliar constraints`, async () => {
    assert.equal(await repairInput(parameters, { path: "fixture", count: "2", scope: "only-here" }), null);
  });
  for (const transport of ["direct", "compatible"] as const) {
    test(`${transport}: complex schema ${Object.keys(shape)[0]} fails closed without lossy repair`, async () => {
      const run = fixture([{ id: "complex", input: '{"path":"fixture","count":"2","scope":"only-here"}' }], { transport, parameters });
      await run.done;
      assert.deepEqual(run.executions, []);
      assertRejectedWithinBudget(run);
    });
  }
}

for (const [label, properties, input] of [
  ["normalized schema keys", { fooBar: { type: "string" }, foo_bar: { type: "string" } }, { "FOO-BAR": "ambiguous" }],
  ["multiple alias destinations", { maxResults: { type: "integer" }, lineCount: { type: "integer" } }, { maxcount: 2 }]
] as const) {
  const parameters: AgentTool["parameters"] = { type: "object", properties, additionalProperties: false };
  test(`direct repair rejects ambiguous ${label}`, async () => {
    assert.equal(await repairInput(parameters, input), null);
  });
  for (const transport of ["direct", "compatible"] as const) {
    test(`${transport}: ambiguous ${label} never select a field by insertion order`, async () => {
      const run = fixture([{ id: "ambiguous-schema", input: JSON.stringify(input) }], { transport, parameters });
      await run.done;
      assert.deepEqual(run.executions, []);
      assertRejectedWithinBudget(run);
    });
  }
}

const exactKeyParameters: AgentTool["parameters"] = {
  type: "object", properties: { fooBar: { type: "string" }, foo_bar: { type: "string" }, count: { type: "integer" } }, additionalProperties: false
};
const exactKeyInput = { fooBar: "first", foo_bar: "second", count: "2" };
test("direct repair preserves exact declared keys even when their normalized forms collide", async () => {
  const result = await repairInput(exactKeyParameters, exactKeyInput);
  assert.ok(result);
  assert.deepEqual(JSON.parse(result.input), { ...exactKeyInput, count: 2 });
});
for (const transport of ["direct", "compatible"] as const) {
  test(`${transport}: exact declared keys retain precedence over normalized matches`, async () => {
    const run = fixture([{ id: "exact-keys", input: JSON.stringify(exactKeyInput) }], { transport, parameters: exactKeyParameters });
    await run.done;
    assert.deepEqual(run.executions, [{ id: "exact-keys", args: { ...exactKeyInput, count: 2 } }]);
    assert.equal(run.requests(), 1);
  });
}

const anyOfSiblingParameters: AgentTool["parameters"] = {
  type: "object", required: ["path"], additionalProperties: false,
  properties: { path: { type: "string", minLength: 1 }, count: { type: "integer", minimum: 1, maximum: 3 } },
  anyOf: [{ type: "object" }]
};
for (const transport of ["direct", "compatible"] as const) {
  for (const [label, input] of [
    ["missing required property", {}],
    ["invalid property type", { path: 7 }],
    ["invalid property range", { path: "fixture", count: 0 }],
    ["forbidden additional property", { path: "fixture", scope: "only-here" }]
  ] as const) {
    test(`${transport}: anyOf never bypasses sibling ${label}`, async () => {
      const run = fixture([{ id: "anyof-invalid", input: JSON.stringify(input) }], { transport, parameters: anyOfSiblingParameters });
      await run.done;
      assert.deepEqual(run.executions, []);
      assertRejectedWithinBudget(run);
    });
  }
  test(`${transport}: valid anyOf sibling arguments execute once unchanged`, async () => {
    const input = { path: "fixture", count: 3 };
    const run = fixture([{ id: "anyof-valid", input: JSON.stringify(input) }], { transport, parameters: anyOfSiblingParameters });
    await run.done;
    assert.deepEqual(run.executions, [{ id: "anyof-valid", args: input }]);
    assert.equal(run.requests(), 1);
    assert.equal(run.events.filter(event => event.type === "tool_execution_start").length, 1);
    assert.equal(run.events.some(event => event.type === "error"), false);
  });
  for (const value of ["text", 0.5, false]) {
    test(`${transport}: pure anyOf preserves ${typeof value} arguments`, async () => {
      const input = { value };
      const parameters: AgentTool["parameters"] = {
        type: "object", required: ["value"], additionalProperties: false,
        properties: { value: { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }] } }
      };
      const run = fixture([{ id: "pure-anyof", input: JSON.stringify(input) }], { transport, parameters });
      await run.done;
      assert.deepEqual(run.executions, [{ id: "pure-anyof", args: input }]);
      assert.equal(run.requests(), 1);
      assert.equal(run.events.some(event => event.type === "error"), false);
    });
  }
}

test("reused provider call ID cannot turn invalid arguments into a previous successful read", async () => {
  let requests = 0;
  const paths: unknown[] = [];
  const tool: AgentTool = {
    name: "Inspect", description: "Inspect one path",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
    execute: async (_id, args) => { paths.push(args.path); return { content: [{ type: "text", text: "first-file contents" }] }; }
  };
  const model = testModel({ provider: "fixture", modelId: "fixture", async *stream(context) {
    if (++requests < 3) {
      yield { type: "tool-call", name: tool.name, id: "slot0", arguments: requests === 1 ? { path: "first" } : {} };
      yield { type: "finish", reason: "tool-calls" };
    } else {
      const results = context.messages.filter(message => message.role === "toolResult");
      assert.equal(results.length, 2);
      assert.equal(results[1]?.isError, true);
      assert.match(JSON.stringify(results[1]?.content), /not executed/iu);
      assert.doesNotMatch(JSON.stringify(results[1]?.content), /first-file contents/u);
      yield { type: "text-delta", text: "corrected" };
      yield { type: "finish", reason: "stop" };
    }
  } });
  for await (const event of vercelAgentLoopContinue({ messages: [{ role: "user", content: "Inspect" }], tools: [tool] },
    { model, tools: [tool], maxSteps: 3, maxRetries: 0 })) {
    if (event.type === "error") assert.fail(String(event.error));
  }
  assert.equal(requests, 3);
  assert.deepEqual(paths, ["first"]);
});

test("Write with an unsupported dryRun flag never reaches execution", async () => {
  const write = createWriteFileTool({ workspaceRoot: os.tmpdir(), ignore: [] });
  let writes = 0;
  const run = fixture([{ id: "preview", name: "Write", input: JSON.stringify({ path: "example.md", content: "draft", dryRun: true }) }], {
    agentTool: { name: write.name, description: write.description, parameters: write.parameters,
      execute: async () => { writes++; return { content: [] }; } }
  });
  await run.done;
  assert.equal(writes, 0);
  assert.ok(run.events.some(event => event.type === "turn_end" && event.toolResults.some(result => result.isError && JSON.stringify(result.content).includes("dryRun"))));
});
