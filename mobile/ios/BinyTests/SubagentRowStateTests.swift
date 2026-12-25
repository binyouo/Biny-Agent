import XCTest
@testable import Biny

/// A background agent's Task call returns at once saying "running" and
/// keeps saying it; the list asks the task registry instead of spinning.
final class SubagentRowStateTests: XCTestCase {
    private func json(_ s: String) -> JSONValue { JSONValue.parse(s)! }
    private func call(_ state: String, _ output: String, error: String? = nil) -> SubagentCall {
        let err = error.map { #","errorText":"\#($0)""# } ?? ""
        return SubagentCall(part: Part(json(#"{"type":"tool-Task","toolCallId":"c1","state":"\#(state)","input":{"description":"d"},"output":\#(output)\#(err)}"#)))
    }
    private func task(_ status: String) -> SubagentTaskStatus { SubagentTaskStatus(json(#"{"status":"\#(status)"}"#))! }

    private var background: SubagentCall { call("output-available", #"{"status":"running","taskId":"t1"}"#) }

    func testAFinishedBackgroundAgentStopsSpinning() {
        XCTAssertEqual(background.rowState(generating: false, task: task("completed"), gone: false), .done)
        XCTAssertEqual(background.rowState(generating: true, task: task("failed"), gone: false), .failed)
        XCTAssertEqual(background.rowState(generating: false, task: task("cancelled"), gone: false), .stopped)
    }

    func testABackgroundAgentRunsUntilTheRegistrySaysOtherwise() {
        XCTAssertEqual(background.rowState(generating: false, task: nil, gone: false), .running)
        XCTAssertEqual(background.rowState(generating: false, task: task("running"), gone: false), .running)
        XCTAssertEqual(background.rowState(generating: false, task: nil, gone: true), .stopped)
    }

    func testForegroundCallsKeepTheirOwnState() {
        XCTAssertEqual(call("output-available", #"{"result":"ok"}"#).rowState(generating: true, task: nil, gone: false), .done)
        XCTAssertEqual(call("input-available", "null").rowState(generating: true, task: nil, gone: false), .running)
        XCTAssertEqual(call("input-available", "null").rowState(generating: false, task: nil, gone: false), .stopped)
        XCTAssertEqual(call("output-error", "null", error: "Interrupted (app restarted)").rowState(generating: false, task: nil, gone: false), .interrupted)
    }

    /// The Task call answers fine while its agent failed (Discord: watsonldac).
    func testAFailedAgentIsNotDone() {
        let failed = call("output-available", #"{"status":"failed","taskId":"t1","error":"no model"}"#)
        XCTAssertEqual(failed.rowState(generating: false, task: nil, gone: false), .failed)
        XCTAssertEqual(failed.rowState(generating: true, task: nil, gone: false), .failed)
        let stopped = call("output-available", #"{"status":"failed","taskId":"t1","error":"Generation stopped"}"#)
        XCTAssertEqual(stopped.rowState(generating: false, task: nil, gone: false), .stopped)
    }

    func testOnlyUnsettledBackgroundAgentsArePolled() {
        let other = call("output-available", #"{"status":"running","task_id":"t2"}"#)
        let calls = [background, call("output-available", #"{"result":"ok"}"#), other, background]
        XCTAssertEqual(subagentTasksToPoll(calls, tasks: [:], gone: []), ["t1", "t2"])
        XCTAssertEqual(subagentTasksToPoll(calls, tasks: ["t1": task("completed")], gone: []), ["t2"])
        XCTAssertEqual(subagentTasksToPoll(calls, tasks: ["t1": task("running")], gone: ["t2"]), ["t1"])
    }

    func testStoppedAndInterruptedCallsCanResume() {
        let stoppedByErrorText = call("output-error", "null", error: "Generation stopped")
        XCTAssertTrue(stoppedByErrorText.stopped)
        XCTAssertFalse(stoppedByErrorText.interrupted)
        XCTAssertTrue(stoppedByErrorText.canResume)

        let stoppedByOutput = call("output-available", #"{"error":"Generation stopped","taskId":"t1"}"#)
        XCTAssertTrue(stoppedByOutput.stopped)
        XCTAssertTrue(stoppedByOutput.canResume)

        let restarted = call("output-error", "null", error: "Interrupted (app restarted)")
        XCTAssertTrue(restarted.interrupted)
        XCTAssertTrue(restarted.canResume)

        let normalError = call("output-error", "null", error: "network timeout")
        XCTAssertFalse(normalError.canResume)
    }

    func testAsyncLaunchAndInitialRunningAvoidPrematureDone() {
        let asyncFlag = SubagentCall(part: Part(json(#"{"type":"tool-Task","toolCallId":"c2","state":"output-available","asyncAgentLaunched":true,"input":{"description":"d"},"output":"launched"}"#)))
        XCTAssertTrue(asyncFlag.isAsyncLaunch)
        XCTAssertEqual(asyncFlag.rowState(generating: true, task: nil, gone: false), .running)
        XCTAssertEqual(asyncFlag.rowState(generating: false, task: nil, gone: false), .done)
        XCTAssertTrue(asyncFlag.initialRunning(generating: true))
        XCTAssertFalse(asyncFlag.initialRunning(generating: false))

        let asyncText = call("output-available", #"[{"type":"text","text":"Async agent launched successfully."}]"#)
        XCTAssertTrue(asyncText.isAsyncLaunch)
        XCTAssertEqual(asyncText.rowState(generating: true, task: nil, gone: false), .running)

        let asyncStatus = call("output-available", #"{"status":"async_launched","agentId":"a1"}"#)
        XCTAssertTrue(asyncStatus.isBackground)
        XCTAssertTrue(asyncStatus.isAsyncLaunch)
        XCTAssertEqual(asyncStatus.rowState(generating: true, task: nil, gone: false), .running)
        XCTAssertEqual(asyncStatus.rowState(generating: false, task: nil, gone: false), .done)
        XCTAssertEqual(subagentTasksToPoll([asyncStatus], tasks: [:], gone: []), [])

        // Native background task with taskId is immediately running before model poll settles.
        XCTAssertTrue(background.initialRunning(generating: false))
        XCTAssertTrue(background.isActiveInTurn)

        // Completed output containing "Async agent launched" text is NOT treated as async launch.
        let done = call("output-available", #"{"status":"completed","result":"Async agent launched successfully."}"#)
        XCTAssertFalse(done.isAsyncLaunch)
        XCTAssertEqual(done.rowState(generating: true, task: nil, gone: false), .done)
    }
}
