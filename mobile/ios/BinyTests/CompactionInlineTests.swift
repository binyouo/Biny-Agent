import XCTest
@testable import Biny

/// A mid-turn compaction's indicator is stored after the whole reply; it
/// now draws inside the reply where the kept tail starts (Discord: tangcuyu).
final class CompactionInlineTests: XCTestCase {
    private func message(_ id: String, role: String = "assistant", parts: String = "[]", _ meta: String = "{}") -> ChatMessage {
        ChatMessage(.parse(#"{"id":"\#(id)","threadId":"t1","message":{"role":"\#(role)","parts":\#(parts)},"metadata":\#(meta)}"#)!)!
    }

    private let parts = #"[{"type":"step-start"},{"type":"tool-Bash","toolCallId":"c1","state":"output-available"},{"type":"step-start"},{"type":"tool-Bash","toolCallId":"c2","state":"output-available"},{"type":"step-start"},{"type":"text","text":"Done."}]"#

    func testMidTurnCompactionDrawsInsideItsReply() {
        let reply = message("t1--r1", parts: parts, #"{"compactedPartsBefore":2}"#)
        let ind = message("t1--compaction-1", #"{"isCompactionIndicator":true,"liveTurnMessageId":"t1--r1"}"#)
        let placed = CompactionInline.place([message("t1--u1", role: "user"), reply, ind])
        XCTAssertEqual(placed.byReply["t1--r1"]?.id, ind.id)
        XCTAssertEqual(placed.inlined, [ind.id])
        XCTAssertEqual(CompactionInline.cut(reply), 2)
    }

    /// Kept the whole reply: no compactedPartsBefore, the seam opens the
    /// reply instead of a row under it (Discord: tangcuyu, 0.4.1412).
    func testCompactionThatKeptTheWholeReplyOpensIt() {
        let reply = message("t1--r1", parts: parts)
        let ind = message("t1--compaction-1", #"{"isCompactionIndicator":true,"liveTurnMessageId":"t1--r1"}"#)
        let placed = CompactionInline.place([message("t1--u1", role: "user"), reply, ind])
        XCTAssertEqual(placed.byReply["t1--r1"]?.id, ind.id)
        XCTAssertEqual(placed.inlined, [ind.id])
        XCTAssertEqual(CompactionInline.cut(reply), 0)
    }

    func testPreRequestIndicatorKeepsItsRow() {
        let reply = message("t1--r1", parts: parts)
        let pre = message("t1--compaction-0", #"{"isCompactionIndicator":true}"#)
        let gone = message("t1--compaction-1", #"{"isCompactionIndicator":true,"liveTurnMessageId":"t1--nope"}"#)
        let placed = CompactionInline.place([pre, reply, gone])
        XCTAssertTrue(placed.byReply.isEmpty)
        XCTAssertTrue(placed.inlined.isEmpty)
    }
}
