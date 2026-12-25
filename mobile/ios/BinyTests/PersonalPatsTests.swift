import XCTest
@testable import Biny

/// "你拍了拍 Biny" lines: each pat sits above the first message after it,
/// or at the end when nothing has come after it yet (Discord: Alex).
final class PersonalPatsTests: XCTestCase {
    private let base = 1_800_000_000.0
    private func at(_ id: String, _ minutes: Double) -> ChatMessage {
        let iso = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: base + minutes * 60))
        return ChatMessage(.object([
            "id": .string(id), "createdAt": .string(iso), "metadata": .object([:]),
            "message": .object(["role": .string("assistant"), "parts": [["type": "text", "text": "hi"]]]),
        ]))!
    }
    private func pat(_ minutes: Double) -> Date { Date(timeIntervalSince1970: base + minutes * 60) }

    func testAPatGoesAboveTheMessageAfterIt() {
        let p = PersonalPats.placed([at("a", 0), at("b", 10)], pats: [pat(5)])
        XCTAssertEqual(p.above, ["b": [pat(5)]])
        XCTAssertEqual(p.tail, [])
    }

    func testAPatAfterTheLastMessageGoesAtTheEnd() {
        let p = PersonalPats.placed([at("a", 0), at("b", 10)], pats: [pat(12), pat(11)])
        XCTAssertTrue(p.above.isEmpty)
        XCTAssertEqual(p.tail, [pat(11), pat(12)])
    }

    func testAPatBeforeTheLoadedPageIsLeftOut() {
        let p = PersonalPats.placed([at("a", 0)], pats: [pat(-5)])
        XCTAssertTrue(p.above.isEmpty)
        XCTAssertEqual(p.tail, [])
    }

    func testNoMessagesYetPutsThePatAtTheEnd() {
        let p = PersonalPats.placed([], pats: [pat(1)])
        XCTAssertEqual(p.tail, [pat(1)])
    }

    func testPatsFromAnotherDeviceJoinThisPhonesOnce() {
        // The Mac's copy of this phone's pat is a few ms off; another
        // phone's pat in between is added, in order.
        let mine = [pat(1), pat(5)]
        let theirs = [pat(1).addingTimeInterval(0.4), pat(3)]
        XCTAssertEqual(PersonalPats.joined(mine, theirs), [pat(1), pat(3), pat(5)])
        XCTAssertEqual(PersonalPats.joined([], theirs), [pat(1).addingTimeInterval(0.4), pat(3)])
    }
}
