import UserNotifications
import XCTest
@testable import Biny

/// How much the phone hears from its computers (X: @Orz_C): the choice
/// travels with the push registration, the cores it is paired with are
/// named so a meshed computer leaves their pushes to them, and a push sent
/// silently stays silent with the app open.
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
        let notify = NotifyPrefs.body(.init(level: .needs, sound: false, batch: 5), mirrors: ["core-a", "core-b"], lang: "zh")
        let body = AppModel.pushDeviceBody(token: "tok", link: link, notify: notify)
        XCTAssertEqual(body["token"]?.string, "tok")
        XCTAssertEqual(body["platform"]?.string, "ios")
        let n = body["notify"]
        XCTAssertEqual(n?["level"]?.string, "needs")
        XCTAssertEqual(n?["sound"], .bool(false))
        XCTAssertEqual(n?["batch"], .number(5))
        XCTAssertEqual(n?["mirrors"], .array([.string("core-a"), .string("core-b")]))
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

    private static func pane(_ id: String, machine: String?, terminal: String?) -> JSONValue {
        var p: [String: JSONValue] = ["pane_id": .string(id), "workspace_id": "w1", "tab_id": .string("t" + id)]
        if let machine { p["machine_id"] = .string(machine) }
        if let terminal { p["terminal_id"] = .string(terminal) }
        return .object(p)
    }

    private static func snapshot(_ panes: [JSONValue]) -> HerdrSnapshot {
        HerdrSnapshot(.object([
            "workspaces": .array([.object(["workspace_id": "w1", "label": "biny"])]),
            "tabs": .array(panes.compactMap { $0["tab_id"] }.map { .object(["tab_id": $0, "workspace_id": "w1", "label": "x"]) }),
            "panes": .array(panes),
        ]))
    }

    /// Each paired computer names its own core through its own panes; a
    /// meshed terminal from another core ("peer/…") names nobody here.
    func testMirrorsAreEachComputersOwnCore() {
        let office = Self.snapshot([
            Self.pane("1", machine: "core-office", terminal: "term-1"),
            Self.pane("2", machine: "core-office", terminal: "term-2"),
            Self.pane("3", machine: "core-studio", terminal: "studio/term-9"),
            Self.pane("4", machine: nil, terminal: nil),
        ])
        let studio = Self.snapshot([
            Self.pane("9", machine: "core-studio", terminal: "term-9"),
            Self.pane("8", machine: "core-attic", terminal: "attic/term-1"),
        ])
        XCTAssertEqual(NotifyPrefs.mirrors([office, studio]), ["core-office", "core-studio"], "sorted, once each, no core the phone isn't paired with")
        XCTAssertEqual(NotifyPrefs.mirrors([studio, office]), ["core-office", "core-studio"])
        XCTAssertEqual(NotifyPrefs.mirrors([]), [])
    }

    func testMirrorsAreCapped() {
        let many = (0..<50).map { Self.snapshot([Self.pane("p\($0)", machine: String(format: "core-%02d", $0), terminal: "t")]) }
        let mirrors = NotifyPrefs.mirrors(many)
        XCTAssertEqual(mirrors.count, NotifyPrefs.mirrorsCap)
        XCTAssertEqual(mirrors.first, "core-00")
    }

    func testPushInfoReadsQuietDigestMesh() {
        let info = PushInfo(["biny": ["threadId": "t1", "kind": "agent", "quiet": "1", "digest": "3", "mesh": "core-a|term-1"]])
        XCTAssertEqual(info?.quiet, true)
        XCTAssertEqual(info?.digest, 3)
        XCTAssertEqual(info?.mesh, "core-a|term-1")
        let plain = PushInfo(["biny": ["threadId": "t1"]])
        XCTAssertEqual(plain?.quiet, false)
        XCTAssertNil(plain?.digest)
        XCTAssertNil(plain?.mesh)
    }

    func testQuietPushShowsOnlyInTheList() {
        XCTAssertEqual(NotifyPrefs.presentation(onScreen: false, quiet: true), [.list], "no banner, no sound")
        XCTAssertEqual(NotifyPrefs.presentation(onScreen: false, quiet: false), [.banner, .list, .sound])
        XCTAssertEqual(NotifyPrefs.presentation(onScreen: true, quiet: false), [])
        XCTAssertEqual(NotifyPrefs.presentation(onScreen: true, quiet: true), [])
    }
}
