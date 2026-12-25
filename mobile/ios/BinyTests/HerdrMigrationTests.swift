import XCTest
@testable import Biny

/// The note about moving old herdr chats into Herdr Core (X: @Orz_C).
final class HerdrMigrationTests: XCTestCase {
    private func j(_ s: String) -> JSONValue { JSONValue.parse(Data(s.utf8))! }

    func testBeforeAnyMoveItOffersTheButton() {
        let m = HerdrMigration(j(#"{"type":"migrate","legacy":3,"core":"running"}"#))
        XCTAssertTrue(m.shown(closed: false))
        XCTAssertFalse(m.shown(closed: true))
        XCTAssertFalse(m.started)
        XCTAssertNotNil(m.button)
        XCTAssertNotNil(m.detail)
    }

    func testAComputerWithoutHerdrCoreShowsNothing() {
        XCTAssertFalse(HerdrMigration(j(#"{"legacy":3,"core":"unsupported"}"#)).shown(closed: false))
        XCTAssertFalse(HerdrMigration(j(#"{"legacy":3,"core":""}"#)).shown(closed: false))
    }

    func testNothingLeftAndNothingRunShowsNothing() {
        XCTAssertFalse(HerdrMigration(j(#"{"legacy":0,"core":"running"}"#)).shown(closed: false))
    }

    func testRunningShowsProgressAndNoButton() {
        let m = HerdrMigration(j(#"{"legacy":3,"core":"running","state":{"running":true,"total":3,"done":1,"moved":1,"current":"fix tests"}}"#))
        XCTAssertTrue(m.running)
        XCTAssertNil(m.button)
        XCTAssertEqual(m.detail, "fix tests")
    }

    func testOnceAskedTheBusyOnesWaitAndTheStuckAreListed() {
        let m = HerdrMigration(j(#"{"legacy":3,"core":"running","auto":true,"stuck":[{"pane_id":"p1","title":"pi","reason":"unsupported"}],"state":{"running":false,"total":3,"done":3,"moved":0,"finished_at":1}}"#))
        XCTAssertEqual(m.waiting, 2)
        XCTAssertNil(m.button)
        XCTAssertTrue(m.showsLeft)
        XCTAssertEqual(m.left.map(\.paneID), ["p1"])
    }

    func testAllMoved() {
        let m = HerdrMigration(j(#"{"legacy":0,"core":"running","state":{"running":false,"total":2,"done":2,"moved":2,"finished_at":1}}"#))
        XCTAssertTrue(m.allMoved)
        XCTAssertTrue(m.shown(closed: false))
        XCTAssertNil(m.button)
    }

    func testMoved() {
        let m = HerdrMoved(j(#"{"type":"moved","moved":{"from_pane":"a","from_tab":"t1","from_workspace":"w1","to_pane":"b","to_tab":"t2","to_workspace":"w2"}}"#))
        XCTAssertEqual(m?.toTab, "t2")
        XCTAssertNil(HerdrMoved(j(#"{"type":"moved","moved":{"from_pane":"a"}}"#)))
    }
}
