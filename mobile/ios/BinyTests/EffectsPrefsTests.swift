import XCTest
@testable import Biny

/// PM-390: the effect switches are read once and kept in memory; Settings
/// writes through them, and a stored "NO" (a UI test's launch argument)
/// still reads as off.
@MainActor
final class EffectsPrefsTests: XCTestCase {
    private func suite() -> UserDefaults {
        let name = "EffectsPrefsTests.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        addTeardownBlock { d.removePersistentDomain(forName: name) }
        return d
    }

    func testUnsetKeysReadTheDefaults() {
        let p = EffectsPrefs(defaults: suite())
        XCTAssertEqual(p.visualEffects, VisualEffects.defaultOn)
        XCTAssertEqual(p.chatWater, ChatWater.defaultOn)
    }

    func testAStoredNOReadsAsOff() {
        let d = suite()
        d.set("NO", forKey: VisualEffects.key)
        d.set(true, forKey: ChatWater.key)
        let p = EffectsPrefs(defaults: d)
        XCTAssertFalse(p.visualEffects)
        XCTAssertTrue(p.chatWater)
    }

    func testTheSharedSwitchWritesThrough() {
        let p = EffectsPrefs.shared
        let was = p.visualEffects
        defer { p.visualEffects = was }
        p.visualEffects = !was
        XCTAssertEqual(UserDefaults.standard.bool(forKey: VisualEffects.key), !was)
    }
}
