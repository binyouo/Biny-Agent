import UIKit
import XCTest
@testable import Biny

/// The agent chat's message rail: one mark per message the reader sent in
/// the whole session, not only in the pages read so far.
@MainActor
final class AgentRailMarksTests: XCTestCase {
    private func item(_ id: String, _ kind: String = "user", queued: Bool = false) -> HerdrChatItem {
        HerdrChatItem(.object(["id": .string(id), "kind": .string(kind), "text": .string("m \(id)"), "queued": .bool(queued)]))!
    }

    private func mark(_ id: String) -> TurnRailMark { TurnRailMark(id: id, text: "m \(id)") }

    private func ids(_ marks: [TurnRailMark]) -> [String] { marks.map(\.id) }

    func testTheWholeSessionIsListedThoughOnlyTheLastPageIsLoaded() {
        let loaded = [item("u4"), item("a4", "assistant"), item("u5"), item("a5", "assistant")]
        let all = ["u1", "u2", "u3", "u4", "u5"].map(mark)
        XCTAssertEqual(ids(AgentRail.marks(loaded, sending: [], all: all)), ["u1", "u2", "u3", "u4", "u5"])
    }

    func testAMessageTakenInMidTurnIsAMarkToo() {
        let loaded = [item("u1"), item("q1", queued: true), item("a1", "assistant")]
        XCTAssertEqual(ids(AgentRail.marks(loaded, sending: [])), ["u1", "q1"])
    }

    func testWhatTheListHasNotCaughtUpWithGoesWhereItIs() {
        let loaded = [item("u2"), item("u3"), item("a3", "assistant")]
        let sending = [HerdrChatItem(sending: "next", id: "sending-1")]
        let all = ["u1", "u2"].map(mark)
        XCTAssertEqual(ids(AgentRail.marks(loaded, sending: sending, all: all)), ["u1", "u2", "u3", "sending-1"])
    }

    func testOneMissingBetweenListedOnesStaysBetweenThem() {
        let loaded = [item("u2"), item("x"), item("u3")]
        let all = ["u1", "u2", "u3"].map(mark)
        XCTAssertEqual(ids(AgentRail.marks(loaded, sending: [], all: all)), ["u1", "u2", "x", "u3"])
    }

    func testAListThatSharesNothingWithTheChatIsLeftOut() {
        let loaded = [item("n1"), item("n2")]
        let all = ["o1", "o2", "o3"].map(mark)
        XCTAssertEqual(ids(AgentRail.marks(loaded, sending: [], all: all)), ["n1", "n2"])
    }

    func testWithoutTheListTheLoadedMessagesAreTheMarks() {
        let loaded = [item("u1"), item("a1", "assistant"), item("u2")]
        XCTAssertEqual(ids(AgentRail.marks(loaded, sending: [], all: nil)), ["u1", "u2"])
    }

    func testAboveTheFirstLoadedMessageTheOneBeforeItIsBeingRead() {
        let tracker = TurnRailTracker()
        let marks = ["u1", "u2", "u3", "u4"].map(mark)
        // Only u3 and u4 are laid out, both below the reading line.
        _ = tracker.report("u3", top: 500, marks: marks, viewport: 1000, atEnd: false)
        XCTAssertEqual(tracker.report("u4", top: 900, marks: marks, viewport: 1000, atEnd: false), 1)
        XCTAssertEqual(tracker.report("u3", top: 100, marks: marks, viewport: 1000, atEnd: false), 2)
    }

    /// A jump down the rail: the rows read before it leave the lazy stack
    /// and are forgotten, so the lit tick follows to the message jumped to
    /// (Discord: Been: it stayed on the one read before).
    func testRowsThatLeftTheStackDoNotHoldTheLitTick() {
        let tracker = TurnRailTracker()
        let marks = (1...8).map { mark("u\($0)") }
        _ = tracker.report("u2", top: -300, marks: marks, viewport: 1000, atEnd: false)
        XCTAssertEqual(tracker.report("u3", top: 200, marks: marks, viewport: 1000, atEnd: false), 2)
        _ = tracker.report("u4", top: 900, marks: marks, viewport: 1000, atEnd: false)
        // The jump to u7.
        _ = tracker.report("u6", top: -200, marks: marks, viewport: 1000, atEnd: false)
        _ = tracker.report("u7", top: 100, marks: marks, viewport: 1000, atEnd: false)
        for id in ["u2", "u3"] { _ = tracker.report(id, top: .nan, marks: marks, viewport: 1000, atEnd: false) }
        XCTAssertEqual(tracker.report("u4", top: .nan, marks: marks, viewport: 1000, atEnd: false), 6)
    }

    /// A weeks-long agy loop (X: @Orz_C): thousands of messages on the rail,
    /// the last few laid out. The lit tick is found from those rows, and a
    /// message sent since moves it on.
    func testALongRailFindsTheMessageFromTheRowsLaidOut() {
        let tracker = TurnRailTracker()
        var marks = (0..<6000).map { mark("u\($0)") }
        _ = tracker.report("u5997", top: -400, marks: marks, viewport: 1000, atEnd: false)
        _ = tracker.report("u5998", top: 150, marks: marks, viewport: 1000, atEnd: false)
        XCTAssertEqual(tracker.report("u5999", top: 700, marks: marks, viewport: 1000, atEnd: false), 5998)
        marks.append(mark("u6000"))
        _ = tracker.report("u5998", top: -300, marks: marks, viewport: 1000, atEnd: false)
        _ = tracker.report("u5999", top: 100, marks: marks, viewport: 1000, atEnd: false)
        XCTAssertEqual(tracker.report("u6000", top: 300, marks: marks, viewport: 1000, atEnd: false), 6000)
    }

    /// A long active turn whose opening user message is older than the loaded
    /// page (so zero user rows are laid out) lights the last tick, never tick 0.
    func testEmptyLaidOutAtEndOrInTailTurnLightsLastTick() {
        let tracker = TurnRailTracker()
        let marks = (0..<102).map { mark("u\($0)") }
        XCTAssertEqual(tracker.current(marks: marks, viewport: 515, atEnd: true), 101)
        XCTAssertEqual(tracker.current(marks: marks, viewport: 515, atEnd: false, firstLoadedId: nil), 101)
    }

    /// Scrolling inside a huge turn mid-history whose user row left the lazy
    /// stack keeps that turn lit, and tracks its new index when earlier turns
    /// from `/api/herdr/chat/turns` prepend asynchronously.
    func testEmptyLaidOutMidHistoryKeepsLastKnownTurnAcrossTurnsLoad() {
        let tracker = TurnRailTracker()
        let initial = [mark("u98"), mark("u99")]
        XCTAssertEqual(tracker.report("u99", top: -120, marks: initial, viewport: 600, atEnd: false), 1)
        // u99 leaves the lazy stack while reading its long reply.
        XCTAssertEqual(tracker.report("u99", top: .nan, marks: initial, viewport: 600, atEnd: false), 1)
        // Server returns all 102 turns: u99 resolves to index 99, not 0 or 1.
        let full = (0..<102).map { mark("u\($0)") }
        XCTAssertEqual(tracker.current(marks: full, viewport: 600, atEnd: false, firstLoadedId: "u98"), 99)
    }

    /// Above the first loaded user row with nothing laid out yet lights the
    /// turn right before it, not tick 0.
    func testEmptyLaidOutAboveFirstLoadedUsesFirstLoadedPredecessor() {
        let tracker = TurnRailTracker()
        let marks = (0..<102).map { mark("u\($0)") }
        XCTAssertEqual(tracker.current(marks: marks, viewport: 600, atEnd: false, firstLoadedId: "u80"), 79)
    }

    /// Beside an iPhone Duo's vertical bar, the trailing hit gutter extends up
    /// to `trailingGutterReach` in empty gaps and clamps 2pt short of a bar button.
    func testTrailingAllowanceStopsBeforeVisibleBarButtons() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 466, height: 678))
        let btn = UIButton(frame: CGRect(x: 394, y: 240, width: 44, height: 44))
        window.addSubview(btn)
        // Beside the button (x=394): stops 2pt short (392 - 382 = 10pt).
        XCTAssertEqual(TurnRailGrip.trailingAllowance(anchorMaxX: 382, atWindowY: 260, in: window), 10, accuracy: 0.01)
        // In open margin above the button: reaches full trailingGutterReach (12pt).
        XCTAssertEqual(TurnRailGrip.trailingAllowance(anchorMaxX: 382, atWindowY: 140, in: window), TurnRailGrip.trailingGutterReach, accuracy: 0.01)
        // Button overlapping anchorMaxX never returns a negative allowance.
        let close = UIButton(frame: CGRect(x: 383, y: 400, width: 44, height: 44))
        window.addSubview(close)
        XCTAssertEqual(TurnRailGrip.trailingAllowance(anchorMaxX: 382, atWindowY: 420, in: window), 0, accuracy: 0.01)
    }
}

/// Seeking an earlier turn in a 3,000+ item session loads 400-item pages in
/// one commit (reaching past the old 40 * 60 = 2,400 item cap) and survives an
/// overlapping page with zero fresh items whose `start` still advances.
@MainActor
final class AgentRailSeekTests: XCTestCase {
    private final class PagedBackend: Backend, @unchecked Sendable {
        let total: Int
        let overlapAt: Int?
        var requestedLimits: [Int] = []
        init(total: Int, overlapAt: Int? = nil) {
            self.total = total
            self.overlapAt = overlapAt
        }
        var displayName: String { "paged" }
        var isEncrypted: Bool { true }
        private static func item(_ i: Int) -> JSONValue {
            .object(["id": .string("m\(i)"), "kind": .string(i % 25 == 0 ? "user" : "tool"), "text": .string("turn \(i)")])
        }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse {
            let q = URLComponents(string: path)?.queryItems ?? []
            let limit = max(1, min(q.first { $0.name == "limit" }?.value.flatMap(Int.init) ?? 60, 400))
            requestedLimits.append(limit)
            let before = q.first { $0.name == "before" }?.value.flatMap(Int.init) ?? total
            let end = min(before, total)
            if let overlapAt, end == overlapAt {
                // Advances cursor by 20 while returning only already-loaded ids.
                let start = max(0, end - 20)
                let dup = (end..<min(total, end + 5)).map(Self.item)
                let body = JSONValue.object(["page": .object(["items": .array(dup), "start": .number(Double(start)), "end": .number(Double(end))])]).encoded()
                return HTTPResponse(status: 200, headers: [:], body: body)
            }
            let start = max(0, end - limit)
            let body = JSONValue.object(["page": .object(["items": .array((start..<end).map(Self.item)), "start": .number(Double(start)), "end": .number(Double(end))])]).encoded()
            return HTTPResponse(status: 200, headers: [:], body: body)
        }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) {
            throw RelayError.notConnected
        }
        func socket(path: String) async throws -> any BackendSocket {
            throw URLError(.cannotConnectToHost)
        }
        func shutdown() async {}
    }

    func testLoadUntilReachesPastOld2400ItemCapWithLargePagesAndOverlap() async {
        let total = 3200
        let backend = PagedBackend(total: total, overlapAt: total - 60)
        let model = AgentChatModel(paneID: "p-long")
        await model.loadOlder(backend) // no-op when start == 0
        // Seed initial tail (last 60 items).
        let seed: JSONValue = .object([
            "start": .number(Double(total - 60)),
            "end": .number(Double(total)),
            "items": .array(((total - 60)..<total).map {
                .object(["id": .string("m\($0)"), "kind": .string($0 % 25 == 0 ? "user" : "tool"), "text": .string("turn \($0)")])
            }),
        ])
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        try? seed.encoded().write(to: dir.appendingPathComponent(AgentCache.chatFile("p-long")))
        let cache = AgentCache(dir: dir)
        let seeded = AgentChatModel(paneID: "p-long", cache: cache)
        XCTAssertTrue(seeded.hasOlder)
        XCTAssertFalse(seeded.has("m0"))
        let ok = await seeded.loadUntil("m0", backend: backend)
        XCTAssertTrue(ok)
        XCTAssertTrue(seeded.has("m0"))
        XCTAssertEqual(seeded.items.first?.id, "m0")
        XCTAssertEqual(seeded.items.last?.id, "m\(total - 1)")
        XCTAssertTrue(backend.requestedLimits.allSatisfy { $0 == AgentChatModel.seekPageLimit })
        // 1 overlap + 8 pages of 400 (instead of 53 pages of 60).
        XCTAssertLessThanOrEqual(backend.requestedLimits.count, 10)
    }

    /// Over a keyboard the resting page of ticks is as long as the area,
    /// so the lit one at its end is on screen.
    func testTheRestingTicksFitTheAreaOverAKeyboard() {
        XCTAssertEqual(TurnRail.restingTicks(fitting: 700), TurnRail.restTicks)
        for height in stride(from: 80.0, through: 320.0, by: 20.0) {
            let ticks = TurnRail.restingTicks(fitting: height)
            XCTAssertLessThanOrEqual(CGFloat(ticks - 1) * 15, height, "\(ticks) ticks in \(height) pt")
        }
        XCTAssertEqual(TurnRail.restingTicks(fitting: 0), TurnRail.restTicks)
    }
}
