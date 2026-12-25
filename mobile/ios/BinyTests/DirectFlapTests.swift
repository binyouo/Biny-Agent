import XCTest
@testable import Biny

/// A direct link that handshakes and then dies at once must send the next
/// dial to the relay, or the phone loops on direct forever.
final class DirectFlapTests: XCTestCase {
    private let t0 = ContinuousClock.now

    func testDirectLinkDyingRightAfterHandshakeCountsAsFailure() {
        XCTAssertTrue(RelayTunnel.directLinkFlapped(route: .direct, installedAt: t0, now: t0 + .seconds(2)))
        XCTAssertTrue(RelayTunnel.directLinkFlapped(route: .direct, installedAt: t0, now: t0 + .seconds(29)))
    }

    func testLongLivedDirectLinkDoesNotCount() {
        XCTAssertFalse(RelayTunnel.directLinkFlapped(route: .direct, installedAt: t0, now: t0 + RelayTunnel.directFlapWindow))
        XCTAssertFalse(RelayTunnel.directLinkFlapped(route: .direct, installedAt: t0, now: t0 + .seconds(600)))
    }

    func testRelayOrNoLinkNeverMarksDirect() {
        XCTAssertFalse(RelayTunnel.directLinkFlapped(route: .relay, installedAt: t0, now: t0 + .seconds(1)))
        XCTAssertFalse(RelayTunnel.directLinkFlapped(route: nil, installedAt: t0, now: t0 + .seconds(1)))
        XCTAssertFalse(RelayTunnel.directLinkFlapped(route: .direct, installedAt: nil, now: t0))
    }
}
