import XCTest
@testable import Biny

/// Settings → Features to Show follows the computer's
/// general.hiddenFeatures (X: @Ecc1esia_).
final class FeaturesTests: XCTestCase {
    private func settings(_ ids: [JSONValue]) -> AppSettings {
        AppSettings(.object(["general": .object(["hiddenFeatures": .array(ids)])]))
    }

    func testEverythingShowsUntilHidden() {
        let fresh = AppSettings(nil)
        XCTAssertTrue(Feature.allCases.allSatisfy(fresh.shows))
        XCTAssertEqual(Feature.hiddenCount(fresh.hiddenFeatures), 0)
        let s = settings([.string("boards"), .string("gallery"), .bool(true)])
        XCTAssertFalse(s.shows(.boards))
        XCTAssertTrue(s.shows(.legion))
        // The desktop's own gallery is not one of the phone's.
        XCTAssertEqual(Feature.hiddenCount(s.hiddenFeatures), 1)
    }

    func testSettingKeepsTheOtherIds() {
        let hidden = Feature.setting(.terminal, shown: false, in: ["gallery", "fromTheFuture"])
        XCTAssertEqual(hidden, ["gallery", "fromTheFuture", "terminal"])
        XCTAssertEqual(Feature.setting(.terminal, shown: false, in: hidden), hidden)
        XCTAssertEqual(Feature.setting(.terminal, shown: true, in: hidden), ["gallery", "fromTheFuture"])
    }

    func testEveryFeatureIsInOneGroup() {
        let listed = Feature.groups.flatMap(\.items)
        XCTAssertEqual(listed.count, Feature.allCases.count)
        XCTAssertEqual(Set(listed), Set(Feature.allCases))
    }

    func testAppsKnowTheirCheck() {
        let s = settings([.string("git"), .string("simulator")])
        XCTAssertEqual(AgentApp.allCases.filter { $0.feature.map(s.shows) ?? true }, [.files, .terminal, .desktop, .outputs])
    }

    func testActionsTheComputerCannotDoAreHidden() {
        XCTAssertTrue(AppSettings(nil).offers(.providers))
        let s = settings([.string("providers"), .string("projectEditing"), .string("dedupeReplies")])
        XCTAssertFalse(s.offers(.providers))
        XCTAssertFalse(s.offers(.projectEditing))
        XCTAssertFalse(s.offers(.dedupeReplies))
    }
}
