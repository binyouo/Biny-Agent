package app

import (
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestReferenceNavigation(t *testing.T) {
	r := started(t)
	r.open("s1", 1, userRow("m1", "当前消息"))
	r.backend.holdOp("referenceResolve")
	r.store.openLink("biny://thread/s1/message/m1")
	r.settle()
	r.store.openLink("biny://snippet/from-s2")
	r.settle()
	r.answer("referenceResolve", 1, params{"kind": "snippet", "threadId": "s2", "messageId": "old"}, nil)
	r.answer("referenceResolve", 0, params{"kind": "message", "threadId": "s1", "messageId": "m1"}, nil)
	r.backend.holdOp("session.earlier")
	rows := []RowData{}
	for i := range 70 {
		id := fmt.Sprintf("id-%d", i)
		rows = append(rows, userRow(id, id))
	}
	r.timeline("s2", 2, 1, params{"reset": true, "stored": true, "rows": rows})
	r.settle()
	calls := r.backend.named("session.earlier")
	if len(calls) != 1 || calls[0].Params["target"] != "old" || calls[0].Params["sessionId"] != "s2" {
		t.Fatalf("找不到之前的回复 %+v", calls)
	}
	order := []string{"reply"}
	for _, row := range rows {
		order = append(order, row.Key)
	}
	r.timeline("s2", 2, 2, params{"order": order, "rows": []RowData{{Key: "reply", Kind: "assistant", Turn: "t", MessageID: "old", Text: "较早的回复", Done: true}}})
	r.answer("session.earlier", 0, nil, nil)
	r.Advance(500 * time.Millisecond)
	r.want("较早的回复")
	if r.store.referenceTarget.Peek().message != "old" {
		t.Fatal("没有定位原回复")
	}
	r.Advance(3 * time.Second)
	if r.store.referenceTarget.Peek().message != "" {
		t.Fatal("高亮没有清除")
	}
	r.store.openSource("p1", "s2", "id-68")
	r.Advance(500 * time.Millisecond)
	r.want("id-68")
}

func TestReferenceDateDetail(t *testing.T) {
	r := newRig(t, 1180, 880)
	r.ready(sessionOne, sessionTwo)
	r.open("s1", 1, userRow("m1", "原消息"))
	const uri = "biny://date/2026-01-01"
	r.backend.set("referenceResolve", params{"kind": "date", "uri": uri})
	r.backend.set("referenceDateDetail", params{
		"range":         params{"startDate": "2026-01-01", "endDate": "2026-01-02", "timeZone": "Asia/Shanghai"},
		"conversations": []params{{"sessionId": "s1", "messageId": "m1", "time": "10:00", "quote": "当日对话"}},
		"facts":         []params{{"title": "示例工作", "state": "完成", "sourceUri": "session://s1/m1", "quote": "当日事实"}},
		"scheduled":     []params{{"name": "应用验收", "status": "就绪"}}, "runs": []params{{"kind": "例行检查", "status": "成功"}},
	})
	r.backend.holdOp("referenceIndexOriginal")
	r.backend.set("referenceDateCalendar", params{"events": []params{{"title": "日历会议"}}})
	open := func() { r.store.openLink(uri); r.settle(); r.Advance(time.Second); r.settle(); r.want("当日对话") }
	open()
	for _, label := range []string{"示例工作", "应用验收", "例行检查", "读取本机日历"} {
		r.want(label)
	}
	if len(r.backend.named("referenceDateCalendar")) != 0 {
		t.Fatal("日历被自动访问")
	}
	r.shot("mygo-date")
	r.click("索引会话 s1 的原文")
	r.click("取消索引")
	calls, cancels := r.backend.named("referenceIndexOriginal"), r.backend.named("referenceCancelIndex")
	if len(calls) != 1 || len(cancels) != 1 || calls[0].Args[1] != "s1" || calls[0].Args[2] != cancels[0].Args[0] {
		t.Fatalf("取消了错误的任务 %v %v", calls, cancels)
	}
	r.answer("referenceIndexOriginal", 0, params{"indexedMessages": 9}, nil)
	r.wantNo("已索引 9")
	r.click("索引会话 s1 的原文")
	r.answer("referenceIndexOriginal", 1, params{"indexedMessages": 3}, nil)
	r.want("已索引 3")
	if len(r.backend.named("referenceDateDetail")) != 2 {
		t.Fatal("索引后详情未刷新")
	}
	r.Scroll(ui.Point{X: 590, Y: 440}, 0, 500)
	r.Advance(time.Second)
	r.click("读取本机日历")
	r.want("日历会议")
	r.Scroll(ui.Point{X: 590, Y: 440}, 0, -500)
	r.Advance(time.Second)
	r.click("索引会话 s1 的原文")
	r.KeyPress(0, ui.KeyEscape)
	r.Advance(time.Second)
	r.settle()
	if len(r.backend.named("referenceCancelIndex")) != 2 {
		t.Fatal("关闭未取消索引")
	}
	open()
	r.click("10:00")
	if r.store.referenceTarget.Peek().message != "m1" {
		t.Fatal("没有跳到原文")
	}
}

func TestReferenceToSplitReplyAndMissingHistory(t *testing.T) {
	r := started(t)
	r.open("s1", 1, RowData{Key: "reply", Kind: "assistant", Turn: "t", Text: "拆分回复", Done: true}, RowData{Key: "actions", Kind: "actions", Turn: "t", MessageID: "m2"})
	r.store.openSource("p1", "s1", "m2")
	r.settle()
	if r.store.referenceTarget.Peek().message != "m2" {
		t.Fatal("操作栏编号未定位到正文")
	}
	r.store.hasEarlier.Set(true)
	r.store.openSource("p1", "s1", "removed")
	r.settle()
	r.want("未在当前会话找到原消息")
	if r.store.referenceTarget.Peek().message != "" {
		t.Fatal("已删除的来源不应保留高亮")
	}
}

func TestRepeatedReferenceLocation(t *testing.T) {
	r := started(t)
	rows := []RowData{userRow("target", "原问题")}
	for i := range 60 {
		id := fmt.Sprintf("later-%d", i)
		rows = append(rows, userRow(id, id))
	}
	r.open("s1", 1, rows...)
	locate := func() {
		r.store.openSource("p1", "s1", "target")
		r.settle()
		r.Advance(500 * time.Millisecond)
		r.want("原问题")
	}
	locate()
	r.store.toEnd.Set(r.store.toEnd.Peek() + 1)
	r.settle()
	r.Advance(500 * time.Millisecond)
	r.want("later-59")
	locate()
	r.Advance(1200 * time.Millisecond)
	if r.store.referenceTarget.Peek().message != "target" {
		t.Fatal("上次定位提前清除了本次高亮")
	}
	r.Advance(2 * time.Second)
	if r.store.referenceTarget.Peek().message != "" {
		t.Fatal("高亮未按时清除")
	}
}

func TestStaleMessageReferenceAfterReturn(t *testing.T) {
	for _, op := range []string{"referenceForMessage", "referenceCaptureSelectionQuote"} {
		t.Run(op, func(t *testing.T) {
			r := started(t)
			r.open("s1", 1, userRow("m1", "原问题"))
			r.backend.set("referenceForMessage", reference{Kind: "message", Label: "原问题", URI: "biny://thread/s1/message/m1"})
			r.backend.holdOp(op)
			if op == "referenceForMessage" {
				r.store.referenceMessage("m1")
			} else {
				r.store.quoteMessage("m1", "问题")
			}
			r.settle()
			r.open("s2", 2, userRow("m2", "新对话"))
			r.open("s1", 3, userRow("m1", "原问题"))
			r.answer(op, 0, reference{Kind: "snippet", Label: "过期结果", URI: "biny://snippet/stale"}, nil)
			if got := r.input(); got != "" {
				t.Fatalf("过期引用污染新草稿 %q", got)
			}
		})
	}
}
