import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("double modifier requires separate bare presses and resets after a chord", { skip: process.platform !== "darwin" }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-modifier-"));
  try {
    const source = path.join(root, "main.swift"), binary = path.join(root, "gesture");
    await writeFile(source, `import Foundation
var taps = ModifierDoubleTap()
precondition(!taps.update(pressed: true, interrupted: false, now: 0))
precondition(!taps.update(pressed: true, interrupted: false, now: 0.1), "a repeated flags event is not a second press")
precondition(!taps.update(pressed: false, interrupted: false, now: 0.2))
precondition(taps.update(pressed: true, interrupted: false, now: 0.3))
precondition(!taps.update(pressed: false, interrupted: false, now: 0.4))
precondition(!taps.update(pressed: true, interrupted: false, now: 1))
precondition(!taps.update(pressed: true, interrupted: true, now: 1.1))
precondition(!taps.update(pressed: false, interrupted: false, now: 1.2))
precondition(!taps.update(pressed: true, interrupted: false, now: 1.3), "a chord cancels the first press")
precondition(!taps.update(pressed: false, interrupted: false, now: 1.4))
precondition(!taps.update(pressed: true, interrupted: false, now: 2), "expired taps must not capture")
print("gesture contracts passed")`);
    execFileSync("xcrun", ["swiftc", "native/computer-use/ModifierDoubleTap.swift", source, "-o", binary], { timeout: 30_000 });
    assert.match(execFileSync(binary, { encoding: "utf8", timeout: 5000 }), /gesture contracts passed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

