package app

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

func replyRig(t *testing.T) *rig {
	t.Helper()
	r := newRig(t, 1000, 700)
	r.backend.set("reply.suggestions", params{"suggestions": []string{"写东西", "改代码", "查资料"}})
	r.ready(sessionOne, sessionTwo)
	r.open("s1", 1, userRow("m1", "你能做什么"), RowData{Key: "m1/t0", Kind: "assistant", Turn: "m1", MessageID: "a1", Text: "有几个方向，想先做哪个？", Done: true})
	r.state("s1", func(*SessionState) {})
	r.settle()
	return r
}

func (r *rig) wantPlaceholder(text string) {
	r.t.Helper()
	field, ok := r.AccessByRole(ui.RoleTextField, "任务输入")
	if !ok || field.Placeholder != text {
		r.t.Fatalf("占位文字应为 %q，得到 %q", text, field.Placeholder)
	}
}

func TestReplySuggestionsSend(t *testing.T) {
	r := replyRig(t)
	calls := r.backend.named("reply.suggestions")
	if len(calls) != 1 || calls[0].Params["messageId"] != "a1" || calls[0].Params["sessionId"] != "s1" {
		t.Fatalf("读取请求不对：%#v", calls)
	}
	r.wantPlaceholder("写东西   Tab ⇥")
	r.want("改代码", "查资料")
	if r.countText("写东西") != 0 {
		t.Error("输入框里的那条不应再出现一次")
	}
	r.shot("reply-suggestions")

	r.backend.holdOp("send")
	r.click("改代码")
	if sent := r.request("send", 0); sent.Params["text"] != "改代码" {
		t.Fatalf("发送的内容不对：%#v", sent.Params)
	}
	r.Advance(1e9)
	r.wantNo("查资料")
	if field, _ := r.AccessByRole(ui.RoleTextField, "任务输入"); strings.Contains(field.Placeholder, "Tab") {
		t.Errorf("发送后不应再提示建议：%q", field.Placeholder)
	}
}

func TestReplySuggestionTab(t *testing.T) {
	r := replyRig(t)
	if err := r.Click("任务输入"); err != nil {
		t.Fatal(err)
	}
	r.Key(0, ui.KeyTab)
	r.settle()
	if got := r.input(); got != "写东西" {
		t.Fatalf("Tab 应填入第一条建议，得到 %q", got)
	}
	if len(r.backend.named("send")) != 0 {
		t.Fatal("Tab 不应直接发送")
	}
	r.want("改代码")
	r.Type("：周报")
	r.Key(0, ui.KeyEnter)
	r.settle()
	if sent := r.request("send", 0); sent.Params["text"] != "写东西：周报" {
		t.Fatalf("发送的内容不对：%#v", sent.Params)
	}
}

func TestReplySuggestionsWaitForIdle(t *testing.T) {
	r := newRig(t, 1000, 700)
	r.backend.holdOp("reply.suggestions")
	r.ready(sessionOne, sessionTwo)
	reply := func(id string, done bool) RowData {
		return RowData{Key: id + "/t0", Kind: "assistant", Turn: id, MessageID: "a-" + id, Text: "回复", Done: done}
	}
	r.open("s1", 1, userRow("m1", "问题"), reply("m1", false))
	r.state("s1", func(s *SessionState) { s.Busy = true })
	r.settle()
	if n := len(r.backend.named("reply.suggestions")); n != 0 {
		t.Fatalf("生成期间不应读取：%d", n)
	}
	r.timeline("s1", 1, 2, map[string]any{"rows": []RowData{reply("m1", true)}})
	r.state("s1", func(*SessionState) {})
	r.request("reply.suggestions", 0)

	// 结果回来前已经有了下一轮，旧选项不能再出现。
	r.timeline("s1", 1, 3, map[string]any{"rows": []RowData{userRow("m2", "下一个问题"), reply("m2", true)}})
	r.request("reply.suggestions", 1)
	r.answer("reply.suggestions", 0, params{"suggestions": []string{"旧选项甲", "旧选项乙"}}, nil)
	r.wantNo("旧选项")
	r.answer("reply.suggestions", 1, params{"suggestions": []string{"新选项甲", "新选项乙"}}, nil)
	r.wantPlaceholder("新选项甲   Tab ⇥")
	r.want("新选项乙")
}
