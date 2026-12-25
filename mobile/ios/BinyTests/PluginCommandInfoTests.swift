import XCTest
@testable import Biny

/// Discord (fan): the `/` list had no plugin commands. As on Android (PluginCommandInfoTest).
final class PluginCommandInfoTests: XCTestCase {
    func testOneWithNoTitleIsNamedByItsId() {
        let c = PluginCommandInfo(["id": "codex.login", "pluginId": "codex"])
        XCTAssertEqual(c?.name, "codex.login")
        XCTAssertNil(c?.subtitle)
    }

    func testTheDescriptionIsTheSubtitleAndTheTitleStandsIn() {
        XCTAssertEqual(PluginCommandInfo(["id": "a.b", "title": "Quotas", "description": "Reads quotas"])?.subtitle, "Reads quotas")
        XCTAssertEqual(PluginCommandInfo(["id": "a.b", "title": "Quotas"])?.subtitle, "Quotas")
    }

    func testOneWithNoIdIsLeftOut() {
        XCTAssertNil(PluginCommandInfo(["title": "Quotas"]))
        XCTAssertNil(PluginCommandInfo(["id": ""]))
    }
}
