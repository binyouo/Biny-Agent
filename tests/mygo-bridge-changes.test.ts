import assert from "node:assert/strict";
import { test } from "node:test";
import { createChangeReader } from "../src/desktop/bridge/changes.js";
import type { TimelineTurn } from "../src/desktop/renderer/src/sessionTimeline.js";

test("变更按操作去重，正文增量不重建摘要，跨段字符和重复编辑保留", () => {
  const project = createChangeReader();
  const diff = "+" + "中".repeat(262142) + "🙂\n-before";
  const edit = { id: "a", operationId: "op", fileChange: { operation: "update", path: "a" }, diff };
  const turn = { id:"turn", tools: [edit, edit, { id:"b", status:"running", display:{kind:"file_io",operation:"move",path:"c",destinationPath:"b"} }], skills:[] } as unknown as TimelineTurn;
  const first = project([turn]);
  const a = first.summaries.find(file => file.path === "a")!;
  assert.equal(a.changeCount,1);
  assert.equal(a.add,1);
  assert.equal(a.del,1);
  assert.ok(!("diff" in a));
  assert.equal(first.summaries.find(file=>file.path==="b")?.status,"writing");
  assert.equal(project([{ ...turn, assistant:"more" }]).summaries, first.summaries);
  const chunk = first.read(a.path,a.revision,0);
  assert.ok(chunk.next && !/[\uD800-\uDBFF]$/u.test(chunk.text));
  assert.equal(chunk.text + first.read(a.path,a.revision,chunk.next).text,diff);
  const second = project([{...turn, tools:[turn.tools[0]!,{...turn.tools[0]!,operationId:"second",diff:"+after"}]}]);
  assert.equal(second.summaries.length,1);
  assert.equal(second.summaries[0]?.changeCount,2);
  assert.deepEqual(first.read(a.path, a.revision, 0), chunk);
  assert.throws(()=>second.read("a",a.revision,0));
});
