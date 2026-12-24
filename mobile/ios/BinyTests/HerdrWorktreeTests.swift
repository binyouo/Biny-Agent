import XCTest
@testable import Biny

/// A herdr workspace in a git repository says so, with the worktree choice
/// its computer remembers (electron/herdr/worktree.ts); an older Mac says
/// neither, and the switch stays hidden.
@MainActor
final class HerdrWorktreeTests: XCTestCase {
    func testWorkspaceWorktree() {
        let snap = HerdrSnapshot(.object([
            "workspaces": .array([
                .object(["workspace_id": "w1", "label": "biny", "tab_count": 1, "git_repo": true,
                         "worktree_setting": .object(["on": true, "base": "develop"])]),
                .object(["workspace_id": "w2", "label": "notes", "tab_count": 1, "git_repo": true,
                         "worktree_setting": .object(["on": false, "base": .null])]),
                .object(["workspace_id": "w3", "label": "old", "tab_count": 1]),
            ]),
        ]))
        XCTAssertEqual(snap.workspace("w1")?.gitRepo, true)
        XCTAssertEqual(snap.workspace("w1")?.worktree, WorktreeSetting(on: true, base: "develop"))
        XCTAssertEqual(snap.workspace("w2")?.worktree, WorktreeSetting(), "no base: the default branch")
        XCTAssertEqual(snap.workspace("w3")?.gitRepo, false, "an older Mac doesn't say")
        XCTAssertEqual(snap.workspace("w3")?.worktree, WorktreeSetting())
        XCTAssertEqual(snap.scoped("mac2").workspaces.first?.worktree, WorktreeSetting(on: true, base: "develop"), "another computer's keep theirs")
    }
}
