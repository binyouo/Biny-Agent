package app

import (
	"errors"
	"testing"
)

func runtimeFixture(worktree params) params {
	return params{
		"tasks": params{"tasks": []any{
			params{"taskRunId": "t1", "sessionId": "s2", "status": "running", "task": params{"description": "整理接口文档"}, "attempts": []any{params{"runId": "r1"}}},
			params{"taskRunId": "t2", "sessionId": "s1", "parentRunId": "r1", "status": "completed", "task": params{"prompt": "核对字段\n第二行"}},
		}},
		"graphs":       []any{params{"graphId": "g1", "status": "paused", "nodes": []any{params{"status": "completed", "intent": params{"title": "拆分模块"}}, params{"status": "ready"}}}},
		"capabilities": []any{params{}}, "worktrees": []any{worktree},
	}
}

func runtimeRig(t *testing.T, worktree params) *rig {
	t.Helper()
	r := newRig(t, 1100, 800)
	r.backend.set("runtimeProjection", runtimeFixture(worktree))
	one := sessionOne
	one.Isolation = "worktree"
	r.ready(one, sessionTwo)
	r.open("s1", 1)
	r.store.OpenRuntime()
	r.settle()
	return r
}

func (r *rig) mutations(operation string) []*call {
	var found []*call
	for _, c := range r.backend.named("runtimeMutation") {
		if c.Args[1] == operation {
			found = append(found, c)
		}
	}
	return found
}

func TestRuntimeViewTasksAndWorktree(t *testing.T) {
	r := runtimeRig(t, params{"sessionId": "s1", "status": "active", "exists": true})
	r.want("任务 2 · 任务流 1")
	r.want("核对字段")
	r.want("拆分模块 等 2 步")
	r.want("已暂停 · 1/2")
	r.shot("runtime-view")

	r.click("取消任务：整理接口文档")
	if calls := r.mutations("task.cancel"); len(calls) != 1 || calls[0].Args[2].(map[string]any)["taskRunId"] != "t1" {
		t.Fatalf("取消的任务不对：%#v", calls)
	}
	r.click("恢复任务流：拆分模块 等 2 步")
	if len(r.mutations("graph.resume")) != 1 {
		t.Error("暂停的任务流应能恢复")
	}

	// 合并前要确认；失败后说明原因并保留工作树。
	r.backend.set("runtimeMutation", errors.New("worktree has uncommitted changes"))
	r.click("合并到项目")
	if len(r.mutations("worktree.merge")) != 0 {
		t.Fatal("确认前不应合并")
	}
	r.shot("runtime-view-merge")
	r.click("确认合并")
	merged := r.mutations("worktree.merge")
	if len(merged) != 1 || merged[0].Args[2].(map[string]any)["sessionId"] != "s1" || merged[0].Args[2].(map[string]any)["deleteAfter"] != true {
		t.Fatalf("合并参数不对：%#v", merged)
	}
	r.want("隔离工作树有未提交改动，已保留；请先手动处理后再试。")

	// 问题出在项目目录时不能说成工作树的问题。
	for reason, message := range map[string]string{
		"The target checkout has uncommitted changes; merge was not started.":                                "项目目录有未提交改动，没有开始合并；请先提交或处理项目目录里的改动。",
		"Worktree s1 was created from main, but the main checkout is now on feature; merge was not started.": "项目目录已切换到别的分支，没有开始合并；请先切回创建工作树时所在的分支。",
	} {
		r.backend.set("runtimeMutation", errors.New(reason))
		r.click("合并到项目")
		r.click("确认合并")
		r.want(message)
	}
}

func TestRuntimeViewWorktreeStates(t *testing.T) {
	r := runtimeRig(t, params{"sessionId": "s1", "status": "merged", "exists": true, "mergedIntoBase": true})
	r.wantNo("合并到项目")
	r.click("清理隔离环境")
	r.click("确认清理")
	if removed := r.mutations("worktree.remove"); len(removed) != 1 || removed[0].Args[2].(map[string]any)["deleteBranch"] != true {
		t.Fatalf("已合并的工作树应连同分支清理：%#v", removed)
	}
	for _, status := range []params{{"exists": false}, {"exists": true, "dirty": true}, {"exists": true, "status": "conflicted"}, {"exists": true, "status": "orphaned"}} {
		status["sessionId"] = "s1"
		r.backend.set("runtimeProjection", runtimeFixture(status))
		r.click("刷新后台运行状态")
		r.wantNo("合并到项目")
		r.wantNo("清理隔离环境")
	}
}

func TestTaskTreeKeepsEveryTask(t *testing.T) {
	attempt := func(id string) []struct{ RunID string } { return []struct{ RunID string }{{id}} }
	rows := taskTree([]runtimeTask{
		{TaskRunID: "child", ParentRunID: "r-parent", Attempts: attempt("r-child")},
		{TaskRunID: "leaf", ParentRunID: "r-child"},
		{TaskRunID: "parent", ParentRunID: "elsewhere", Attempts: attempt("r-parent")},
	})
	want := map[string]int{"parent": 0, "child": 1, "leaf": 2}
	if len(rows) != 3 {
		t.Fatalf("任务数量不对：%d", len(rows))
	}
	for _, row := range rows {
		if row.depth != want[row.TaskRunID] {
			t.Errorf("%s 的层级是 %d", row.TaskRunID, row.depth)
		}
	}
}
