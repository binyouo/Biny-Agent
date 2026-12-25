import XCTest
@testable import Biny

/// The dots in Settings → Your Devices (Discord: jjb).
final class PairingPresenceTests: XCTestCase {
    func testE2EAsksTheRelayForTheRoutingToken() {
        let link = PairingLink(target: URL(string: "https://relay.biny.online")!, e2e: true, code: "abc123")
        let url = PairingPresenceProbe.url(for: link)
        XCTAssertEqual(url?.absoluteString, "https://relay.biny.online/c/\(RelayCrypto.routingToken(code: "abc123"))/__biny_presence__")
        // The code itself never leaves the phone.
        XCTAssertFalse(url!.absoluteString.contains("abc123"))
    }

    func testSelfHostedRelayKeepsItsPath() {
        let link = PairingLink(target: URL(string: "https://example.com/biny-relay/")!, e2e: true, code: "abc123")
        XCTAssertEqual(PairingPresenceProbe.url(for: link)?.absoluteString, "https://example.com/biny-relay/c/\(RelayCrypto.routingToken(code: "abc123"))/__biny_presence__")
        var comps = URLComponents(string: "https://example.com:8443/r")!
        comps.setRelayPath("/c/t/__biny_e2e__")
        XCTAssertEqual(comps.url?.absoluteString, "https://example.com:8443/r/c/t/__biny_e2e__")
    }

    func testLANAsksHealth() {
        let link = PairingLink(target: URL(string: "http://192.168.1.5:23001")!, e2e: false, code: "")
        XCTAssertEqual(PairingPresenceProbe.url(for: link)?.absoluteString, "http://192.168.1.5:23001/api/health")
    }

    func testClassify() {
        // The relay's own 502 for a desktop that is away.
        XCTAssertEqual(PairingPresenceProbe.classify(e2e: true, status: 502, offlineHeader: true), .offline)
        // The desktop turning away a plain request: it is there.
        XCTAssertEqual(PairingPresenceProbe.classify(e2e: true, status: 403, offlineHeader: false), .online)
        // A 502 the desktop sent itself is still the desktop.
        XCTAssertEqual(PairingPresenceProbe.classify(e2e: true, status: 502, offlineHeader: false), .online)
        // No answer from the relay: unknown, not offline.
        XCTAssertNil(PairingPresenceProbe.classify(e2e: true, status: nil, offlineHeader: false))
        XCTAssertEqual(PairingPresenceProbe.classify(e2e: false, status: 200, offlineHeader: false), .online)
        XCTAssertEqual(PairingPresenceProbe.classify(e2e: false, status: nil, offlineHeader: false), .offline)
    }
}
