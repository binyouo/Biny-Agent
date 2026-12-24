import XCTest
@testable import Biny

/// The tunnel's dial must always come back, and a stalled first attempt
/// must not hold the connect while a second one would go through.
final class HedgedDialTests: XCTestCase {
    private struct Refused: Error {}

    /// Never returns, even when cancelled: a handshake whose receive()
    /// URLSession never ends.
    private static func hang() async -> Int {
        await withUnsafeContinuation { (_: UnsafeContinuation<Int, Never>) in }
    }

    private final class Box: @unchecked Sendable {
        private let lock = NSLock()
        private var items: [Int] = []
        func add(_ n: Int) { lock.withLock { items.append(n) } }
        var all: [Int] { lock.withLock { items } }
    }

    func testAnAttemptThatNeverReturnsStillSettlesAtTheDeadline() async {
        let started = ContinuousClock.now
        do {
            _ = try await HedgedDial.run(attempts: 1, stagger: .seconds(4), deadline: .milliseconds(300)) { _ in
                await Self.hang()
            }
            XCTFail("expected a timeout")
        } catch {
            XCTAssertTrue(error is HedgedDial.Timeout, "\(error)")
        }
        XCTAssertLessThan(ContinuousClock.now - started, .seconds(2))
    }

    func testAStalledFirstAttemptLosesToASecondOne() async throws {
        let discarded = Box()
        let started = ContinuousClock.now
        let winner = try await HedgedDial.run(
            attempts: 2, stagger: .milliseconds(100), deadline: .seconds(5),
            discard: { discarded.add($0) }
        ) { n in
            if n == 0 { return await Self.hang() }
            return n
        }
        XCTAssertEqual(winner, 1)
        XCTAssertLessThan(ContinuousClock.now - started, .seconds(2))
    }

    func testALateSuccessIsDiscarded() async throws {
        let discarded = Box()
        let winner = try await HedgedDial.run(
            attempts: 2, stagger: .milliseconds(50), deadline: .seconds(5),
            discard: { discarded.add($0) }
        ) { n in
            if n == 0 {
                // Ignores cancellation, then succeeds after the winner.
                let until = ContinuousClock.now + .milliseconds(400)
                while ContinuousClock.now < until { try? await Task.sleep(for: .milliseconds(20)) }
                return 0
            }
            return n
        }
        XCTAssertEqual(winner, 1)
        try await Task.sleep(for: .milliseconds(600))
        XCTAssertEqual(discarded.all, [0])
    }

    func testAFastFailureComesBackWithoutWaitingForTheStagger() async {
        let launched = Box()
        let started = ContinuousClock.now
        do {
            _ = try await HedgedDial.run(
                attempts: 2, stagger: .seconds(3), deadline: .seconds(10),
                onLaunch: { launched.add($0) }
            ) { _ -> Int in throw Refused() }
            XCTFail("expected the attempt's error")
        } catch {
            XCTAssertTrue(error is Refused, "\(error)")
        }
        XCTAssertLessThan(ContinuousClock.now - started, .seconds(1))
        XCTAssertEqual(launched.all, [0])
    }

    func testAFailedAttemptWaitsForTheOneStillRunning() async throws {
        let winner = try await HedgedDial.run(attempts: 2, stagger: .milliseconds(50), deadline: .seconds(5)) { n in
            if n == 0 {
                try await Task.sleep(for: .milliseconds(150))
                throw Refused()
            }
            try await Task.sleep(for: .milliseconds(300))
            return n
        }
        XCTAssertEqual(winner, 1)
    }

    /// Detached and outside the async test: Swift 6.2 can't check an inline `Task` here.
    private static func startHangingDial() -> Task<Int, Error> {
        Task.detached {
            try await HedgedDial.run(attempts: 2, stagger: .milliseconds(50), deadline: .seconds(30)) { _ in
                await hang()
            }
        }
    }

    func testCancellingTheCallerReturnsAtOnce() async {
        let started = ContinuousClock.now
        let dial = Self.startHangingDial()
        try? await Task.sleep(for: .milliseconds(200))
        dial.cancel()
        do {
            _ = try await dial.value
            XCTFail("expected cancellation")
        } catch {
            XCTAssertTrue(error is CancellationError, "\(error)")
        }
        XCTAssertLessThan(ContinuousClock.now - started, .seconds(2))
    }

    func testRelayDialHedgesBeforeItsHandshakeTimeout() {
        XCTAssertGreaterThan(RelayTunnel.relayDialAttempts, 1)
        XCTAssertLessThan(RelayTunnel.relayHedgeDelay, RelayTunnel.relayHandshakeTimeout)
    }
}
