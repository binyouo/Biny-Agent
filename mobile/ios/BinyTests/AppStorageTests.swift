import SwiftUI
import XCTest
@testable import Biny

/// A view hears of its own keys only (postmortem 468).
@MainActor
final class AppStorageTests: XCTestCase {
    private enum Pace: String { case slow, fast }

    @MainActor private final class Seen {
        var bodies = 0
        var flag = false, pace = Pace.slow, note: String?
        var turn: Binding<Bool>?
    }

    private struct Page: View {
        let seen: Seen
        @Biny.AppStorage("test.468.flag") private var flag = false
        @Biny.AppStorage("test.468.pace") private var pace: Pace = .slow
        @Biny.AppStorage("test.468.note") private var note: String?
        var body: some View {
            seen.bodies += 1
            (seen.flag, seen.pace, seen.note, seen.turn) = (flag, pace, note, $flag)
            return Text(verbatim: "\(flag) \(pace.rawValue) \(note ?? "-")")
        }
    }

    private let keys = ["flag", "pace", "note", "other", "count"].map { "test.468.\($0)" }
    private var window: UIWindow?

    override func setUp() async throws { keys.forEach(UserDefaults.standard.removeObject) }
    override func tearDown() async throws {
        window?.isHidden = true
        window = nil
        keys.forEach(UserDefaults.standard.removeObject)
    }

    private func show(_ seen: Seen) async throws {
        try await show(Page(seen: seen))
        XCTAssertGreaterThan(seen.bodies, 0)
    }

    private func show(_ page: some View) async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let w = UIWindow(windowScene: scene)
        w.rootViewController = UIHostingController(rootView: page)
        w.isHidden = false
        window = w
        await settle()
    }

    private func settle() async { try? await Task.sleep(for: .milliseconds(150)) }

    func testAWriteElsewhereLeavesTheViewAlone() async throws {
        let seen = Seen()
        try await show(seen)
        let before = seen.bodies
        for i in 0..<5 {
            UserDefaults.standard.set("draft \(i)", forKey: "test.468.other")
            await settle()
        }
        XCTAssertEqual(seen.bodies, before)
    }

    func testAWriteToItsKeyIsShown() async throws {
        let seen = Seen()
        try await show(seen)
        UserDefaults.standard.set(true, forKey: "test.468.flag")
        await settle()
        XCTAssertTrue(seen.flag)
        UserDefaults.standard.set("fast", forKey: "test.468.pace")
        await settle()
        XCTAssertEqual(seen.pace, .fast)
        await Task.detached { UserDefaults.standard.set("from behind", forKey: "test.468.note") }.value
        await settle()
        XCTAssertEqual(seen.note, "from behind")
        keys.forEach(UserDefaults.standard.removeObject)
        await settle()
        XCTAssertFalse(seen.flag)
        XCTAssertEqual(seen.pace, .slow)
        XCTAssertNil(seen.note)
    }

    func testItsBindingWritesAndShows() async throws {
        let seen = Seen()
        try await show(seen)
        try XCTUnwrap(seen.turn).wrappedValue = true
        XCTAssertEqual(UserDefaults.standard.object(forKey: "test.468.flag") as? Bool, true)
        await settle()
        XCTAssertTrue(seen.flag)
    }

    func testReadsAndWritesOutsideAView() {
        let count = Biny.AppStorage(wrappedValue: 3, "test.468.count")
        XCTAssertEqual(count.wrappedValue, 3)
        XCTAssertNil(UserDefaults.standard.object(forKey: "test.468.count"))
        // Choosing what it already falls back to is still a choice, and kept.
        count.wrappedValue = 3
        XCTAssertEqual(UserDefaults.standard.object(forKey: "test.468.count") as? Int, 3)
        // Another view's fallback is its own.
        UserDefaults.standard.removeObject(forKey: "test.468.count")
        XCTAssertEqual(Biny.AppStorage(wrappedValue: 9, "test.468.count").wrappedValue, 9)
        XCTAssertEqual(count.wrappedValue, 3)
        // Written on the main thread, there for the next line.
        UserDefaults.standard.set(5, forKey: "test.468.count")
        XCTAssertEqual(count.wrappedValue, 5)

        let pace = Biny.AppStorage(wrappedValue: Pace.slow, "test.468.pace")
        UserDefaults.standard.set("gone in this version", forKey: "test.468.pace")
        XCTAssertEqual(pace.wrappedValue, .slow)

        let note = Biny.AppStorage<String?>("test.468.note")
        note.wrappedValue = "kept"
        XCTAssertEqual(UserDefaults.standard.string(forKey: "test.468.note"), "kept")
        note.wrappedValue = nil
        XCTAssertNil(UserDefaults.standard.object(forKey: "test.468.note"))
    }

    @MainActor private final class Shown {
        var bodies: [String: Int] = [:], text: [String: String] = [:]
    }

    /// Shows what `read` gives, and counts how often it was asked.
    private struct Reader: View {
        let name: String, shown: Shown
        let read: @MainActor () -> String
        var body: some View {
            shown.bodies[name, default: 0] += 1
            shown.text[name] = read()
            return Text(verbatim: shown.text[name] ?? "")
        }
    }

    /// The pen used to come and go because any write built the whole list
    /// again. Now the row follows its own chat's draft.
    func testADraftBuildsItsOwnRowOnce() async throws {
        let shown = Shown(), mac = "test468", panes = (HerdrScope.scoped("p1", "test468"), HerdrScope.scoped("p2", "test468"))
        defer {
            for id in ["t1", "t2"] { ComposerDrafts.save(id, "", mac: mac) }
            for id in ["p1", "p2"] { AgentComposerDrafts.saveText(id, "", mac: mac) }
            ComposerDrafts.flush()
            AgentComposerDrafts.flush()
            UserDefaults.standard.removeObject(forKey: "composer.drafts.\(mac)")
            UserDefaults.standard.removeObject(forKey: "agent.composer.drafts.\(mac)")
        }
        try await show(VStack {
            Reader(name: "t1", shown: shown) { "\(ComposerDrafts.hasDraft("t1", mac: mac))" }
            Reader(name: "t2", shown: shown) { "\(ComposerDrafts.hasDraft("t2", mac: mac))" }
            Reader(name: "p1", shown: shown) { "\(AgentComposerDrafts.hasDraft(forScopedPane: panes.0))" }
            Reader(name: "p2", shown: shown) { "\(AgentComposerDrafts.hasDraft(forScopedPane: panes.1))" }
        })
        XCTAssertEqual(shown.text, ["t1": "false", "t2": "false", "p1": "false", "p2": "false"])
        let before = shown.bodies

        ComposerDrafts.save("t1", "h", mac: mac)
        AgentComposerDrafts.saveText("p1", "h", mac: mac)
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertEqual(shown.text, ["t1": "true", "t2": "false", "p1": "true", "p2": "false"])
        for text in ["he", "hey"] {
            ComposerDrafts.save("t1", text, mac: mac)
            AgentComposerDrafts.saveText("p1", text, mac: mac)
            try await Task.sleep(for: .milliseconds(700))
        }
        XCTAssertEqual(shown.bodies["t1"], before["t1"].map { $0 + 1 })
        XCTAssertEqual(shown.bodies["p1"], before["p1"].map { $0 + 1 })

        ComposerDrafts.save("t1", "", mac: mac)
        AgentComposerDrafts.saveText("p1", "", mac: mac)
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertEqual(shown.text, ["t1": "false", "t2": "false", "p1": "false", "p2": "false"])
        XCTAssertEqual(shown.bodies["t2"], before["t2"])
        XCTAssertEqual(shown.bodies["p2"], before["p2"])
    }

    /// The terminal's font and colours are read through statics.
    func testAStaticReadInABodyIsFollowed() async throws {
        let shown = Shown(), was = TerminalFont.current, scheme = TerminalScheme.choice
        defer { (TerminalFont.current, TerminalScheme.choice) = (was, scheme) }
        try await show(VStack {
            Reader(name: "font", shown: shown) { TerminalFont.current.rawValue }
            Reader(name: "scheme", shown: shown) { TerminalScheme.choice.rawValue }
        })
        let before = shown.bodies
        let next = try XCTUnwrap(TerminalFont.allCases.first { $0 != was })
        TerminalFont.current = next
        await settle()
        XCTAssertEqual(shown.text["font"], next.rawValue)
        XCTAssertEqual(shown.bodies["scheme"], before["scheme"])
        TerminalScheme.choice = scheme == .biny ? .mac : .biny
        await settle()
        XCTAssertEqual(shown.text["scheme"], scheme == .biny ? "mac" : "biny")
    }
}
