package app

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
	"github.com/egoist/mygo/ui"
)

func TestVersionNavigationAndLateReplyID(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	actions := params{"retry": "u", "version": params{"count": 2, "index": 1}}
	update := func(seq int) {
		r.timeline("s1", 1, seq, params{"rows": []any{params{"key": "u/actions", "turn": "u", "kind": "actions", "actions": actions}}})
		r.settle()
	}
	update(2)
	r.wantNo("上一版回复")
	r.wantNo("重新生成")
	actions["messageId"] = "a2"
	actions["retry"] = "a2"
	update(3)
	r.want("2 / 2")
	r.backend.holdOp("message.version")
	r.click("上一版回复")
	r.store.historyAction("message.version", "a2", params{"direction": "prev"})
	sent := r.backend.named("message.version")
	if len(sent) != 1 || sent[0].Params["messageId"] != "a2" || sent[0].Params["direction"] != "prev" {
		t.Fatalf("切换请求异常 %v", sent)
	}
	r.answer("message.version", 0, nil, nil)
	actions["messageId"] = "a1"
	actions["retry"] = "a1"
	actions["version"] = params{"count": 2, "index": 0}
	update(4)
	r.click("下一版回复")
	if got := r.backend.named("message.version"); len(got) != 2 || got[1].Params["messageId"] != "a1" {
		t.Fatal(got)
	}
	r.answer("message.version", 1, nil, nil)
}

func TestBranchDoesNotStealNavigation(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.holdOp("duplicateSession")
	ref := r.store.here()
	r.store.BranchSession(ref)
	r.store.BranchSession(ref)
	r.settle()
	if len(r.backend.named("duplicateSession")) != 1 {
		t.Fatal("重复提交")
	}
	r.open("s2", 2)
	r.answer("duplicateSession", 0, desk.Workspace{SelectedSessionID: "child"}, nil)
	if r.store.here().SessionID != "s2" || len(r.backend.named("session.open")) != 2 {
		t.Fatal("迟到的分支抢走了用户刚打开的会话")
	}
}

func TestSessionImportCancelledOrOutdated(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.holdOp("importSession")
	project := r.store.here().ProjectID
	r.store.ImportSession(project)
	r.settle()
	r.answer("importSession", 0, nil, nil)
	if r.store.here().SessionID != "s1" || len(r.backend.named("session.open")) != 1 {
		t.Fatal("取消导入后不应切换会话")
	}
	r.store.ImportSession(project)
	r.settle()
	r.open("s2", 2)
	r.answer("importSession", 1, desk.Workspace{SelectedSessionID: "imported"}, nil)
	if r.store.here().SessionID != "s2" || len(r.backend.named("session.open")) != 2 {
		t.Fatal("迟到的导入结果抢走了用户刚打开的会话")
	}
}

func TestReplyPreferencesAndActions(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.timeline("s1", 1, 2, params{"rows": []any{
		params{"kind": "assistant", "turn": "u", "key": "u/text", "text": "**Hello**", "done": true},
		params{"kind": "actions", "turn": "u", "key": "u/actions", "actions": params{
			"messageId": "a",
			"usage":     []any{params{"label": "输入", "value": "12"}},
			"finish":    params{"reason": "stop", "tone": "ok"},
		}},
	}})
	r.store.applyResponse(json.RawMessage(`{"showTokenUsage":false,"markdown":false,"singleDollarMath":false,"openLinksInBrowser":true}`))
	r.settle()
	r.want("**Hello**")
	r.click("回复操作")
	r.want("上下文")
	r.want("0 个工具")
	r.wantNo("用量")
	r.want("结束原因")
	r.want("stop")
	r.backend.set("turn.trace", params{"model": "mock/model", "reason": "error", "tone": "error", "source": "step", "totals": "2 步 · 3.0s · 1.2k tok · ctx 900", "steps": []any{
		params{"tool": true, "reason": "tool-calls", "tone": "tool", "usage": "in 800 · out 40 · 1.0s", "calls": []string{"执行命令", "读取文件"}, "preview": "先看目录，再读配置。"},
		params{"reason": "error", "tone": "error", "usage": "in 900 · out — · 2.0s", "calls": []string{}, "error": "请求超时"},
	}})
	r.click("执行详情")
	if calls := r.backend.named("turn.trace"); len(calls) != 1 || calls[0].Params["turn"] != "u" {
		t.Fatal(calls)
	}
	for _, text := range []string{"mock/model", "2 步 · 3.0s", "取自最后一步", "tool-calls", "执行命令、读取文件", "先看目录", "请求超时"} {
		r.want(text)
	}
	r.Advance(time.Second)
	r.shot("trace-dialog")
}

func TestReplyMenuContextUsageAndFinishReason(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.timeline("s1", 1, 2, params{"rows": []any{
		params{"kind": "assistant", "turn": "u", "key": "u/text", "text": "Reply", "done": true},
		params{"kind": "actions", "turn": "u", "key": "u/actions", "actions": params{
			"messageId": "a1",
			"tools":     []string{"Bash", "Edit"},
			"skills":    []string{"review"},
			"memory":    "已跳过",
			"usage":     []any{params{"label": "输入", "value": "1,234"}, params{"label": "输出", "value": "56"}},
			"finish":    params{"reason": "stop", "tone": "ok"},
		}},
	}})
	r.settle()
	r.click("回复操作")
	r.want("上下文")
	r.want("2 个工具 · 1 个技能")
	r.want("用量")
	r.want("结束原因")
	r.want("stop")

	r.click("上下文")
	r.want("Bash")
	r.want("Edit")
	r.want("1 个技能")
	r.want("review")
	r.want("记忆召回")
	r.want("已跳过")
	r.KeyPress(0, ui.KeyEscape)
	r.settle()
	r.wantNo("记忆召回")

	r.click("用量")
	r.want("1,234")
	r.want("56")
	r.KeyPress(0, ui.KeyEscape)
	r.settle()
	r.wantNo("1,234")

	// 结束原因为纯展示行，点击后不应关闭菜单或触发额外请求。
	r.click("结束原因 stop")
	r.want("复制为 Markdown")

	// 空轮次仍保留上下文入口并展示“未调用工具”，隐藏用量和结束原因。
	r.KeyPress(0, ui.KeyEscape)
	r.settle()
	r.open("s2", 2)
	r.timeline("s2", 2, 2, params{"rows": []any{
		params{"kind": "assistant", "turn": "u2", "key": "u2/text", "text": "Empty", "done": true},
		params{"kind": "actions", "turn": "u2", "key": "u2/actions", "actions": params{"messageId": "a2"}},
	}})
	r.settle()
	r.click("回复操作")
	r.want("上下文")
	r.want("0 个工具")
	r.wantNo("用量")
	r.wantNo("结束原因")
	r.click("上下文")
	r.want("未调用工具")
}

func BenchmarkTimelineAppend(b *testing.B) {
	for _, count := range []int{40, 10000} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			s := &Store{project: ui.NewSignal("p"), session: ui.NewSignal("s"), rows: ui.NewSignalFunc[[]*Row](nil, nil), hasEarlier: ui.NewSignal(false)}
			rows := make([]RowData, count)
			for i := range rows {
				rows[i] = RowData{Key: fmt.Sprint(i), Kind: "assistant", Text: "text"}
			}
			s.applyTimeline(TimelineFrame{ProjectID: "p", SessionID: "s", Reset: true, Rows: rows})
			f := TimelineFrame{ProjectID: "p", SessionID: "s"}
			var appendFrame TimelineFrame
			if err := json.Unmarshal([]byte(`{"append":[{"key":"0","text":"x"}]}`), &appendFrame); err != nil {
				b.Fatal(err)
			}
			f.Append = appendFrame.Append
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				f.Seq = i + 1
				s.applyTimeline(f)
				s.rowIndex["0"].text.Set("text")
			}
		})
	}
}

func TestOpenedSessionClearsOnlyItsUnreadIndicator(t *testing.T) {
	r := newRig(t, 1180, 760)
	a, b := sessionOne, sessionTwo
	a.Unread, b.Unread = true, true
	r.ready(a, b)
	ref := desk.SessionRef{ProjectID: "p1", SessionID: "s1"}
	r.store.OpenSession(ref)
	r.settle()
	if session, _ := r.store.catalog.session(ref); !session.Unread {
		t.Fatal("打开完成前不能清除未读")
	}
	r.timeline("s1", 1, 1, params{"reset": true, "rows": []RowData{userRow("m1", "test")}})
	if session, _ := r.store.catalog.session(ref); session.Unread {
		t.Fatal("已打开的会话仍标记未读")
	}
	if other, _ := r.store.catalog.session(desk.SessionRef{ProjectID: "p1", SessionID: "s2"}); !other.Unread {
		t.Fatal("清除了另一会话的未读")
	}
	if len(r.backend.named("markSessionRead")) != 0 {
		t.Fatal("openSession 已负责持久化，不应重复写入")
	}
}

func TestGitPanelUpdatesProjectBranchAndDirtyFlag(t *testing.T) {
	r := started(t)
	r.backend.set("projectGitStatus", params{"branch": "feature", "files": []params{{"path": "README.md", "status": " M"}}})
	r.store.panels.Show(panels.Commit)
	r.settle()
	project := r.store.workspace.Peek().Project
	summary, _ := r.store.catalog.project("p1")
	if project.Branch != "feature" || !project.Dirty || summary != project {
		t.Fatalf("标题栏与 Git 面板不同步：%+v %+v", project, summary)
	}

	project.Branch = "next"
	r.backend.set("switchProjectBranch", desk.Workspace{Project: project})
	r.backend.set("projectGitStatus", params{"branch": "next"})
	r.store.branches.change("switchProjectBranch", "p1", "next", "已切换到分支", func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	})
	r.settle()
	if len(r.backend.named("projectGitStatus")) != 2 || r.store.workspace.Peek().Project.Dirty {
		t.Fatal("从标题栏切换分支后，提交面板没有重新读取变更")
	}
}

func TestImportNotificationRefreshesSessionCatalog(t *testing.T) {
	r := started(t)
	r.event(params{"type": "desktop", "method": "applicationImportsChanged", "payload": params{
		"projects": []params{{"projectId": "p1", "sessionIds": []string{"imported"}}},
	}})
	entry := r.store.catalog.refresh["p1"]
	if entry == nil || !entry.extra["imported"] {
		t.Fatal("未刷新导入会话")
	}
}
