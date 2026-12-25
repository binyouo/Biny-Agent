import XCTest
@testable import Biny

/// The snapshot's lookups go through an index kept with its arrays; it has
/// to follow every change to them, and take no part in equality.
final class HerdrSnapshotIndexTests: XCTestCase {
    private func snapshot() -> HerdrSnapshot {
        HerdrSnapshot(.object([
            "workspaces": .array([.object(["workspace_id": "w1", "label": "biny"]), .object(["workspace_id": "w2", "label": "herdr"])]),
            "tabs": .array([
                .object(["tab_id": "t1", "workspace_id": "w1"]),
                .object(["tab_id": "t2", "workspace_id": "w2"]),
                .object(["tab_id": "t3", "workspace_id": "w1"]),
            ]),
            "panes": .array([
                .object(["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1"]),
                .object(["pane_id": "p2", "workspace_id": "w2", "tab_id": "t2"]),
                .object(["pane_id": "p3", "workspace_id": "w1", "tab_id": "t1"]),
            ]),
        ]))
    }

    func testLookupsKeepHerdrsOrder() {
        let s = snapshot()
        XCTAssertEqual(s.tabs(in: s.workspaces[0]).map(\.id), ["t1", "t3"])
        XCTAssertEqual(s.panes(in: s.tabs[0]).map(\.id), ["p1", "p3"])
        XCTAssertEqual(s.panes(in: s.tabs[2]).map(\.id), [])
        XCTAssertEqual(s.pane("p2")?.tabID, "t2")
        XCTAssertEqual(s.tab("t3")?.workspaceID, "w1")
        XCTAssertNil(s.pane("nope"))
    }

    func testIndexFollowsChanges() {
        var s = snapshot()
        s.panes[1].tabID = "t3"
        XCTAssertEqual(s.panes(in: s.tabs[2]).map(\.id), ["p2"])
        XCTAssertEqual(s.panes(in: s.tabs[1]).map(\.id), [])
        s.panes.remove(at: 0)
        XCTAssertNil(s.pane("p1"))
        XCTAssertEqual(s.pane("p3")?.id, "p3")
        s.tabs = s.tabs.reversed()
        XCTAssertEqual(s.tabs(in: s.workspaces[0]).map(\.id), ["t3", "t1"])
        var fresh = HerdrSnapshot()
        fresh.tabs = s.tabs
        fresh.panes = s.panes
        XCTAssertEqual(fresh.tab("t2")?.id, "t2")
    }

    func testEqualityIgnoresTheIndex() {
        var a = snapshot()
        let b = snapshot()
        a.panes = Array(b.panes) // a write rebuilds the index
        XCTAssertEqual(a, b)
        a.panes[0].tabID = "t3"
        XCTAssertNotEqual(a, b)
    }
}
