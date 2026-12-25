import XCTest
@testable import Biny

/// Closing a workspace's last tab leaves a terminal in its folder, so the
/// workspace stays (Discord: INNOKSADK).
@MainActor
final class KeepWorkspaceTests: XCTestCase {
    private func tab(_ id: String, _ ws: String) -> HerdrTab {
        HerdrTab(JSONValue.parse(#"{"tab_id":"\#(id)","workspace_id":"\#(ws)"}"#)!)!
    }

    private func pane(_ id: String, _ tab: String, _ ws: String, _ cwd: String) -> HerdrPane {
        HerdrPane(JSONValue.parse(#"{"pane_id":"\#(id)","tab_id":"\#(tab)","workspace_id":"\#(ws)","cwd":"\#(cwd)"}"#)!)!
    }

    /// Closing the terminal that kept a workspace doesn't open another
    /// (Discord: xiaoyumuxi).
    func testOnlyAChatTabRunsAnAgent() {
        var snap = HerdrSnapshot.empty
        snap.tabs = [tab("t1", "w1"), tab("t2", "w2")]
        snap.panes = [
            HerdrPane(JSONValue.parse(#"{"pane_id":"p1","tab_id":"t1","workspace_id":"w1","agent":"claude"}"#)!)!,
            pane("p2", "t2", "w2", "/src/b"),
        ]
        XCTAssertTrue(AgentsModel.tabRunsAgent(snap, "t1"))
        XCTAssertFalse(AgentsModel.tabRunsAgent(snap, "t2"))
    }

    func testLastTabKeepsItsWorkspace() {
        var snap = HerdrSnapshot.empty
        snap.tabs = [tab("t1", "w1"), tab("t2", "w2"), tab("t3", "w2")]
        snap.panes = [pane("p1", "t1", "w1", "/src/app"), pane("p2", "t2", "w2", "/src/b"), pane("p3", "t3", "w2", "/src/b")]
        let keep = AgentsModel.keepWorkspaceParams(snap, snap.tabs[0])
        XCTAssertEqual(keep?["workspace_id"]?.string, "w1")
        XCTAssertEqual(keep?["cwd"]?.string, "/src/app")
        XCTAssertNil(AgentsModel.keepWorkspaceParams(snap, snap.tabs[1]))
    }

    func testWorkspaceFolderAnchoredOverDriftedPaneCwd() {
        let json = JSONValue.parse(#"""
        {
            "workspaces": [
                {"workspace_id": "hc:sp1", "label": "project", "folder": "/Users/me/project", "tab_count": 1},
                {"workspace_id": "w-legacy", "label": "legacy", "tab_count": 1}
            ],
            "tabs": [
                {"tab_id": "hc:t1", "workspace_id": "hc:sp1", "number": 1},
                {"tab_id": "t-leg", "workspace_id": "w-legacy", "number": 1}
            ],
            "panes": [
                {"pane_id": "hc:p1", "tab_id": "hc:t1", "workspace_id": "hc:sp1", "cwd": "/Users/me/project/output"},
                {"pane_id": "p-leg", "tab_id": "t-leg", "workspace_id": "w-legacy", "cwd": "/Users/me/legacy"}
            ]
        }
        """#)!
        let snap = HerdrSnapshot(json)
        let sp1 = snap.workspace("hc:sp1")!
        XCTAssertEqual(sp1.folder, "/Users/me/project")
        XCTAssertEqual(sp1.shortFolder, "~/project")
        XCTAssertEqual(snap.workspaceFolder(for: sp1), "/Users/me/project")
        let keep = AgentsModel.keepWorkspaceParams(snap, snap.tabs[0])
        XCTAssertEqual(keep?["cwd"]?.string, "/Users/me/project")

        let legacy = snap.workspace("w-legacy")!
        XCTAssertNil(legacy.folder)
        XCTAssertEqual(snap.workspaceFolder(for: legacy), "/Users/me/legacy")

        // Editing the workspace folder explicitly updates reported folder and new-tab default cwd.
        let editedJSON = JSONValue.parse(#"""
        {
            "workspaces": [
                {"workspace_id": "hc:sp1", "label": "project-v2", "folder": "/Users/me/project-v2", "tab_count": 1}
            ],
            "tabs": [
                {"tab_id": "hc:t1", "workspace_id": "hc:sp1", "number": 1}
            ],
            "panes": [
                {"pane_id": "hc:p1", "tab_id": "hc:t1", "workspace_id": "hc:sp1", "cwd": "/Users/me/project/output"}
            ]
        }
        """#)!
        let edited = HerdrSnapshot(editedJSON)
        let sp1Edited = edited.workspace("hc:sp1")!
        XCTAssertEqual(sp1Edited.folder, "/Users/me/project-v2")
        XCTAssertEqual(sp1Edited.shortFolder, "~/project-v2")
        XCTAssertEqual(edited.workspaceFolder(for: sp1Edited), "/Users/me/project-v2")
        XCTAssertEqual(AgentsModel.keepWorkspaceParams(edited, edited.tabs[0])?["cwd"]?.string, "/Users/me/project-v2")
    }

    func testFoldSpacesKeepsDistinctFoldersSeparate() {
        let json = JSONValue.parse(#"""
        {
            "workspaces": [
                {"workspace_id": "hc:a", "label": "api", "folder": "/Users/me/work/api", "tab_count": 2},
                {"workspace_id": "hc:b", "label": "api", "folder": "/Users/me/personal/api", "tab_count": 1},
                {"workspace_id": "hc:c", "label": "api", "folder": "/Users/me/work/api/", "tab_count": 3},
                {"workspace_id": "w-old", "label": "biny", "tab_count": 1},
                {"workspace_id": "hc:d", "label": "biny", "folder": "/Users/me/biny", "tab_count": 2}
            ],
            "tabs": [
                {"tab_id": "hc:t1", "workspace_id": "hc:a", "number": 1},
                {"tab_id": "hc:t2", "workspace_id": "hc:b", "number": 1},
                {"tab_id": "hc:t3", "workspace_id": "hc:c", "number": 1}
            ],
            "panes": [
                {"pane_id": "hc:p1", "tab_id": "hc:t1", "workspace_id": "hc:a", "cwd": "/Users/me/work/api"},
                {"pane_id": "hc:p2", "tab_id": "hc:t2", "workspace_id": "hc:b", "cwd": "/Users/me/personal/api"},
                {"pane_id": "hc:p3", "tab_id": "hc:t3", "workspace_id": "hc:c", "cwd": "/Users/me/work/api"}
            ]
        }
        """#)!
        let snap = HerdrSnapshot(json)
        XCTAssertEqual(snap.workspaces.map(\.id), ["hc:c", "hc:b", "hc:d"])
        XCTAssertEqual(snap.workspaces[0].also, ["hc:a"])
        XCTAssertEqual(snap.workspaces[1].also, [])
        XCTAssertEqual(snap.workspaces[2].also, ["w-old"])
        XCTAssertEqual(snap.tabs(in: snap.workspaces[1]).map(\.id), ["hc:t2"])
        XCTAssertEqual(snap.tabs(in: snap.workspaces[0]).map(\.id), ["hc:t1", "hc:t3"])
    }
}
