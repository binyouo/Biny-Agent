import assert from "node:assert/strict";
import test from "node:test";
import { ActivityModelBackoff } from "../src/activity/modelBackoff.js";
import type { AgentModel } from "../src/agent/core/types.js";

const minute = 60_000;
const model = (modelId: string): AgentModel => ({ provider: "relay", providerAlias: "relay", modelId }) as AgentModel;

test("background model failures back off from 15 minutes up to 4 hours", () => {
  let now = 0;
  const backoff = new ActivityModelBackoff(() => now);
  const current = model("summary");
  assert.equal(backoff.blocked(current), false);
  for (const delay of [15, 30, 60, 120, 240, 240]) {
    backoff.recordFailure(current);
    now += delay * minute - 1;
    assert.equal(backoff.blocked(current), true, `still cooling down before ${delay} minutes`);
    now += 1;
    assert.equal(backoff.blocked(current), false, `retry allowed after ${delay} minutes`);
  }
});

test("success or a different model clears the cooldown", () => {
  let now = 0;
  const backoff = new ActivityModelBackoff(() => now);
  backoff.recordFailure(model("old"));
  backoff.recordFailure(model("old"));
  assert.equal(backoff.blocked(model("new")), false, "a changed model configuration is tried immediately");
  backoff.recordFailure(model("new"));
  now += 15 * minute;
  backoff.recordSuccess(model("new"));
  backoff.recordFailure(model("new"));
  now += 15 * minute;
  assert.equal(backoff.blocked(model("new")), false, "success resets the next failure to the first step");
});
