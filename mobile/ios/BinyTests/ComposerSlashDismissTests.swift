import XCTest
@testable import Biny

/// Discord (flyingcrp): the "/" list could only be got rid of by deleting
/// the "/". A closed list stays closed while the same "/" is typed after,
/// and a fresh "/" opens it again.
final class ComposerSlashDismissTests: XCTestCase {
    func testOpensForASlashNobodyClosed() {
        let opened = ComposerTrigger.open(in: "/", closedSlash: nil)
        XCTAssertEqual(opened.trigger, .slash(query: "", start: 0))
        XCTAssertNil(opened.closedSlash)
    }

    func testClosedSlashStaysClosedWhileTypingOn() {
        XCTAssertNil(ComposerTrigger.open(in: "/", closedSlash: 0).trigger)
        let typed = ComposerTrigger.open(in: "/hello", closedSlash: 0)
        XCTAssertNil(typed.trigger)
        XCTAssertEqual(typed.closedSlash, 0)
    }

    func testDeletingTheSlashForgetsItSoAFreshOneOpens() {
        let cleared = ComposerTrigger.open(in: "", closedSlash: 0)
        XCTAssertNil(cleared.trigger)
        XCTAssertNil(cleared.closedSlash)
        XCTAssertEqual(ComposerTrigger.open(in: "/", closedSlash: cleared.closedSlash).trigger, .slash(query: "", start: 0))
    }

    func testANewSlashLaterInTheDraftOpens() {
        XCTAssertEqual(ComposerTrigger.open(in: "/x /", closedSlash: 0).trigger, .slash(query: "", start: 3))
    }

    func testAnAtRunIsNotAffected() {
        XCTAssertEqual(ComposerTrigger.open(in: "@ab", closedSlash: 0).trigger, .at(query: "ab", start: 0))
    }

    func testAgentSlashQuery() {
        XCTAssertEqual(AgentCommand.slashQuery("/"), "")
        XCTAssertEqual(AgentCommand.slashQuery("/comp"), "comp")
        XCTAssertNil(AgentCommand.slashQuery(""))
        XCTAssertNil(AgentCommand.slashQuery("/compact now"))
    }
}
