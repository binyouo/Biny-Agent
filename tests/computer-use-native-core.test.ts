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

test("input stays on the requested window and only the target's own activation is undone", { skip: process.platform !== "darwin" }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-input-targeting-"));
  try {
    const source = path.join(root, "main.swift"), binary = path.join(root, "targeting");
    await writeFile(source, `import CoreGraphics
func window(_ id: CGWindowID, _ size: CGFloat) -> WindowList.Entry { .init(id: id, title: nil, bounds: CGRect(x: 0, y: 0, width: size, height: size), pid: 7, layer: 0) }
let windows = [window(1, 100), window(2, 500)]
func code(_ body: () throws -> Void) -> String? { do { try body(); return nil } catch { return (error as? CUError)?.code } }
let inside = CGPoint(x: 50, y: 50)
precondition(try! InputTargeting.window(requested: 1, at: inside, in: windows) == 1, "the small window on top")
precondition(try! InputTargeting.window(requested: 2, at: inside, in: windows) == 2, "a covered window is still the one asked for")
precondition(try! InputTargeting.window(requested: nil, at: inside, in: windows) == 1, "front window, not the largest")
precondition(code { _ = try InputTargeting.window(requested: 1, at: CGPoint(x: 300, y: 300), in: windows) } == "window_unavailable")
precondition(code { _ = try InputTargeting.window(requested: 3, at: inside, in: windows) } == "window_unavailable")
precondition(code { try InputTargeting.checkRef("e1", owner: (7, 1), pid: 7, window: 1) } == nil)
precondition(code { try InputTargeting.checkRef("e1", owner: (7, 1), pid: nil, window: nil) } == nil)
precondition(code { try InputTargeting.checkRef("e1", owner: (7, 1), pid: 8, window: nil) } == "ref_target_mismatch")
precondition(code { try InputTargeting.checkRef("e1", owner: (7, 1), pid: 7, window: 2) } == "ref_target_mismatch")
precondition(InputTargeting.shouldRevertActivation(ofTarget: true, sinceInput: 3, sinceUserInput: 60), "a late self-activation while the user is idle")
precondition(!InputTargeting.shouldRevertActivation(ofTarget: false, sinceInput: 3, sinceUserInput: 60), "another app is never ours")
precondition(!InputTargeting.shouldRevertActivation(ofTarget: true, sinceInput: 3, sinceUserInput: 0.1), "the user just clicked or typed")
precondition(!InputTargeting.shouldRevertActivation(ofTarget: true, sinceInput: 3, sinceUserInput: 3.5), "the user acted right before our input")
print("targeting contracts passed")`);
    execFileSync("xcrun", ["swiftc", "-swift-version", "5", "native/computer-use/InputTargeting.swift", "native/computer-use/alma/WindowList.swift", "native/computer-use/alma/Protocol.swift", source, "-o", binary], { timeout: 60_000 });
    assert.match(execFileSync(binary, { encoding: "utf8", timeout: 5000 }), /targeting contracts passed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
