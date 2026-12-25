import XCTest
@testable import Biny

/// X (@khoilv): the threads Biny opens to look at a stopped herdr chat stay out of the list.
final class HerdrFollowUpTests: XCTestCase {
    private func hidden(_ json: String) -> Bool { AppModel.isHerdrFollowUp(JSONValue.parse(json)!) }

    func testFlaggedAndLegacyFollowUpsAreHidden() {
        XCTAssertTrue(hidden(#"{"title":"herdr · biny","metadata":{"personalRun":{"kind":"dispatch","herdrFollowUp":true}}}"#))
        XCTAssertTrue(hidden(#"{"title":"herdr · biny","metadata":{"personalRun":{"kind":"dispatch"}}}"#))
        XCTAssertTrue(hidden(#"{"title":"herdr","metadata":{"personalRun":{"kind":"dispatch"}}}"#))
    }

    func testOtherThreadsStay() {
        XCTAssertFalse(hidden(#"{"title":"Fix the build","metadata":{"personalRun":{"kind":"dispatch"}}}"#))
        XCTAssertFalse(hidden(#"{"title":"herdr · notes"}"#))
        XCTAssertFalse(hidden(#"{"title":"herdr · notes","metadata":{}}"#))
    }
}
