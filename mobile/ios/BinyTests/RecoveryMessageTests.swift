import XCTest
@testable import Biny

/// Startup recovery's injected turn is recognised by its mark, its source,
/// or (rows from before either) its envelope, and a run of them is one chip.
final class RecoveryMessageTests: XCTestCase {
    private let envelope = #"[System: The app was restarted while you were in the middle of a task. Your previous generation was interrupted.\nLast tools: Bash: {\"command\":\"cd ~/workspace && go test ./...\"}\nPlease review what you were doing and continue where you left off.]"#

    private func row(_ id: String, role: String = "user", meta: String = "{}", text: String) -> ChatMessage {
        ChatMessage(.parse(#"{"id":"\#(id)","threadId":"t","message":{"role":"\#(role)","parts":[{"type":"text","text":"\#(text)"}]},"metadata":\#(meta)}"#)!)!
    }

    func testRecognisedByMarkSourceAndHistoricalEnvelope() {
        XCTAssertTrue(row("a", meta: #"{"isRecoveryInjected":true,"source":"recovery"}"#, text: envelope).isRecoveryInjected)
        XCTAssertTrue(row("b", meta: #"{"source":"recovery","automated":true}"#, text: "anything").isRecoveryInjected)
        XCTAssertTrue(row("c", text: envelope).isRecoveryInjected, "old rows carry no metadata: the envelope identifies them")
        XCTAssertTrue(row("d", text: "[System: The app was restarted mid-task. 1 interrupted subagent(s) were resumed]").isRecoveryInjected)
    }

    func testNeverTheUserOrTheAssistant() {
        XCTAssertFalse(row("e", text: "hello").isRecoveryInjected)
        XCTAssertFalse(row("f", text: "why did I see [System: The app was restarted mid-task").isRecoveryInjected)
        XCTAssertFalse(row("g", role: "assistant", meta: #"{"source":"recovery"}"#, text: envelope).isRecoveryInjected)
    }

    func testARunOfRecoveriesIsOneChip() {
        let msgs = [row("u", text: "run the tests"), row("r1", meta: #"{"isRecoveryInjected":true}"#, text: envelope), row("r2", text: envelope), row("a", role: "assistant", text: "done"), row("r3", text: envelope)]
        XCTAssertEqual(RecoveryMessage.repeats(msgs), ["r2"])
    }
}
