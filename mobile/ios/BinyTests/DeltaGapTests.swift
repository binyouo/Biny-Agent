import XCTest
@testable import Biny

/// A delta lost while the socket was down left every later one waiting
/// behind the gap: the Thought stopped at its first token and the tool rows
/// spun for the rest of the turn. A fetched snapshot now steps over it.
final class DeltaGapTests: XCTestCase {
    private func delta(_ seq: Int, _ text: String) -> MessageDelta {
        MessageDelta(.parse(#"{"type":"text_append","seq":\#(seq),"partIndex":0,"text":"\#(text)"}"#)!)!
    }

    private func message(_ reasoning: String) -> ChatMessage {
        ChatMessage(.parse(#"{"id":"m1","threadId":"t1","message":{"role":"assistant","parts":[{"type":"reasoning","text":"\#(reasoning)","state":"streaming"}]}}"#)!)!
    }

    func testFetchedSnapshotStepsOverALostDelta() {
        var acc = DeltaAccumulator(message: message("Let"))
        XCTAssertTrue(acc.apply([delta(1, " me")]))
        // seq 2 never arrives.
        for s in 3...22 { _ = acc.apply([delta(s, " x")]) }
        XCTAssertEqual(acc.message.parts[0].text, "Let me")
        XCTAssertTrue(acc.isStalled)

        acc.reconcile(snapshot: message("Let me think x x"), authoritative: true)
        XCTAssertFalse(acc.isStalled)
        XCTAssertTrue(acc.apply([delta(23, " more")]))
        XCTAssertEqual(acc.message.parts[0].text, "Let me think x x more")
    }

    func testShortReorderingIsNotAStall() {
        var acc = DeltaAccumulator(message: message(""))
        _ = acc.apply([delta(1, "a")])
        _ = acc.apply([delta(3, "c")])
        XCTAssertFalse(acc.isStalled)
        _ = acc.apply([delta(2, "b")])
        XCTAssertEqual(acc.message.parts[0].text, "abc")
    }

    private func reading(_ state: String) -> ChatMessage {
        ChatMessage(.parse(#"{"id":"m1","threadId":"t1","message":{"role":"assistant","parts":[{"type":"text","text":"Looking","state":"done"},{"type":"tool-Read","toolCallId":"c1","state":"\#(state)","input":{"file_path":"a.rs"}}]}}"#)!)!
    }

    private func finished(_ seq: Int) -> MessageDelta {
        MessageDelta(.parse(#"{"type":"tool_output_set","seq":\#(seq),"partIndex":1,"state":"output-available","output":"ok"}"#)!)!
    }

    /// Discord (tangcuyu): Read rows stayed on "Reading" for the rest of the turn.
    func testALaggingSnapshotDoesNotPutAFinishedToolBackToRunning() {
        var acc = DeltaAccumulator(message: reading("input-available"))
        XCTAssertTrue(acc.apply([delta(1, "!")]))
        XCTAssertTrue(acc.apply([finished(2)]))
        XCTAssertEqual(acc.message.parts[1].state, "output-available")
        // message_updated carries the database copy, written a beat behind.
        acc.reconcile(snapshot: reading("input-available"), authoritative: false)
        XCTAssertEqual(acc.message.parts[1].state, "output-available")
        acc.reconcile(snapshot: reading("input-available"), authoritative: true)
        XCTAssertEqual(acc.message.parts[1].state, "output-available")
    }

    func testAGapResyncKeepsAResultTheSnapshotHasNotCaughtUpTo() {
        var acc = DeltaAccumulator(message: reading("input-available"))
        _ = acc.apply([delta(1, "!")])
        // seq 2 is lost; the tool finishes after it.
        _ = acc.apply([finished(3)])
        for s in 4...22 { _ = acc.apply([delta(s, "")]) }
        XCTAssertEqual(acc.message.parts[1].state, "input-available")
        XCTAssertTrue(acc.isStalled)
        acc.reconcile(snapshot: reading("input-available"), authoritative: true)
        XCTAssertEqual(acc.message.parts[1].state, "output-available")
        XCTAssertFalse(acc.isStalled)
    }

    /// Discord (Asty): message_added was lost, so only deltas came; the fetched row is the base.
    func testARowFetchedAfterAMissedAddContinuesTheStream() {
        let early = (1...20).map { delta($0, " x") }
        var acc = DeltaAccumulator(message: message("Let me"))
        acc.adopt(early, row: message("Let me x x"))
        XCTAssertFalse(acc.isStalled)
        XCTAssertEqual(acc.message.parts[0].text, "Let me x x")
        XCTAssertFalse(acc.apply([delta(20, " dup")]))
        XCTAssertTrue(acc.apply([delta(21, " more")]))
        XCTAssertEqual(acc.message.parts[0].text, "Let me x x more")
    }

    /// Discord (tangcuyu): tool_output_set and snapshot reconciliation must keep
    /// asyncAgentLaunched and parentToolCallId so ACP background subagents stay running.
    func testToolOutputSetAndReconcilePreserveACPFlags() {
        let initial = ChatMessage(.parse(#"{"id":"m1","threadId":"t1","message":{"role":"assistant","parts":[{"type":"tool-Task","toolCallId":"c1","state":"input-available","input":{"description":"Explore"}}]}}"#)!)!
        var acc = DeltaAccumulator(message: initial)
        let launchDelta = MessageDelta(.parse(#"{"type":"tool_output_set","seq":1,"partIndex":0,"state":"output-available","output":"Async agent launched.","asyncAgentLaunched":true,"parentToolCallId":"root-1"}"#)!)!
        XCTAssertTrue(acc.apply([launchDelta]))
        XCTAssertEqual(acc.message.parts[0].raw["asyncAgentLaunched"]?.bool, true)
        XCTAssertEqual(acc.message.parts[0].raw["parentToolCallId"]?.string, "root-1")
        XCTAssertTrue(SubagentCall(part: acc.message.parts[0]).isAsyncLaunch)

        // A lagging snapshot without the flags must not strip them.
        let lagging = ChatMessage(.parse(#"{"id":"m1","threadId":"t1","message":{"role":"assistant","parts":[{"type":"tool-Task","toolCallId":"c1","state":"output-available","input":{"description":"Explore"},"output":"Async agent launched."}]}}"#)!)!
        acc.reconcile(snapshot: lagging, authoritative: true)
        XCTAssertEqual(acc.message.parts[0].raw["asyncAgentLaunched"]?.bool, true)
        XCTAssertEqual(acc.message.parts[0].raw["parentToolCallId"]?.string, "root-1")
    }
}
