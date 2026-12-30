import UserNotifications
import XCTest
@testable import Biny

/// How much the phone hears from its computers (X: @Orz_C): the choice
/// travels with the push registration, and a push sent silently stays
/// silent with the app open.
@MainActor
final class NotifyPrefsTests: XCTestCase {
    private let link = PairingLink(target: URL(string: "https://relay.biny.online")!, e2e: true, code: "abc123")

    private func defaults() -> UserDefaults {
        let name = "NotifyPrefsTests.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        addTeardownBlock { d.removePersistentDomain(forName: name) }
        return d
    }

    func testDefaultsAreAllWithSoundAtOnce() {
        XCTAssertEqual(NotifyPrefs.current(defaults()), .init(level: .all, sound: true, batch: 0))
    }

    func testStoredChoicesAreRead() {
        let d = defaults()
        d.set("needs", forKey: NotifyPrefs.levelKey)
        d.set(false, forKey: NotifyPrefs.soundKey)
        d.set(15, forKey: NotifyPrefs.batchKey)
        XCTAssertEqual(NotifyPrefs.current(d), .init(level: .needs, sound: false, batch: 15))
        d.set("loud", forKey: NotifyPrefs.levelKey)
        d.set(7, forKey: NotifyPrefs.batchKey)
        XCTAssertEqual(NotifyPrefs.current(d), .init(level: .all, sound: false, batch: 0), "an unknown value falls back to the default")
    }

    func testRegistrationCarriesNotify() {
        let notify = NotifyPrefs.body(.init(level: .needs, sound: false, batch: 5), lang: "zh")
        let body = AppModel.pushDeviceBody(token: "tok", link: link, notify: notify)
        XCTAssertEqual(body["token"]?.string, "tok")
        XCTAssertEqual(body["platform"]?.string, "ios")
        let n = body["notify"]
        XCTAssertEqual(n?["level"]?.string, "needs")
        XCTAssertEqual(n?["sound"], .bool(false))
        XCTAssertEqual(n?["batch"], .number(5))
        XCTAssertEqual(n?["lang"]?.string, "zh")
    }

    func testRegistrationWithoutNotifyLeavesItOut() {
        let body = AppModel.pushDeviceBody(token: "tok", link: link, notify: nil)
        XCTAssertNil(body["notify"], "absent: the computer keeps what it has")
    }

    func testLang() {
        XCTAssertEqual(NotifyPrefs.lang("zh-Hans"), "zh")
        XCTAssertEqual(NotifyPrefs.lang("ja"), "ja")
        XCTAssertEqual(NotifyPrefs.lang("en"), "en")
        XCTAssertEqual(NotifyPrefs.lang("fr"), "en")
        XCTAssertEqual(NotifyPrefs.lang(nil), "en")
    }

    func testPushInfoReadsQuietAndDigest() {
        let info = PushInfo(["biny": ["threadId": "t1", "kind": "agent", "quiet": "1", "digest": "3"]])
        XCTAssertEqual(info?.quiet, true)
        XCTAssertEqual(info?.digest, 3)
        let plain = PushInfo(["biny": ["threadId": "t1"]])
        XCTAssertEqual(plain?.quiet, false)
        XCTAssertNil(plain?.digest)
    }

    func testQuietPushShowsOnlyInTheList() {
        XCTAssertEqual(NotifyPrefs.presentation(onScreen: false, quiet: true), [.list], "no banner, no sound")
        XCTAssertEqual(NotifyPrefs.presentation(onScreen: false, quiet: false), [.banner, .list, .sound])
        XCTAssertEqual(NotifyPrefs.presentation(onScreen: true, quiet: false), [])
        XCTAssertEqual(NotifyPrefs.presentation(onScreen: true, quiet: true), [])
    }
}
