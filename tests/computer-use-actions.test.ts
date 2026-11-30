import { test } from "node:test";
import assert from "node:assert/strict";
import { computerActionSchema } from "../src/computer/protocol.js";

const base = { pid: 1, windowId: "10104", captureId: "c1" };

function valid(action: Record<string, unknown>): boolean {
  return computerActionSchema.safeParse({ ...base, ...action }).success;
}

test("the in-product action surface matches the daemon's verbs", () => {
  assert.ok(valid({ action: "click", x: 1, y: 2 }));
  assert.ok(valid({ action: "type_text", elementToken: "e1", text: "hi" }));
  assert.ok(valid({ action: "press_key", key: "cmd+s" }));
  assert.ok(valid({ action: "scroll", elementToken: "e1", direction: "down" }));
  assert.ok(valid({ action: "drag", x1: 1, y1: 2, x2: 30, y2: 40 }));
  assert.ok(valid({ action: "perform_secondary_action", elementToken: "e1" }));
  assert.ok(valid({ action: "perform_secondary_action", x: 5, y: 6 }));
  assert.ok(valid({ action: "set_value", elementToken: "e1", value: 0.5 }));
  assert.ok(valid({ action: "set_value", elementToken: "e1", value: "text" }));
  assert.ok(valid({ action: "select_text", elementToken: "e1", text: "run" }));
  assert.ok(valid({ action: "select_text", elementToken: "e1", location: 3 }));
});

test("each new verb rejects the arguments it cannot act on", () => {
  assert.equal(valid({ action: "drag", x1: 1, y1: 2, x2: 30 }), false);
  assert.equal(valid({ action: "perform_secondary_action" }), false);
  assert.equal(valid({ action: "set_value", elementToken: "e1" }), false);
  assert.equal(valid({ action: "set_value", value: 1 }), false);
  assert.equal(valid({ action: "select_text", elementToken: "e1" }), false);
});

test("physical text input is available through the in-product schema", () => {
  assert.ok(valid({ action: "type_text", elementToken: "e1", text: "ABC", inputMethod: "physical" }));
});

test("click accepts a reference without coordinates and rejects incomplete pixel targets", () => {
  assert.ok(valid({ action: "click", elementToken: "e1" }));
  for (const args of [{}, { x: 1 }, { y: 2 }, { elementToken: "e1", x: 1 }, { elementToken: "e1", y: 2 }]) {
    assert.equal(valid({ action: "click", ...args }), false, JSON.stringify(args));
  }
});
