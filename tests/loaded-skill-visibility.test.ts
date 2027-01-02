import assert from "node:assert/strict";
import { test } from "node:test";
import { skillActivities } from "../src/presentation/skillActivity.js";

test("explicit selections are distinct from loads; modes and tool status cannot invent loads", () => {
  for (const selection of ["auto", "all", "none"] as const) {
    assert.deepEqual(skillActivities([], selection, []), []);
  }
  for (const status of ["running", "waiting", "denied", "cancelled", "unknown", "success"] as const) {
    assert.deepEqual(skillActivities([], undefined, [{ id: "skill", tool: "Skill", args: { skill: "review" }, status, updates: [] }]), []);
  }
  assert.deepEqual(skillActivities(["review", "review"], ["unloaded"], []), [{ name: "review", status: "loaded" }, { name: "unloaded", status: "selected" }]);
  const labels = new Map([["fcc7c5a36299f12211c81432f7833094", "image-gen"]]);
  assert.deepEqual(skillActivities([], ["fcc7c5a36299f12211c81432f7833094"], [], labels), [{ name: "image-gen", status: "selected" }]);
  assert.deepEqual(skillActivities(["image-gen"], ["fcc7c5a36299f12211c81432f7833094", "builtin:image-gen"], [], labels), [{ name: "image-gen", status: "loaded" }]);
  assert.deepEqual(skillActivities([], ["abcdef0123456789abcdef0123456789", "", " "], []), []);
});
