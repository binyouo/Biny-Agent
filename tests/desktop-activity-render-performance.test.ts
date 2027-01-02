import assert from "node:assert/strict";
import { test } from "node:test";
import { type TimelineTool } from "../src/presentation/sessionTimeline.js";
import { toolCallTree } from "../src/presentation/toolCallTree.js";

function tool(id: string, name = "Read"): TimelineTool {
  return { id, tool: name, args: { path: `${id}.ts` }, status: "success", updates: [] };
}

test("script child grouping retains ordering, explicit links and legacy exec identity", () => {
  const earlier = tool("earlier", "exec");
  const explicit = tool("explicit", "run_script");
  const nested = { ...tool("earlier:nested:1"), parentToolCallId: "explicit" };
  const known = tool("saved");
  explicit.children = [known, { ...tool("replace"), result: "old" }];
  const replacement = { ...tool("replace"), parentToolCallId: "explicit", result: "new" };
  const ordinary = { ...tool("ordinary"), parentToolCallId: "missing" };
  const self = { ...tool("self", "run_script"), parentToolCallId: "self" };
  const sources = [earlier, explicit, nested, replacement, ordinary, self];
  const before = structuredClone(sources);
  const result = toolCallTree(sources);
  assert.deepEqual(result.map(parent => [parent.id, parent.children?.map(child => child.id)]), [
    ["earlier", ["earlier:nested:1"]], ["explicit", ["saved", "replace"]], ["ordinary", undefined], ["self", []]
  ]);
  assert.equal(result[1]!.children![1], replacement);
  assert.equal(result[2], ordinary);
  assert.deepEqual(sources, before);
});

test("script child grouping does not rescan all parents for every parent-child pair", () => {
  let parentReads = 0;
  const calls = Array.from({ length: 120 }, (_, index) => {
    const parent = tool(`script-${index}`, "run_script");
    const child = tool(`read-${index}`);
    Object.defineProperty(child, "parentToolCallId", { get() { parentReads++; return parent.id; } });
    return [parent, child];
  }).flat();
  const grouped = toolCallTree(calls);
  assert.equal(grouped.length, 120);
  assert.ok(grouped.every((parent, index) => parent.children?.[0]?.id === `read-${index}`));
  assert.ok(parentReads <= calls.length * 2, `parent identity read ${parentReads} times for ${calls.length} calls`);
});
