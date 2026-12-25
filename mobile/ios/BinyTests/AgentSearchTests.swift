import XCTest
@testable import Biny

/// Search in the Agents list: every word of the query, anywhere in what
/// the row says about a chat or where it is.
@MainActor
final class AgentSearchTests: XCTestCase {
    func testEveryWordMustBeSomewhere() {
        let hay = ["Fix the build", "biny", "Claude Code", "/Users/me/dev/biny"]
        XCTAssertTrue(AgentSearch.matches(query: "build", haystack: hay))
        XCTAssertTrue(AgentSearch.matches(query: "  BUILD   claude ", haystack: hay), "case and extra spaces don't matter")
        XCTAssertTrue(AgentSearch.matches(query: "fix dev", haystack: hay), "words may be in different fields")
        XCTAssertFalse(AgentSearch.matches(query: "build codex", haystack: hay), "every word has to be found")
        XCTAssertTrue(AgentSearch.matches(query: "cafe", haystack: ["Un café"]), "accents don't matter")
        XCTAssertTrue(AgentSearch.matches(query: "   ", haystack: []), "a blank query finds everything")
        XCTAssertTrue(AgentSearch.terms(" \n ").isEmpty)
    }

    func testFindsByNameWorkspaceAgentAndFolder() {
        let snap = HerdrSnapshot(.object([
            "workspaces": .array([.object(["workspace_id": "w1", "label": "biny"]), .object(["workspace_id": "w2", "label": "herdr"])]),
            "tabs": .array([
                .object(["tab_id": "t1", "workspace_id": "w1", "label": "Search sidebar"]),
                .object(["tab_id": "t2", "workspace_id": "w2", "label": "Release notes"]),
                .object(["tab_id": "t3", "workspace_id": "w2", "label": "Shell"]),
            ]),
            "panes": .array([
                .object(["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1", "agent": "claude", "cwd": "/Users/me/dev/biny"]),
                .object(["pane_id": "p2", "workspace_id": "w2", "tab_id": "t2", "agent": "codex", "cwd": "/Users/me/herdr"]),
                .object(["pane_id": "p3", "workspace_id": "w2", "tab_id": "t3", "cwd": "/tmp"]),
            ]),
        ]))
        let tabs = snap.tabs
        func found(_ q: String) -> [String] { AgentSearch.filter(tabs, query: q, in: snap).map(\.id) }
        XCTAssertEqual(found("sidebar"), ["t1"], "by the chat's name")
        XCTAssertEqual(found("herdr"), ["t2", "t3"], "by its workspace")
        XCTAssertEqual(found("codex"), ["t2"], "by its agent")
        XCTAssertEqual(found("claude code"), ["t1"], "by the agent's full name")
        XCTAssertEqual(found("tmp"), ["t3"], "by its folder")
        XCTAssertEqual(found("herdr notes"), ["t2"])
        XCTAssertEqual(found(""), ["t1", "t2", "t3"])
        XCTAssertEqual(AgentSearch.filter(tabs + tabs, query: "", in: snap).map(\.id), ["t1", "t2", "t3"], "each chat once")
    }
}
