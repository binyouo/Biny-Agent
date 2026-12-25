import XCTest
@testable import Biny

/// Whether a chat's work is in origin's default branch (/api/herdr/landed):
/// what the row reads from the computer's answer, and when it shows a mark.
final class HerdrLandedTests: XCTestCase {
    func testReadsTheAnswer() throws {
        let j: JSONValue = ["state": "ahead", "branch": "feature", "base": "origin/main", "ahead": 3, "changes": 0]
        let l = try XCTUnwrap(HerdrLanded(j))
        XCTAssertEqual(l.state, .ahead)
        XCTAssertEqual(l.branch, "feature")
        XCTAssertEqual(l.base, "origin/main")
        XCTAssertEqual(l.ahead, 3)
        XCTAssertEqual(l.changes, 0)
        XCTAssertNil(HerdrLanded(["state": "weird"]))
        XCTAssertNil(HerdrLanded(["branch": "main"]))
    }

    /// A PR's badge already tells open from merged: beside it only
    /// uncommitted changes add a mark.
    func testShownBesideAPROnlyWhenDirty() throws {
        func l(_ s: String) -> HerdrLanded { HerdrLanded(["state": .string(s)])! }
        XCTAssertTrue(l("dirty").shown(withPR: false))
        XCTAssertTrue(l("ahead").shown(withPR: false))
        XCTAssertTrue(l("landed").shown(withPR: false))
        XCTAssertTrue(l("dirty").shown(withPR: true))
        XCTAssertFalse(l("ahead").shown(withPR: true))
        XCTAssertFalse(l("landed").shown(withPR: true))
    }

    func testSummarySaysHowFarOff() throws {
        let dirty = try XCTUnwrap(HerdrLanded(["state": "dirty", "base": "origin/main", "changes": 2]))
        XCTAssertTrue(LandedMark.summary(dirty).contains("2"))
        XCTAssertTrue(LandedMark.summary(dirty).contains("origin/main"))
        let ahead = try XCTUnwrap(HerdrLanded(["state": "ahead", "base": "origin/dev", "ahead": 4]))
        XCTAssertTrue(LandedMark.summary(ahead).contains("4"))
        XCTAssertTrue(LandedMark.summary(ahead).contains("origin/dev"))
        let landed = try XCTUnwrap(HerdrLanded(["state": "landed"]))
        XCTAssertTrue(LandedMark.summary(landed).contains("origin"))
    }
}
