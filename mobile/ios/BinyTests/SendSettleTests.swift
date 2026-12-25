import XCTest
@testable import Biny

/// A send the Mac has not echoed is sent again only when a snapshot proves
/// it lost; a sent message leaves the composer for good (Discord: pseudoyu,
/// one photo message reached the Mac twice in 2 s and stayed in the field).
final class SendSettleTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_000_000)

    func testSnapshotFromBeforeTheMacCouldStoreItProvesNothing() {
        // The resync a foreground's reconnect starts, answered 1 s after the
        // send: the frame went out on the old link, which then dropped.
        let r = SendSettle.decide(writtenAt: t0, requestedAt: t0.addingTimeInterval(1), now: t0.addingTimeInterval(1.5), linkUp: false, checks: 0)
        XCTAssertEqual(r, .recheck(after: 3.5), "looked at again once the Mac has had time, not resent")
        // Requested before the frame was even written.
        XCTAssertEqual(SendSettle.decide(writtenAt: t0, requestedAt: t0.addingTimeInterval(-2), now: t0.addingTimeInterval(1), linkUp: true, checks: 0), .keep)
    }

    func testAFrameOnALinkThatStayedUpIsNeverResent() {
        let late = t0.addingTimeInterval(16)
        XCTAssertEqual(SendSettle.decide(writtenAt: t0, requestedAt: late, now: late, linkUp: true, checks: 0), .recheck(after: SendSettle.watch))
        XCTAssertEqual(SendSettle.decide(writtenAt: t0, requestedAt: late, now: late, linkUp: true, checks: SendSettle.maxChecks - 1), .stopWatching)
    }

    func testALinkThatDroppedAndALateSnapshotResend() {
        let late = t0.addingTimeInterval(SendSettle.grace)
        XCTAssertEqual(SendSettle.decide(writtenAt: t0, requestedAt: late, now: late, linkUp: false, checks: 0), .resend)
    }

    func testSocketCarriesOnlyTheSessionAFrameWentOutOn() async {
        let socket = ThreadSocket(backend: NoBackend())
        let carried = await socket.carries(0)
        XCTAssertFalse(carried, "no socket up: nothing is carried")
    }

    // MARK: composer

    func testTheSentWordsComingBackLateAreDropped() {
        let echo = SentEcho(text: "看看这张图", at: t0)
        XCTAssertEqual(echo.judge("", now: t0), .ignore, "the send's own clear keeps it armed")
        // Two seconds on, past the old 1.5 s window.
        XCTAssertEqual(echo.judge("看看这张图", now: t0.addingTimeInterval(2)), .drop)
        XCTAssertEqual(echo.judge(" 看看这张图\n", now: t0.addingTimeInterval(5)), .drop)
    }

    func testTypingDisarmsIt() {
        let echo = SentEcho(text: "ok", at: t0)
        XCTAssertEqual(echo.judge("o", now: t0.addingTimeInterval(3)), .disarm)
        XCTAssertEqual(echo.judge("ok", now: t0.addingTimeInterval(SentEcho.window + 1)), .disarm, "bounded")
    }

    func testClearingTheDraftOnSendLeavesNothingToRestore() {
        let d = UserDefaults(suiteName: "SendSettleTests-\(UUID().uuidString)")!
        ComposerDrafts.save("t1", "hello", mac: "m", defaults: d)
        XCTAssertEqual(ComposerDrafts.load("t1", mac: "m", defaults: d), "hello")
        ComposerDrafts.save("t1", "", mac: "m", defaults: d)
        XCTAssertNil(ComposerDrafts.load("t1", mac: "m", defaults: d))
    }

    private final class NoBackend: Backend, @unchecked Sendable {
        var displayName: String { "none" }
        var isEncrypted: Bool { true }
        func request(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> HTTPResponse { throw RelayError.notConnected }
        func stream(_ method: String, _ path: String, headers: [String: String], body: Data?) async throws -> (RelayResponseHead, AsyncThrowingStream<Data, Error>) { throw RelayError.notConnected }
        func socket(path: String) async throws -> any BackendSocket { throw RelayError.notConnected }
        func shutdown() async {}
    }
}
