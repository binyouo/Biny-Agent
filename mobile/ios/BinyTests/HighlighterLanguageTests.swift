import XCTest
@testable import Biny

final class HighlighterLanguageTests: XCTestCase {
    /// A changed file's diff is highlighted by its name; a name highlight.js
    /// has no grammar for stays plain, never auto-detected.
    func testDiffLanguageByFileName() {
        XCTAssertEqual(Highlighter.language(forPath: "/r/internal/app/e2e_park_hits_test.go"), "go")
        XCTAssertEqual(Highlighter.language(forPath: "/r/Biny/Chat/ChatView.swift"), "swift")
        XCTAssertEqual(Highlighter.language(forPath: "src/App.TSX"), "typescript")
        XCTAssertEqual(Highlighter.language(forPath: "/r/Dockerfile"), "dockerfile")
        XCTAssertEqual(Highlighter.language(forPath: "/r/notes.txt"), "")
        XCTAssertEqual(Highlighter.language(forPath: "/r/LICENSE"), "")
    }
}
