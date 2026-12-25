import XCTest
@testable import Biny

/// The Browser tab's recent pages (Discord: EC), matched as the desktop's
/// address bar matches them (bp_history_test.go).
@MainActor
final class BrowserHistoryTests: XCTestCase {
    private func fresh() -> BrowserHistory {
        let name = "BrowserHistoryTests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return BrowserHistory(defaults: d)
    }

    func testMatches() {
        let h = fresh()
        h.note(url: "https://github.com/", title: "GitHub")
        h.note(url: "https://news.ycombinator.com/", title: "Hacker News")
        h.note(url: "http://localhost:5173/", title: "Vite App")
        h.note(url: "https://www.google.com/", title: "Google")
        h.note(url: "https://github.com/yetone/alma/pulls", title: "Pull requests")
        // Newest first, the page shown left out.
        XCTAssertEqual(h.matches("https://www.google.com/", current: "https://www.google.com/").map(\.url).first, "https://github.com/yetone/alma/pulls")
        XCTAssertEqual(h.matches("", current: "").count, 5)
        XCTAssertEqual(h.matches("goo", current: "").map(\.url), ["https://www.google.com/"])
        XCTAssertEqual(h.matches("git", current: "").map(\.url), ["https://github.com/yetone/alma/pulls", "https://github.com/"])
        XCTAssertEqual(h.matches("hacker", current: "").map(\.url), ["https://news.ycombinator.com/"])
        XCTAssertEqual(h.matches("github.com", current: "").map(\.url), ["https://github.com/yetone/alma/pulls"])
    }

    func testNoteKeepsTitleAndDropsNonWeb() {
        let h = fresh()
        h.note(url: "https://a.example/", title: "A")
        h.note(url: "https://b.example/", title: "")
        h.note(url: "about:blank", title: "")
        h.note(url: "https://a.example/", title: "")
        XCTAssertEqual(h.visits.map(\.url), ["https://a.example/", "https://b.example/"])
        XCTAssertEqual(h.visits.first?.title, "A")
        for i in 0..<(BrowserHistory.max + 5) { h.note(url: "https://x.example/\(i)", title: "") }
        XCTAssertEqual(h.visits.count, BrowserHistory.max)
        h.forget("https://x.example/\(BrowserHistory.max + 4)")
        XCTAssertEqual(h.visits.count, BrowserHistory.max - 1)
    }
}
