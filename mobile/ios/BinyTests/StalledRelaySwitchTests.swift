import XCTest
@testable import Biny

/// With a direct road in hand, a relay that has gone silent while requests
/// wait on it is switched off at once instead of waited out as "busy".
final class StalledRelaySwitchTests: XCTestCase {
    private let t0 = ContinuousClock.now

    func testSilentRelayCountsAsStalledAfterTheWindow() {
        let quiet = t0 - .seconds(3)
        XCTAssertFalse(RelayTunnel.relayStalled(lastProgress: quiet, waitStarted: t0, now: t0 + .seconds(2)))
        XCTAssertTrue(RelayTunnel.relayStalled(lastProgress: quiet, waitStarted: t0, now: t0 + RelayTunnel.stalledRelaySwitchAfter))
    }

    func testRelayStillSendingIsBusyNotStalled() {
        XCTAssertFalse(RelayTunnel.relayStalled(lastProgress: t0 + .seconds(5), waitStarted: t0, now: t0 + .seconds(14)))
        XCTAssertFalse(RelayTunnel.relayStalled(lastProgress: t0, waitStarted: t0, now: t0 + .seconds(14)))
    }

    func testStallWindowIsShorterThanTheSwitchWait() {
        XCTAssertLessThan(RelayTunnel.stalledRelaySwitchAfter, RelayTunnel.lanSwitchWait)
    }
}
