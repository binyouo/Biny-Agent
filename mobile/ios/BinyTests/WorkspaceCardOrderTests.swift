import XCTest
@testable import Biny

/// The workspace cards' "N More": opening the grid must not move a card
/// already showing (they jumped about, X: @dev_ya's video, 2026-12-09).
final class WorkspaceCardOrderTests: XCTestCase {
    private func faces(_ n: Int) -> [WorkspaceFace] {
        (0..<n).map { WorkspaceFace(id: "w\($0)", label: "w\($0)", ws: nil, tabs: 1, working: 0, waiting: false, muted: false) }
    }

    private func ids(_ list: [WorkspaceFace]) -> [String] { list.map(\.id) }

    func testFewCardsShowAll() {
        let all = faces(5)
        XCTAssertEqual(ids(WorkspaceCardOrder.shown(all, head: [], selected: "w4", expanded: false)), ids(all))
    }

    func testFoldedLiftsTheChosenIntoTheSixthPlace() {
        let shown = WorkspaceCardOrder.shown(faces(11), head: [], selected: "w8", expanded: false)
        XCTAssertEqual(ids(shown), ["w0", "w1", "w2", "w3", "w4", "w8"])
    }

    func testOpeningKeepsEveryShownCardInItsPlace() {
        let all = faces(11)
        for selected in all.map(\.id) {
            let folded = WorkspaceCardOrder.shown(all, head: [], selected: selected, expanded: false)
            let open = WorkspaceCardOrder.shown(all, head: ids(folded), selected: selected, expanded: true)
            XCTAssertEqual(Array(ids(open).prefix(folded.count)), ids(folded), "opening with \(selected) chosen")
            XCTAssertEqual(Set(ids(open)), Set(ids(all)))
            XCTAssertEqual(open.count, all.count)
        }
    }

    func testClosingAgainShowsWhatWasShowing() {
        let all = faces(11)
        let folded = WorkspaceCardOrder.shown(all, head: [], selected: "w9", expanded: false)
        let again = WorkspaceCardOrder.shown(all, head: ids(folded), selected: "w9", expanded: false)
        XCTAssertEqual(ids(again), ids(folded))
    }

    func testAWorkspaceGoneFromTheHeadIsSkipped() {
        let all = faces(11).filter { $0.id != "w2" }
        let open = WorkspaceCardOrder.shown(all, head: ["w0", "w1", "w2", "w3", "w4", "w8"], selected: "w8", expanded: true)
        XCTAssertEqual(Array(ids(open).prefix(5)), ["w0", "w1", "w3", "w4", "w8"])
        XCTAssertEqual(open.count, all.count)
    }

    func testPinnedWorkspacesLeadEverySortMode() {
        let snap = HerdrSnapshot(.object([
            "workspaces": .array([
                .object(["workspace_id": "w1", "label": "web10", "tab_count": 1]),
                .object(["workspace_id": "w2", "label": "Api", "tab_count": 1]),
                .object(["workspace_id": "hc:w3", "label": "web9", "tab_count": 1]),
                .object(["workspace_id": "w4", "label": "web9", "tab_count": 0]),
                .object(["workspace_id": "w5", "label": "docs", "tab_count": 1]),
            ]),
            "tabs": .array([]),
            "panes": .array([
                .object(["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1", "agent": "claude", "agent_status": "working"]),
                .object(["pane_id": "p2", "workspace_id": "w2", "tab_id": "t2", "agent": "codex", "agent_status": "done"]),
                .object(["pane_id": "p3", "workspace_id": "w4", "tab_id": "t3", "agent": "pi", "agent_status": "blocked"]),
            ]),
        ]))
        XCTAssertEqual(snap.workspaces(sortedBy: .herdr, pinned: ["w5", "w2"]).map(\.id), ["w5", "w2", "w1", "hc:w3"])
        XCTAssertEqual(snap.workspaces(sortedBy: .status, pinned: ["w5", "w1"]).map(\.id), ["w5", "w1", "hc:w3", "w2"])
        XCTAssertEqual(snap.workspaces(sortedBy: .name, pinned: ["w1", "w4"]).map(\.id), ["w1", "hc:w3", "w2", "w5"])
        let faces = WorkspaceFace.all(snap, muted: [], sort: .name, pinned: ["w4"])
        XCTAssertEqual(faces.map(\.id), ["", "hc:w3", "w2", "w5", "w1"])
        XCTAssertEqual(faces.map(\.pinned), [false, true, false, false, false])
    }
}
