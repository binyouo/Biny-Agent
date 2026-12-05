import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

function runSwift(prefix: string, files: string[], body: string): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    const source = path.join(directory, "test.swift"), executable = path.join(directory, "test");
    writeFileSync(source, body);
    execFileSync("xcrun", ["swiftc", "-swift-version", "5", "-parse-as-library", ...files.map(file => `native/computer-use/${file}`), source, "-o", executable], { timeout: 30_000 });
    return execFileSync(executable, { encoding: "utf8", timeout: 5_000 });
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

test("action feedback moves the pointer before input and lands only on input that was actually dispatched", { skip: process.platform !== "darwin", timeout: 40_000 }, () => {
  const output = runSwift("biny-action-feedback-", ["ActionCursor.swift", "AccessibilityAction.swift", "InputDispatch.swift", "ActionFeedback.swift"], `import Foundation
import ApplicationServices
final class Recorder: ActionFeedback {
    var events: [String] = []
    func willPerform(_ step: ActionStep) async { events.append("will:" + step.label) }
    func didPerform(_ step: ActionStep, dispatched: Bool) async { events.append("did:\\(dispatched)") }
}
@main struct Harness {
    static func step(_ label: String) -> ActionStep {
        ActionStep(pid: 12, windowID: 42, owner: "a", point: CGPoint(x: 10, y: 20), endPoint: nil, action: .click, symbol: nil, label: label, highlight: nil, visible: true)
    }
    static func main() async {
        let recorder = Recorder(), executor = ActionExecutor(feedback: recorder)
        var log: [String] = []
        let value = try? await executor.perform(step("plain")) { () async throws -> Int in recorder.events.append("input"); return 7 }
        log.append("value:\\(value ?? 0)")
        let idle = NativeInputDispatch()
        _ = try? await NativeInputDispatch.$current.withValue(idle) {
            try await executor.perform(step("unsupported")) { () async throws -> Bool in recorder.events.append("input"); return false }
        }
        let started = NativeInputDispatch()
        _ = try? await NativeInputDispatch.$current.withValue(started) {
            try await executor.perform(step("unknown")) { () async throws -> Bool in
                recorder.events.append("input"); try NativeInputDispatch.beginInput()
                throw NSError(domain: "input", code: 1)
            }
        }
        let refused = NativeInputDispatch()
        _ = try? await NativeInputDispatch.$current.withValue(refused) {
            try await executor.perform(step("refused")) { () async throws -> Bool in recorder.events.append("input"); throw NSError(domain: "input", code: 2) }
        }
        _ = try? await executor.perform(step("untracked")) { () async throws -> Bool in recorder.events.append("input"); throw NSError(domain: "input", code: 3) }
        print((recorder.events + log).joined(separator: ","))
    }
}
`);
  assert.equal(output.trim(), [
    "will:plain", "input", "did:true",
    "will:unsupported", "input", "did:false",
    "will:unknown", "input", "did:true",
    "will:refused", "input", "did:false",
    "will:untracked", "input", "did:false",
    "value:7"
  ].join(","));
});
