import XCTest
@testable import Biny

/// A connect whose caller goes away (a view closed, another Mac picked) no
/// longer takes the tunnel's dial with it: the dial runs to its own end,
/// and the next connect hears how it ended instead of waiting on a tunnel
/// stuck in `.connecting` for good (Discord: Kano, "no road after 2ms").
final class RelayConnectCancelTests: XCTestCase {
    func testACancelledCallerDoesNotLeaveTheTunnelConnecting() async throws {
        // Nothing listens on port 1: the relay dial is refused, retried
        // briefly, and gives up.
        let tunnel = RelayTunnel(origin: URL(string: "http://127.0.0.1:1")!, code: "test-pairing-code")
        let first = Task { try await tunnel.connect() }
        try await Task.sleep(for: .milliseconds(20))
        first.cancel()
        _ = await first.result

        let failed = expectation(description: "the second connect fails instead of waiting forever")
        Task {
            do { try await tunnel.connect() } catch { failed.fulfill() }
        }
        await fulfillment(of: [failed], timeout: 30)
        if case .connecting = await tunnel.state { XCTFail("the tunnel stayed connecting") }
    }
}
