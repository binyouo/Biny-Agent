import XCTest
@testable import Biny

/// A herdr chat's recaps (/api/herdr/recap): what the chat reads from the
/// computer's answer, where each recap goes in what the chat draws, and
/// which answers it takes in.
@MainActor
final class HerdrRecapTests: XCTestCase {
    private func item(_ id: String, _ kind: String = "assistant") -> HerdrChatItem {
        HerdrChatItem(.object(["id": .string(id), "kind": .string(kind), "text": .string(id)]))!
    }

    private func recap(_ id: String, after: String, time: String? = nil) -> HerdrRecap {
        var j: [String: JSONValue] = ["id": .string(id), "text": .string("recap " + id), "after": .string(after)]
        if let time { j["time"] = .string(time) }
        return HerdrRecap(.object(j))!
    }

    private func answer(_ session: String, _ recaps: [HerdrRecap]) -> HTTPResponse {
        let j: JSONValue = ["session_id": .string(session), "made": true,
                            "recaps": .array(recaps.map { ["id": .string($0.id), "text": .string($0.text), "after": .string($0.after)] })]
        return HTTPResponse(status: 200, headers: [:], body: j.encoded())
    }

    func testReadsTheAnswer() throws {
        let j: JSONValue = [
            "session_id": "s1", "made": false, "reason": "recent",
            "recaps": [
                ["id": "r1", "text": "Fixed the build.", "time": "2026-12-09T08:00:00.123Z", "after": "m4"],
                ["id": "r2", "text": "Shipped.", "time": "2026-12-09T09:00:00Z", "after": "m9"],
                // Nothing to show, or nowhere to show it: left out.
                ["id": "r3", "text": "", "after": "m9"],
                ["id": "r4", "text": "No anchor."],
            ],
        ]
        let a = try XCTUnwrap(HerdrRecapAnswer(j))
        XCTAssertEqual(a.sessionID, "s1")
        XCTAssertFalse(a.made)
        XCTAssertEqual(a.reason, "recent")
        XCTAssertEqual(a.recaps.map(\.id), ["r1", "r2"])
        XCTAssertEqual(a.recaps[0].after, "m4")
        XCTAssertEqual(a.recaps[0].text, "Fixed the build.")
        XCTAssertNotNil(a.recaps[0].time)
        XCTAssertNotNil(a.recaps[1].time)
    }

    func testAnErrorIsNoAnswer() {
        XCTAssertNil(HerdrRecapAnswer(["error": "no model"]))
        XCTAssertNil(HerdrRecapAnswer(["recaps": []]))
        XCTAssertNil(HerdrRecapAnswer(nil))
    }

    func testGoesRightAfterItsItem() {
        let items = [item("u1", "user"), item("a1"), item("u2", "user"), item("a2")]
        let placed = AgentRecaps.placed([recap("r1", after: "a1")], among: items)
        let shown = AgentRecaps.merged(items, placed: placed)
        XCTAssertEqual(shown.map(\.id), ["u1", "a1", "recap:r1", "u2", "a2"])
        XCTAssertEqual(shown[2].kind, .recap)
        XCTAssertEqual(shown[2].text, "recap r1")
    }

    func testNothingWhereItsItemIsNotLoaded() {
        let items = [item("u2", "user"), item("a2")]
        let placed = AgentRecaps.placed([recap("r1", after: "a1")], among: items)
        XCTAssertTrue(placed.isEmpty)
        XCTAssertEqual(AgentRecaps.merged(items, placed: placed).map(\.id), ["u2", "a2"])
    }

    func testTheNewestOfOneItemsRecaps() {
        let items = [item("u1", "user"), item("a1")]
        // Oldest first, as the Mac lists them: the later one shows.
        var placed = AgentRecaps.placed([recap("r1", after: "a1"), recap("r2", after: "a1")], among: items)
        XCTAssertEqual(AgentRecaps.merged(items, placed: placed).map(\.id), ["u1", "a1", "recap:r2"])
        // Their times say otherwise: the newer by time.
        placed = AgentRecaps.placed([recap("r1", after: "a1", time: "2026-12-09T09:00:00Z"),
                                     recap("r2", after: "a1", time: "2026-12-09T08:00:00Z")], among: items)
        XCTAssertEqual(placed["a1"]?.id, "r1")
    }

    func testEachHalfOfTheChatTakesItsOwn() {
        let items = [item("u1", "user"), item("a1"), item("u2", "user"), item("a2")]
        let placed = AgentRecaps.placed([recap("r1", after: "a1"), recap("r2", after: "a2")], among: items)
        XCTAssertEqual(AgentRecaps.merged(items[..<2], placed: placed).map(\.id), ["u1", "a1", "recap:r1"])
        XCTAssertEqual(AgentRecaps.merged(items[2...], placed: placed).map(\.id), ["u2", "a2", "recap:r2"])
    }

    /// A recap row is never a turn: the rail marks only what was sent.
    func testNotATurnOnTheRail() {
        let items = [item("u1", "user"), item("a1")]
        let shown = AgentRecaps.merged(items, placed: AgentRecaps.placed([recap("r1", after: "a1")], among: items))
        XCTAssertEqual(AgentRail.marks(shown, sending: [], all: nil).map(\.id), AgentRail.marks(items, sending: [], all: nil).map(\.id))
    }

    #if DEBUG
    func testDropsAnotherSessionsAnswer() {
        let model = AgentChatModel(paneID: "p-recap-test")
        model.devSetSession("s1")
        model.devTakeRecaps(answer("s0", [recap("r0", after: "a1")]))
        XCTAssertTrue(model.recaps.isEmpty)
        model.devTakeRecaps(answer("s1", [recap("r1", after: "a1")]))
        XCTAssertEqual(model.recaps.map(\.id), ["r1"])
        // An error answer changes nothing.
        model.devTakeRecaps(HTTPResponse(status: 200, headers: [:], body: (["error": "failed"] as JSONValue).encoded()))
        XCTAssertEqual(model.recaps.map(\.id), ["r1"])
        XCTAssertTrue(model.recapSupported)
    }

    func testAnOlderComputerTurnsItOff() {
        let model = AgentChatModel(paneID: "p-recap-test-404")
        model.devTakeRecaps(HTTPResponse(status: 404, headers: [:], body: Data()))
        XCTAssertFalse(model.recapSupported)
        XCTAssertTrue(model.recaps.isEmpty)
    }
    #endif
}
