import XCTest
@testable import Biny

/// "Privacy screen": what the status says, and when the phone asks.
final class ScreenPrivacyScreenTests: XCTestCase {
    func testStatusParsing() {
        var p = ScreenPrivacyScreen()
        _ = p.status(nil, choice: true)
        XCTAssertNil(p.state, "an older computer says nothing")
        XCTAssertFalse(p.offered)
        _ = p.status("unsupported", choice: true)
        XCTAssertEqual(p.state, .unsupported)
        XCTAssertFalse(p.offered)
        _ = p.status("on", choice: true)
        XCTAssertEqual(p.state, .on)
        XCTAssertTrue(p.offered)
        _ = p.status("bogus", choice: true)
        XCTAssertNil(p.state)
    }

    func testAsksOncePerConnectionWhenChosen() {
        var p = ScreenPrivacyScreen()
        // A status without the field doesn't use up the ask.
        XCTAssertFalse(p.status(nil, choice: true))
        XCTAssertTrue(p.status("off", choice: true))
        XCTAssertFalse(p.status("on", choice: true))
        XCTAssertFalse(p.status("off", choice: true), "never again on the same socket")
        p.reconnected()
        XCTAssertTrue(p.status("off", choice: true), "a new socket asks again")
    }

    func testNoAskWhenOffOrUnsupported() {
        var p = ScreenPrivacyScreen()
        XCTAssertFalse(p.status("off", choice: false))
        p.reconnected()
        XCTAssertFalse(p.status("unsupported", choice: true))
    }

    func testLiftedAtTheComputerReadsOff() {
        var p = ScreenPrivacyScreen()
        XCTAssertTrue(p.status("on", choice: true))
        XCTAssertTrue(p.shown(choice: true))
        XCTAssertFalse(p.status("dismissed", choice: true), "lifted mid-connection: not asked again")
        XCTAssertFalse(p.shown(choice: true))
        XCTAssertTrue(p.offered)
        p.reconnected()
        XCTAssertFalse(p.status("dismissed", choice: true), "a reconnect doesn't put it back up")
        // The switch flipped on puts it back up.
        p.flipped(true)
        XCTAssertEqual(p.state, .on)
        XCTAssertTrue(p.shown(choice: true))
    }
}
