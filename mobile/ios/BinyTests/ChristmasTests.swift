import SwiftUI
import UIKit
import XCTest
@testable import Biny

/// The Christmas egg: the marker a computer asks the model for is a stocking
/// and snow on the phone, never words.
@MainActor
final class ChristmasTests: XCTestCase {
    private var music: ChristmasMusic.World!

    /// The chats here play nothing aloud and fetch nothing.
    override func setUp() async throws {
        music = ChristmasMusic.shared.world
        ChristmasMusic.shared.world = ChristmasMusicTests.Phone().world
    }

    override func tearDown() async throws { ChristmasMusic.shared.world = music }

    func testTheMarkerIsNeverWords() {
        for m in ["<span christmas>", "<span christmas></span>", "<SPAN Christmas/>", "<--Christmas-->", "<!-- christmas -->"] {
            XCTAssertEqual(Christmas.words("\(m)\n\n你好呀！"), "你好呀！", m)
            XCTAssertEqual(Christmas.place("\n\(m)\n\n你好呀！"), .above, m)
            XCTAssertEqual(Christmas.words("你好呀！\n\n\(m)"), "你好呀！", m)
            XCTAssertEqual(Christmas.place("你好呀！\n\n\(m)"), .below, m)
            XCTAssertEqual(Christmas.words(m), "", m)
        }
        for s in ["Merry Christmas!", "a < b", "<span>x</span>", "christmas -->", "", "你好"] {
            XCTAssertEqual(Christmas.words(s), s)
            XCTAssertNil(Christmas.place(s), s)
        }
    }

    /// Written a letter at a time, no piece of it shows.
    func testAMarkerStillBeingWrittenShowsNothing() {
        for m in ["<span christmas>", "<--Christmas-->"] {
            for n in 1...m.count { XCTAssertEqual(Christmas.words(String(m.prefix(n)), near: true), "", String(m.prefix(n))) }
        }
        XCTAssertEqual(Christmas.words("<span class", near: true), "<span class")
        XCTAssertEqual(Christmas.words("<", near: false), "<", "any other day it is an answer")
    }

    func testChristmasIsFromHalfPastSixOnTheEve() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        func on(_ day: Int, _ h: Int, _ m: Int, month: Int = 12) -> Bool {
            Christmas.isOn(cal.date(from: DateComponents(year: 2026, month: month, day: day, hour: h, minute: m))!, calendar: cal)
        }
        XCTAssertFalse(on(24, 18, 29))
        XCTAssertTrue(on(24, 18, 30))
        XCTAssertTrue(on(25, 0, 0))
        XCTAssertTrue(on(25, 23, 59))
        XCTAssertFalse(on(26, 0, 0))
        XCTAssertFalse(on(25, 12, 0, month: 11))
    }

    private func event(_ id: String, _ role: String, _ text: String) throws -> ThreadEvent {
        try XCTUnwrap(ThreadEvent(.object(["type": .string("message_added"), "data": .object([
            "id": .string(id),
            "message": .object(["role": .string(role), "parts": .array([.object(["type": .string("text"), "text": .string(text)])])]),
        ])])))
    }

    /// The reader who types the marker sees what they typed; a reply that is
    /// the marker alone is still a reply.
    func testOnlyARepliesMarkerCounts() throws {
        let model = ThreadModel(threadId: "xmas-roles", app: AppModel())
        model.handle(try event("u", "user", "<span christmas>"))
        XCTAssertEqual(model.messages.last?.plainText, "<span christmas>")
        XCTAssertFalse(Christmas.marked(try XCTUnwrap(model.messages.last)))
        let scan = Christmas.Scan()
        XCTAssertFalse(scan.finds(model.messages, thread: "a"))
        model.handle(try event("a", "assistant", "<span christmas>"))
        XCTAssertEqual(model.messages.last?.plainText, "")
        XCTAssertTrue(Christmas.marked(try XCTUnwrap(model.messages.last)))
        XCTAssertTrue(scan.finds(model.messages, thread: "a"))
        XCTAssertFalse(scan.finds([], thread: "b"), "another chat starts over")
    }

    /// The chat itself, at Christmas and on the day after, light and dark
    /// (/tmp/biny-xmas).
    func testAGreetingAtChristmasSnows() async throws {
        let dir = "/tmp/biny-xmas"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        defer { DevFlags.christmas = nil }
        func day(_ d: Int) -> Date { Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: d, hour: 20))! }
        for (name, date, style, snows, own) in [("light", day(24), UIUserInterfaceStyle.light, true, false), ("dark", day(25), .dark, true, false),
                                                 ("own-light", day(24), .light, true, true), ("own-dark", day(25), .dark, true, true), ("after", day(26), .light, false, false)] {
            DevFlags.christmas = date
            let app = AppModel()
            let model = ThreadModel(threadId: "xmas-\(name)", app: app)
            model.handle(try event("u1", "user", "你好"))
            model.handle(try event("a1", "assistant", "<span christmas>\n\n圣诞快乐！今晚想聊点什么？我可以帮你写贺卡，也可以陪你把手上的事收个尾。"))
            let window = UIWindow(windowScene: scene)
            window.overrideUserInterfaceStyle = style
            window.rootViewController = UIHostingController(rootView: NavigationStack { ChatView(model: model) }.environment(\.personalChat, own).environment(app))
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            try await Task.sleep(for: .milliseconds(1800))
            let snow = Self.find(SnowfallView.self, in: window)
            XCTAssertEqual(snow != nil, snows, name)
            XCTAssertEqual(Self.find(SnowPileView.self, in: window) != nil, snows, "\(name): some of it settles")
            if let snow {
                XCTAssertGreaterThan(snow.flakes.count, 40)
                XCTAssertEqual(snow.bounds.size, window.bounds.size, "the snow covers the whole screen")
                XCTAssertNil(snow.hitTest(CGPoint(x: 100, y: 300), with: nil), "it takes no touches")
                try checkPile(in: window, name)
                let ys = snow.flakes.compactMap { $0.presentation()?.position.y }
                try await Task.sleep(for: .milliseconds(300))
                let later = snow.flakes.compactMap { $0.presentation()?.position.y }
                XCTAssertGreaterThan(zip(ys, later).filter { $0 < $1 }.count, ys.count / 2, "it falls")
            }
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
            try img.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/ios-\(name).png"))
        }
    }

    /// It lies along the composer's top edge, and goes with the switch.
    private func checkPile(in window: UIWindow, _ name: String) throws {
        let pile = try XCTUnwrap(Self.find(SnowPileView.self, in: window), name)
        let frame = pile.convert(pile.bounds, to: window)
        XCTAssertEqual(frame.height, SnowPileView.size.height, name)
        XCTAssertGreaterThan(frame.width, window.bounds.width / 2, name)
        XCTAssertTrue(window.bounds.insetBy(dx: 4, dy: 0).contains(frame), "\(name): \(frame)")
        XCTAssertGreaterThan(frame.minY, window.bounds.height * 0.7, name)
        XCTAssertNil(pile.hitTest(CGPoint(x: 100, y: 16), with: nil), "\(name): it takes no touches")
    }

    func testTheSwitchClearsThePile() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        DevFlags.christmas = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 25, hour: 9))
        defer { DevFlags.christmas = nil; UserDefaults.standard.removeObject(forKey: Christmas.snowKey) }
        let app = AppModel()
        let model = ThreadModel(threadId: "xmas-switch", app: app)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: NavigationStack { ChatView(model: model) }.environment(app))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        func piled() -> Bool { Self.find(SnowPileView.self, in: window) != nil }
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertFalse(piled(), "nobody said it yet")
        model.handle(try event("a", "assistant", "<span christmas>\n\n圣诞快乐！"))
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertTrue(piled())
        UserDefaults.standard.set(false, forKey: Christmas.snowKey)
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertFalse(piled())
        UserDefaults.standard.set(true, forKey: Christmas.snowKey)
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertTrue(piled())
    }

    /// The desktop's shape: 2 thick at the corners, never over 10, its front
    /// barely over the edge; a wider composer only shows more of it.
    func testTheDrifts() {
        for _ in 0..<40 {
            let drifts = SnowDrifts()
            for span in [40.0, 280, 700, 1600] {
                var peak = 0.0
                for x in stride(from: 0, through: span, by: 1) {
                    let d = drifts.at(x, of: span)
                    XCTAssertTrue((1.2...10).contains(d.top) && (0...3).contains(d.lip), "\(x) of \(span): \(d)")
                    peak = max(peak, d.top)
                }
                for end in [0, span] {
                    XCTAssertEqual(drifts.at(end, of: span).top, 2, accuracy: 0.001)
                    XCTAssertEqual(drifts.at(end, of: span).lip, 0, accuracy: 0.001)
                }
                if span > 200 { XCTAssertGreaterThan(peak, 4, "a pile, not a line") }
            }
            XCTAssertEqual(drifts.at(140, of: 280).top, drifts.at(140, of: 700).top)
        }
    }

    private func item(_ id: String, _ kind: String, _ text: String) throws -> HerdrChatItem {
        try XCTUnwrap(HerdrChatItem(Self.json(id, kind, text)))
    }

    private static func json(_ id: String, _ kind: String, _ text: String) -> JSONValue {
        ["id": .string(id), "kind": .string(kind), "text": .string(text)]
    }

    /// The desktop's table (hdc_xmas_test.go): the stocking hangs under the
    /// first reply from the greeting on.
    func testAGreetingInAHerdrChat() throws {
        typealias Row = (id: String, kind: String, text: String)
        let cases: [(name: String, rows: [Row], want: Christmas.Greeting)] = [
            ("none", [("1", "user", "Hi"), ("2", "assistant", "Hello")], .init()),
            ("the person", [("0", "assistant", "Hi"), ("1", "user", "Merry Christmas!"), ("2", "assistant", "And to you")], .init(said: true, reply: "2")),
            ("the agent", [("1", "user", "Hi"), ("2", "assistant", "Hello — and merry  xmas 🎄"), ("3", "assistant", "More")], .init(said: true, reply: "2")),
            ("chinese", [("1", "user", "圣诞快乐"), ("2", "tool", ""), ("3", "assistant", "圣诞快乐！")], .init(said: true, reply: "3")),
            ("among chinese words", [("1", "user", "祝你Merry Christmas呀")], .init(said: true)),
            ("japanese, no reply yet", [("1", "user", "メリークリスマス")], .init(said: true)),
            ("a blank reply", [("1", "user", "圣诞快乐"), ("2", "assistant", " \n"), ("3", "assistant", "同乐")], .init(said: true, reply: "3")),
            ("not a greeting", [("1", "user", "summerry christmasy"), ("2", "assistant", "What?")], .init()),
            ("only thought", [("1", "user", "Hi"), ("2", "thinking", "merry christmas"), ("3", "assistant", "Hello")], .init()),
        ]
        for c in cases {
            let items = try c.rows.map { try item($0.id, $0.kind, $0.text) }
            XCTAssertEqual(Christmas.GreetingScan().find(items, pane: "p"), c.want, c.name)
        }
    }

    /// Sent from the phone, it snows before the computer has the words; a
    /// reply that grows into a greeting counts; another chat starts over.
    func testTheHerdrScanKeepsUp() throws {
        let scan = Christmas.GreetingScan()
        let hi = try item("1", "user", "Hi")
        XCTAssertEqual(scan.find([hi], pane: "a"), .init())
        XCTAssertEqual(scan.find([hi], sending: [HerdrChatItem(sending: "圣诞快乐")], pane: "a"), .init(said: true))
        XCTAssertEqual(scan.find([hi], pane: "a"), .init())
        XCTAssertEqual(scan.find([hi, try item("2", "assistant", "Merry")], pane: "a"), .init())
        XCTAssertEqual(scan.find([hi, try item("2", "assistant", "Merry Christmas")], pane: "a"), .init(said: true, reply: "2"))
        XCTAssertEqual(scan.find([try item("1", "user", "圣诞")], pane: "b"), .init())
    }

    /// An agent's page, at Christmas and on the day after: snow over the
    /// whole screen and the stocking in the reply's row.
    func testAGreetingInAHerdrChatSnows() async throws {
        let dir = "/tmp/biny-xmas"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        defer { DevFlags.christmas = nil }
        func day(_ d: Int) -> Date { Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: d, hour: 20))! }
        for (name, date, style, snows) in [("light", day(24), UIUserInterfaceStyle.light, true), ("dark", day(25), .dark, true), ("after", day(26), .light, false)] {
            DevFlags.christmas = date
            let app = AppModel()
            let backend = FakeHerdrBackend(reachable: true)
            backend.keepsChats = true
            app.useBackendForTesting(backend)
            let agents = AgentsModel(backend: backend)
            app.devUseAgents(agents, snapshot: DevHerdrFixture.snapshot)
            let window = UIWindow(windowScene: scene)
            window.overrideUserInterfaceStyle = style
            window.rootViewController = UIHostingController(rootView: NavigationStack { AgentPaneView(paneID: "p3") }.environment(app))
            window.makeKeyAndVisible()
            defer { window.isHidden = true; window.rootViewController = nil }
            let model = agents.chatModel(for: "p3")
            for _ in 0..<150 where model.items.isEmpty { try await Task.sleep(for: .milliseconds(100)) }
            try await Task.sleep(for: .seconds(1))
            XCTAssertNil(Self.find(SnowfallView.self, in: window), "\(name): nobody said it yet")
            backend.say(Self.json("x1", "user", "圣诞快乐！"), in: "p3", end: 5000)
            backend.say(Self.json("x2", "assistant", "圣诞快乐！发布说明已经写好了，今晚可以早点收工。"), in: "p3", end: 5010)
            for _ in 0..<50 where model.items.last?.id != "x2" { try await Task.sleep(for: .milliseconds(100)) }
            XCTAssertEqual(model.items.last?.id, "x2")
            try await Task.sleep(for: .milliseconds(1800))
            let snow = Self.find(SnowfallView.self, in: window)
            XCTAssertEqual(snow != nil, snows, name)
            XCTAssertEqual(Self.find(SnowPileView.self, in: window) != nil, snows, "\(name): some of it settles")
            if let snow {
                XCTAssertEqual(snow.bounds.size, window.bounds.size, "the snow covers the whole screen")
                XCTAssertNil(snow.hitTest(CGPoint(x: 100, y: 300), with: nil), "it takes no touches")
                try checkPile(in: window, name)
            }
            let img = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
            try img.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/ios-herdr-\(name).png"))
        }
    }

    /// The stocking is the one reply's, and the row that has it isn't the
    /// row that hasn't.
    func testTheStockingHangsInOneRow() throws {
        let items = try [item("1", "user", "圣诞快乐"), item("2", "assistant", "同乐"), item("3", "assistant", "还有别的吗？")]
        var content = AgentListContent()
        content.live = AgentChatGroup.grouping(items)
        let bare = content.rows()
        XCTAssertFalse(bare.contains(where: \.stocking))
        content.stockingRow = "2"
        let rows = content.rows()
        XCTAssertEqual(rows.filter(\.stocking).map(\.id), ["2"])
        XCTAssertEqual(zip(bare, rows).filter { $0 != $1 }.count, 1)
    }

    private static func find<V: UIView>(_ type: V.Type, in view: UIView) -> V? {
        if let v = view as? V { return v }
        for s in view.subviews { if let v = find(type, in: s) { return v } }
        return nil
    }
}
