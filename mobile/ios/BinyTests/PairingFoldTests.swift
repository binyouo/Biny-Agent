import XCTest
@testable import Biny

/// One computer paired over the relay and over the LAN showed twice in Your
/// Devices under one name, both online (Discord: Been). /api/health's
/// `deviceId` (or a shared connect code) tells it is one computer; the phone
/// keeps one row for it.
final class PairingFoldTests: XCTestCase {
    private let relay = URL(string: "https://relay.biny.online")!
    private let lan = URL(string: "http://192.168.1.9:23001")!

    private func relayPairing(_ id: String, code: String, at: TimeInterval, deviceId: String? = nil, target: URL? = nil) -> Pairing {
        Pairing(id: id, link: PairingLink(target: target ?? relay, e2e: true, code: code), pairedAt: Date(timeIntervalSince1970: at), name: "公司电脑", deviceId: deviceId)
    }

    private func lanPairing(_ id: String, at: TimeInterval, deviceId: String?) -> Pairing {
        Pairing(id: id, link: PairingLink(target: lan, e2e: false, code: ""), pairedAt: Date(timeIntervalSince1970: at), name: "公司电脑", deviceId: deviceId)
    }

    func testTheRelayAndTheLANOfOneComputerFoldIntoTheOneOnScreen() {
        let r = relayPairing("R", code: "code", at: 1, deviceId: "dev-1")
        let l = lanPairing("L", at: 2, deviceId: "dev-1")
        XCTAssertEqual(PairingStore.duplicates(in: [r, l], active: "R"), ["L"])
        // Neither on screen: the newest stays.
        XCTAssertEqual(PairingStore.duplicates(in: [r, l], active: nil), ["R"])
    }

    func testTwoComputersWithOneNameStayTwo() {
        XCTAssertEqual(PairingStore.duplicates(in: [relayPairing("A", code: "a", at: 1, deviceId: "dev-a"), lanPairing("B", at: 2, deviceId: "dev-b")], active: "A"), [])
        // Not known yet: nothing is folded on the name alone.
        XCTAssertEqual(PairingStore.duplicates(in: [relayPairing("A", code: "a", at: 1), lanPairing("B", at: 2, deviceId: nil)], active: "A"), [])
    }

    func testOneConnectCodeThroughTwoRelayAddressesIsOneComputer() {
        let a = relayPairing("A", code: "code", at: 1, target: URL(string: "https://relay.example.com")!)
        let b = relayPairing("B", code: "code", at: 2)
        XCTAssertEqual(PairingStore.duplicates(in: [a, b], active: "B"), ["A"])
    }

    func testHealthAnswersAreRead() {
        XCTAssertEqual(MacIdentity(healthBody: Data(#"{"status":"ok","name":" 公司电脑 ","deviceId":"dev-1"}"#.utf8)), MacIdentity(name: "公司电脑", deviceId: "dev-1"))
        // An older server: no id.
        XCTAssertEqual(MacIdentity(healthBody: Data(#"{"status":"ok","name":"Mac"}"#.utf8)), MacIdentity(name: "Mac", deviceId: nil))
        // A server nobody is signed in to has no desktop to show.
        XCTAssertEqual(MacIdentity(healthBody: Data(#"{"status":"ok","name":"Box","display":false}"#.utf8))?.noDisplay, true)
        XCTAssertEqual(MacIdentity(healthBody: Data(#"{"status":"ok","name":"Box","display":true}"#.utf8))?.noDisplay, false)
    }

    /// Kayphoon: Remote Desktop is left out for a server, from the first
    /// frame of the next launch on; back once it has a desktop.
    func testAServerIsRememberedAsHavingNoScreen() throws {
        let link = PairingLink(target: URL(string: "http://192.0.2.7:23001")!, e2e: false, code: "")
        let id = try PairingStore.save(link).id
        defer { PairingStore.remove(id) }
        func kept() -> Pairing? { PairingStore.loadAll().first { $0.id == id } }
        XCTAssertEqual(kept()?.noDisplay, false)
        PairingStore.setIdentity(name: "Box", deviceId: "dev-9", noDisplay: true, for: id)
        XCTAssertEqual(kept()?.noDisplay, true)
        XCTAssertEqual(try PairingStore.save(link).noDisplay, true)
        PairingStore.setIdentity(name: "Box", deviceId: "dev-9", noDisplay: false, for: id)
        XCTAssertEqual(kept()?.noDisplay, false)
    }
}
