import XCTest
@testable import Biny

/// The lead and swarm polls (LeadModel, SwarmModel): a quiet chat is read
/// less often, a kick wakes the loop at once (X: @Neil5173, a phone that got
/// hot on a chat left open).
@MainActor
final class PollBackoffTests: XCTestCase {
    func testQuietAnswersStretchTheWaitUpToTheCap() {
        var b = PollBackoff(base: 2, cap: 8)
        let waits = (0..<8).map { _ in b.next(changed: false) }
        XCTAssertEqual(waits[0], 2)
        XCTAssertEqual(waits[1], 2)
        XCTAssertEqual(waits[2], 3)
        XCTAssertEqual(waits[3], 4.5)
        XCTAssertEqual(waits.last, 8)
        XCTAssertEqual(waits, waits.sorted())
    }

    func testAChangeStartsItOver() {
        var b = PollBackoff(base: 2, cap: 8)
        for _ in 0..<6 { _ = b.next(changed: false) }
        XCTAssertEqual(b.next(changed: true), 2)
        for _ in 0..<6 { _ = b.next(changed: false) }
        b.reset()
        XCTAssertEqual(b.next(changed: false), 2)
    }

    func testAKickEndsTheNapAtOnce() async {
        let nap = PollNap()
        let start = Date()
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(50))
            nap.kick()
        }
        let kicked = await nap.sleep(30)
        XCTAssertTrue(kicked)
        XCTAssertLessThan(Date().timeIntervalSince(start), 5)
        // Used up: the next nap runs its course.
        let again = await nap.sleep(0.05)
        XCTAssertFalse(again)
    }

    func testAKickBeforeTheNapSkipsIt() async {
        let nap = PollNap()
        nap.kick()
        let start = Date()
        let kicked = await nap.sleep(30)
        XCTAssertTrue(kicked)
        XCTAssertLessThan(Date().timeIntervalSince(start), 1)
    }
}
