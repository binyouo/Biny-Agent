import XCTest
@testable import Biny

/// The old herdr's workspace and Herdr Core's of the same name show as one,
/// as on the Mac, while the chats move from one to the other.
@MainActor
final class HerdrFoldSpacesTests: XCTestCase {
    func testSameNamedWorkspacesShowAsOne() {
        let snap = HerdrSnapshot(.object([
            "workspaces": .array([
                .object(["workspace_id": "w1", "label": "biny", "tab_count": 2]),
                .object(["workspace_id": "w2", "label": "magpie", "tab_count": 1]),
                .object(["workspace_id": "hc:a", "label": "biny", "tab_count": 1]),
                .object(["workspace_id": "hc:b", "label": "biny", "tab_count": 3]),
                .object(["workspace_id": "w3", "label": "glean", "tab_count": 1]),
            ]),
            "tabs": .array([
                .object(["tab_id": "t1", "workspace_id": "w1", "label": "old"]),
                .object(["tab_id": "t2", "workspace_id": "hc:a", "label": "new"]),
                .object(["tab_id": "t3", "workspace_id": "w2", "label": "other"]),
            ]),
            "panes": .array([
                .object(["pane_id": "p1", "workspace_id": "w1", "tab_id": "t1"]),
                .object(["pane_id": "p2", "workspace_id": "hc:a", "tab_id": "t2"]),
            ]),
        ]))
        XCTAssertEqual(snap.workspaces.map(\.id), ["hc:b", "w2", "w3"], "the fullest of Herdr Core's, where the first stood; a name only the old herdr has stays")
        let biny = snap.workspaces[0]
        XCTAssertEqual(biny.label, "biny")
        XCTAssertEqual(biny.tabCount, 6)
        XCTAssertEqual(Set(biny.ids), ["hc:b", "w1", "hc:a"])
        XCTAssertEqual(snap.tabs(in: biny).map(\.id), ["t1", "t2"])
        XCTAssertEqual(snap.panes.map(\.workspaceID), ["hc:b", "hc:b"])
        XCTAssertEqual(snap.workspace("w1")?.id, "hc:b", "an old id finds the one it went into")
    }
}
