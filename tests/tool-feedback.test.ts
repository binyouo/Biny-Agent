import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { InvalidToolInputError, type ToolSet } from "ai";
import type { JSONSchema7 } from "@ai-sdk/provider";
import { toolCallRepair } from "../src/agent/core/toolCallRepair.js";
import { summarizeEdit } from "../src/agent/editSummary.js";
import { collapseRedraws } from "../src/agent/shellOutputProjection.js";
import { ToolExecutionCoordinator } from "../src/agent/toolExecutionCoordinator.js";
import { projectSingleToolResultForModel } from "../src/agent/toolResultProjection.js";
import { defaultConfig } from "../src/config/schema.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { createEditFileTool } from "../src/tools/file/editFile.js";
import { applyStringEdit, StringEditNotFoundError } from "../src/tools/file/stringEdit.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { toolArgumentsError, validateJsonSchema } from "../src/tools/schema.js";
import { createUnifiedDiff } from "../src/utils/diff.js";

const editTool = createEditFileTool({ workspaceRoot: os.tmpdir(), ignore: [] });

async function repairEdit(args: Record<string, unknown>): Promise<unknown> {
  const input = JSON.stringify(args);
  const repaired = await toolCallRepair({
    instructions: undefined, system: undefined, messages: [], tools: { Edit: {} } as unknown as ToolSet,
    toolCall: { type: "tool-call", toolCallId: "call", toolName: "Edit", input },
    inputSchema: async () => editTool.parameters as unknown as JSONSchema7,
    error: new InvalidToolInputError({ toolName: "Edit", toolInput: input, cause: new Error("schema") })
  });
  return repaired && JSON.parse(repaired.input) as unknown;
}

test("the real Edit schema accepts the argument names other agents use", async () => {
  const expected = { path: "a.ts", old_string: "x", new_string: "y" };
  for (const args of [
    { file_path: "a.ts", old_string: "x", new_string: "y" },
    { filePath: "a.ts", oldString: "x", newString: "y" },
    { path: "a.ts", old_str: "x", new_str: "y" }
  ]) {
    const repaired = await repairEdit(args);
    assert.deepEqual(repaired, expected);
    assert.equal(validateJsonSchema(editTool.parameters, repaired).ok, true);
  }
  assert.equal(await repairEdit({ ...expected, replace_all: "true" }), null, "choices are renamed but never coerced");
  assert.equal(await repairEdit({ ...expected, bogus: 1 }), null);
});

test("argument errors name what the tool accepts", () => {
  const missing = { path: "a.ts", old_string: "x" };
  const message = toolArgumentsError("Edit", editTool.parameters, missing, validateJsonSchema(editTool.parameters, missing).errors);
  assert.match(message, /Closest accepted form: arguments\.new_string is required\./u);
  const schema = { type: "object" as const, properties: { command: { type: "string" as const } }, additionalProperties: false };
  const unknown = { command: "ls", shell: "zsh" };
  assert.equal(toolArgumentsError("Bash", schema, unknown, validateJsonSchema(schema, unknown).errors),
    "Invalid tool arguments for Bash: arguments.shell is not allowed. Accepted parameters: command.");
});

function closest(content: string, oldString: string): string | undefined {
  try { applyStringEdit(content, oldString, "replacement"); } catch (error) {
    assert.ok(error instanceof StringEditNotFoundError);
    assert.equal(error.message, "old_string was not found. Read the file and use the exact text.", "the message itself never contains file text");
    return error.closest;
  }
  return assert.fail("the edit must not match");
}

test("a missed edit points at the closest lines", () => {
  const file = "import a;\n\nfunction total(items) {\n  const sum = add(items);\n  return sum;\n}\n";
  assert.match(closest(file, "function total(items) {\n  const sum = plus(items);\n  return sum;\n}")!, /3\| function total\(items\) \{\n4\| {3}const sum = add\(items\);\n5\| {3}return sum;\n6\| \}$/u);
  assert.match(closest(file, "const sum = plus(items);")!, /\n4\| {3}const sum = add\(items\);$/u);
  assert.equal(closest(file, "completely unrelated words"), undefined);
  assert.equal(closest("", "anything"), undefined);
  const secret = `token = "sk-${"S".repeat(400)}" and more`;
  assert.doesNotMatch(closest(secret, "token = and more else")!, /SSSS/u);
  const long = closest(`start here\n${"line\n".repeat(50)}`, `start here\n${"line\n".repeat(30)}changed`)!;
  assert.ok(long.split("\n").length <= 14);
});

test("closest lines reach the model only when it may read the file", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-edit-hint-"));
  const previousAgentDir = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "agent-state");
  const workspaceRoot = path.join(root, "workspace");
  let recorder: SessionRecorder | undefined;
  try {
    await mkdir(workspaceRoot);
    await ensureAgentDirs(workspaceRoot);
    const content = "const witness = compute(alpha);\n";
    await writeFile(path.join(workspaceRoot, "private.ts"), content);
    recorder = new SessionRecorder(workspaceRoot, "edit-hint");
    const registry = new ToolRegistry();
    registry.register(createEditFileTool({ workspaceRoot, ignore: [] }));
    const run = async (id: string, denyPaths: string[], readGate?: "ask" | "deny"): Promise<string> => {
      const config = structuredClone(defaultConfig);
      config.permission.denyPaths = denyPaths;
      const coordinator = new ToolExecutionCoordinator({
        workspaceRoot, config, recorder: recorder!, toolRegistry: registry,
        confirmPermission: async () => ({ approved: false }),
        toolGate: async (name) => name === "Read" && readGate ? { decision: readGate, reason: "fixture" } : undefined
      }, new PermissionManager(config.permission), () => undefined);
      const edit = coordinator.createAgentTools({ mode: "replace" }).find(tool => tool.name === "Edit")!;
      const result = await edit.execute(id, { path: "private.ts", old_string: "const witness = compute(beta);", new_string: "x" });
      await coordinator.waitForIdle();
      assert.equal(result.isError, true);
      return JSON.stringify(result.content);
    };
    assert.match(await run("allowed", []), /old_string was not found.*Closest lines.*1\| const witness = compute\(alpha\)/u);
    assert.doesNotMatch(await run("denied", ["private.ts"]), /alpha/u);
    assert.doesNotMatch(await run("gate-ask", [], "ask"), /alpha/u);
    assert.doesNotMatch(await run("gate-deny", [], "deny"), /alpha/u);
    assert.equal(await readFile(path.join(workspaceRoot, "private.ts"), "utf8"), content);
  } finally {
    await recorder?.close();
    await rm(root, { recursive: true, force: true });
    if (previousAgentDir === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previousAgentDir;
  }
});

test("a successful edit shows the model what changed", async () => {
  const before = `${Array.from({ length: 200 }, (_, index) => `line ${String(index + 1)}`).join("\n")}\n`;
  const inserted = before.replace("line 50\n", "line 50\nnew line\n");
  const diff = createUnifiedDiff("a.txt", before, inserted, "update");
  const projected = await projectSingleToolResultForModel("Edit", {}, {
    change: { operation: "update", path: "a.txt", committed: true, diff, edits: 1, firstChangedLine: 50 }
  }) as Record<string, unknown>;
  assert.equal(projected.addedLines, 1, "an insertion is not reported as every following line changing");
  assert.equal(projected.deletedLines, 0);
  assert.equal(projected.changedText, " 49| line 49\n 50| line 50\n+51| new line\n 52| line 51\n 53| line 52");

  const replaced = summarizeEdit(createUnifiedDiff("a.txt", "x\nkeep\nx\n", "y\nkeep\ny\n", "update"))!;
  assert.equal(replaced.changedText, "-1| x\n-3| x\n+1| y\n+3| y");
  const rewritten = summarizeEdit(createUnifiedDiff("a.txt", before, before.replaceAll("line", "row"), "update"))!;
  assert.equal(rewritten.addedLines, 200);
  assert.ok(rewritten.changedText.split("\n").length < 60);
  assert.equal(summarizeEdit("--- a/a\n+++ b/a\n@@ -7,2 +9,2 @@\n-x\n+y"), undefined, "partial diffs carry no whole-file line numbers");
  const eof = summarizeEdit(createUnifiedDiff("a.txt", "-- a\n\\ b", "-- a\n\\ c", "update"))!;
  assert.equal(eof.changedText, " 1| -- a\n-2| \\ b\n+2| \\ c");
});

test("progress redraws collapse to the last frame and stay in the archive", async () => {
  const frames = Array.from({ length: 101 }, (_, index) => `${String(index)}%`).join("\r");
  assert.deepEqual(collapseRedraws(`start\n${frames}\r\ndone\r\n`), {
    text: "start\n100% [100 earlier redraws of this line omitted]\r\ndone\r\n", omitted: 100
  });
  for (const text of ["a\r\nb\r\n", "a\rb\rc", "plain"]) assert.deepEqual(collapseRedraws(text), { text, omitted: 0 });
  let archived = "";
  const projected = await projectSingleToolResultForModel("Bash", {}, { status: "completed", exitCode: 0, stdout: `${frames}\nERROR`, stderr: "" }, {
    archiveResult: async ({ output }) => { archived = output; return { archivePath: `.biny/tool-results/tool-result-${"a".repeat(64)}.json`, resultBytes: output.length }; }
  }) as Record<string, unknown>;
  assert.equal(projected.stdout, "100% [100 earlier redraws of this line omitted]\nERROR");
  assert.equal(projected.progressRedrawsOmitted, 100);
  assert.ok(projected.archivePath);
  assert.match(archived, /42%/u);
});
