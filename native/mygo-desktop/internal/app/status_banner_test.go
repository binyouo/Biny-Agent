package app

import (
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func TestStatusBannerActions(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(state *SessionState) {
		state.Conflict = &WriterConflict{SessionID: "s1", OwnerSurface: "tui", OwnerPID: 4321, ConflictKind: "execution", RunID: "run-9"}
	})
	r.want("这个会话正在执行")
	r.want("刷新状态")
	r.wantNo("进程：4321")
	r.click("技术详情")
	r.want("进程：4321")
	r.want("创建聊天分支")
	r.click("创建聊天分支")
	if calls := r.backend.named("duplicateSession"); len(calls) != 1 || calls[0].Args[0] != "p1" || calls[0].Args[1] != "s1" {
		t.Fatalf("branch request: %+v", calls)
	}

	r.state("s1", func(state *SessionState) {
		state.Conflict = nil
		state.RuntimeError = &desk.RuntimeError{Kind: "session_failed", Message: "会话文件损坏", Retryable: true}
	})
	r.want("这个会话暂时打不开")
	r.want("创建聊天分支")
	r.wantNo("打开其他项目")

	r.state("s1", func(state *SessionState) {
		state.RuntimeError = &desk.RuntimeError{Kind: "protocol_mismatch", Message: "协议 3 与 4 不一致", Retryable: true}
	})
	r.want("后台版本不一致")
	r.want("重试")
	r.want("打开其他项目")
	r.click("打开其他项目")
	if calls := r.backend.named("openProject"); len(calls) != 1 {
		t.Fatalf("open project request: %+v", calls)
	}

	workspace := testWorkspace(sessionOne)
	workspace.Project.Missing = true
	r.backend.set("retryRuntime", params{"workspace": workspace})
	r.state("s1", func(state *SessionState) { state.RuntimeError = nil })
	r.store.mergeWorkspace(workspace)
	r.settle()
	r.want("项目文件夹不可用")
	r.want("打开其他项目")

	r.backend.set("retryRuntime", params{"workspace": testWorkspace(sessionOne)})
	r.state("s1", func(state *SessionState) { state.Recovery = &Recovery{CanContinue: true, Paused: true} })
	r.store.mergeWorkspace(testWorkspace(sessionOne))
	r.settle()
	r.want("任务已暂停")
	r.want("继续")
	r.want("打开其他项目")

	r.state("s1", func(state *SessionState) {
		state.Recovery = &Recovery{CanContinue: true, Message: "上次任务已中断"}
	})
	r.settle()
	if r.has("任务已暂停") || r.has("上次任务已中断") {
		t.Fatalf("a failed turn must not be reported as paused: %q", r.Texts())
	}
	r.state("s1", func(state *SessionState) { state.Recovery = &Recovery{Message: "无法安全恢复"} })
	r.settle()
	r.want("上次任务没有完成", "无法安全恢复")
}
