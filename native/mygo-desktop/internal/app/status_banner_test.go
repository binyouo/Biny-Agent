package app

import "testing"

func TestStatusBannerActions(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(state *SessionState) { state.Conflict = "另一个窗口正在写入" })
	r.want("刷新状态")
	r.want("创建聊天分支")
	r.click("创建聊天分支")
	if calls := r.backend.named("duplicateSession"); len(calls) != 1 || calls[0].Args[0] != "p1" || calls[0].Args[1] != "s1" {
		t.Fatalf("branch request: %+v", calls)
	}

	r.state("s1", func(state *SessionState) { state.Conflict = ""; state.RuntimeError = "运行时崩溃" })
	r.want("重试")
	r.want("打开其他项目")
	r.click("打开其他项目")
	if calls := r.backend.named("openProject"); len(calls) != 1 {
		t.Fatalf("open project request: %+v", calls)
	}

	workspace := testWorkspace(sessionOne)
	workspace.Project.Missing = true
	r.backend.set("retryRuntime", params{"workspace": workspace})
	r.state("s1", func(state *SessionState) { state.RuntimeError = "" })
	r.store.mergeWorkspace(workspace)
	r.settle()
	r.want("项目文件夹不可用")
	r.want("打开其他项目")

	r.backend.set("retryRuntime", params{"workspace": testWorkspace(sessionOne)})
	r.state("s1", func(state *SessionState) { state.Recovery = &Recovery{CanContinue: true} })
	r.store.mergeWorkspace(testWorkspace(sessionOne))
	r.settle()
	r.want("任务已暂停")
	r.want("继续")
	r.want("打开其他项目")
}
