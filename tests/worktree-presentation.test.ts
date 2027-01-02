import assert from "node:assert/strict";
import { formatTuiWorktreeError, tuiWorktreeActionDescription, tuiWorktreeActionLabel, tuiWorktreeView } from "../src/tui/worktreePresentation.js";

// 刚建好的工作树和项目分支停在同一个提交上，没有内容合并过。
const untouched = { sessionId: "session-new", status: "active" as const, exists: true, dirty: false, mergedIntoBase: true, unchanged: true };
assert.equal(tuiWorktreeView(untouched).label, "no commits yet");

// 读不了或切到别的分支时没有能成功的操作。
for (const [problem, label] of [["unreadable", "status unavailable"], ["off-branch", "on another branch"]] as const) {
  const status = { sessionId: "session-problem", status: "active" as const, exists: true, dirty: false, mergedIntoBase: false, problem };
  assert.deepEqual([tuiWorktreeView(status).label, tuiWorktreeView(status).actions], [label, []]);
}

const changedAfterMerge = { sessionId: "session-new-commits", status: "merged" as const, exists: true, dirty: false, mergedIntoBase: false };
assert.deepEqual(tuiWorktreeView(changedAfterMerge).actions, ["merge", "remove-worktree"]);

const tuiActive = tuiWorktreeView({
  sessionId: "session-active",
  status: "active",
  exists: true,
  dirty: false,
  mergedIntoBase: false
});
assert.deepEqual(tuiActive.actions, ["merge", "remove-worktree"]);
assert.match(tuiWorktreeActionLabel("remove-worktree"), /keep branch/u);
assert.match(tuiWorktreeActionDescription("merge"), /project base/u);

const tuiDirty = tuiWorktreeView({
  sessionId: "session-dirty",
  status: "active",
  exists: true,
  dirty: true,
  mergedIntoBase: false
});
assert.deepEqual(tuiDirty.actions, [], "脏 worktree 不提供清理入口");

const tuiMerged = tuiWorktreeView({
  sessionId: "session-merged",
  status: "merged",
  exists: true,
  dirty: false,
  mergedIntoBase: true
});
assert.deepEqual(tuiMerged.actions, ["remove-branch"]);
assert.doesNotMatch(
  formatTuiWorktreeError(new Error("Worktree /private/project/.biny/worktrees/wt-session contains uncommitted changes; it was kept.")),
  /\.biny|wt-session/u,
  "TUI worktree error 不得泄漏路径"
);

console.log("worktree presentation tests passed");
