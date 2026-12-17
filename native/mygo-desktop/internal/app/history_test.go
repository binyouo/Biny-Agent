package app

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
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
	r.backend.mu.Lock()
	r.backend.hold["message.version"] = true
	r.backend.mu.Unlock()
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
	r.backend.mu.Lock()
	r.backend.hold["duplicateSession"] = true
	r.backend.mu.Unlock()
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
	r.backend.mu.Lock()
	r.backend.hold["importSession"] = true
	r.backend.mu.Unlock()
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
	r.open("s1", 1, RowData{Kind: "assistant", Turn: "u", Key: "u/text", Text: "**Hello**", Done: true}, RowData{Kind: "actions", Turn: "u", Key: "u/actions", MessageID: "a", Tokens: "输入 12"})
	r.store.applyResponse(json.RawMessage(`{"showTokenUsage":false,"markdown":false,"singleDollarMath":false,"openLinksInBrowser":true}`))
	r.settle()
	r.want("**Hello**")
	r.click("回复操作")
	r.wantNo("令牌用量")
	r.click("执行详情")
	if calls := r.backend.named("turn.trace"); len(calls) != 1 || calls[0].Params["turn"] != "u" {
		t.Fatal(calls)
	}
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
