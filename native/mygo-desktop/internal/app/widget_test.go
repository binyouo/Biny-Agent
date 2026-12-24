package app

import (
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/egoist/mygo/ui"
)

func TestWidgetHostActions(t *testing.T) {
	r := &rig{t: t, posts: make(chan func(), 100), backend: &fakeBackend{hold: map[string]bool{}, results: map[string]any{}}}
	s := NewStore(r.backend, desk.OpenPrefs(""), Platform{OpenURL: func(url string) { r.opened = append(r.opened, url) }}, func(fn func()) { r.posts <- fn })
	r.store = s
	s.project.Set("p1")
	s.session.Set("s1")
	s.browserLinks = false
	h := newWidgetHost(true)
	retried := 0
	r.Tester = ui.NewTester(func() { s.widgetActions(h, func() { retried++ }) }, 540, 100)
	t.Cleanup(func() { s.Close(); r.Tester.Close() })
	composer := s.currentComposer()
	composer.AppendText("已有内容")
	draft := func() string { return composer.draft.draft().Value }
	prompt := widgetAction{ID: 2, Type: "send-prompt", Text: "继续检查请求记录"}
	show := func(seq int, action widgetAction) {
		h.apply(widgetSnapshot{Revision: seq, Ready: true, Height: 128, Action: action})
		r.Frame()
	}
	show(2, prompt)
	r.want("填入输入框")
	if draft() != "已有内容 " {
		t.Fatal(draft())
	}
	r.click("填入输入框")
	if draft() != "已有内容 继续检查请求记录 " || len(r.backend.named("send")) != 0 {
		t.Fatal(draft())
	}
	show(3, prompt)
	r.wantNo("填入输入框")
	link := widgetAction{ID: 4, Type: "open-link", URL: "https://example.org/report"}
	show(4, link)
	show(2, prompt)
	r.want("打开链接")
	if len(r.opened) != 0 {
		t.Fatal(r.opened)
	}
	r.click("打开链接")
	if len(r.opened) != 1 || r.opened[0] != link.URL {
		t.Fatal(r.opened)
	}
	show(5, widgetAction{ID: 5, Type: "send-prompt", Text: "旧会话"})
	s.session.Set("s2")
	r.click("填入输入框")
	if strings.Contains(draft(), "旧会话") || s.currentComposer().draft.draft().Value != "" {
		t.Fatal("跨会话操作未被拦截")
	}
	h.apply(widgetSnapshot{Revision: 6, Ready: true, Error: "加载失败", Action: prompt})
	r.Frame()
	r.wantNo("填入输入框")
	r.click("重试")
	if retried != 1 {
		t.Fatal(retried)
	}
}

func TestWidgetRejectsUntrustedRequests(t *testing.T) {
	h := newWidgetHost(true)
	for _, invalid := range []widgetAction{
		{Type: "open-link", URL: "file:///tmp/a"}, {Type: "open-link", URL: "https://user@example.org"},
		{Type: "open-link", URL: "biny://settings"}, {Type: "open-link", URL: "javascript:void(0)"},
		{Type: "send-prompt", Text: strings.Repeat("😀", 4001)}, {Type: "send-prompt", Text: " "}, {Type: "send", Text: "test"},
	} {
		n := h.latest + 1
		ok := widgetAction{ID: n, Type: "send-prompt", Text: "草稿"}
		h.apply(widgetSnapshot{Ready: true, Revision: n, Action: ok})
		if h.action.Peek() != ok {
			t.Fatal("丢失有效动作")
		}
		invalid.ID = n + 1
		h.apply(widgetSnapshot{Ready: true, Revision: n + 1, Height: 9999, Action: invalid})
		if h.action.Peek().ID != 0 || h.height.Peek() != 4000 {
			t.Fatal("错误接受动作或高度", invalid.Type)
		}
	}
	draft := newWidgetHost(false)
	draft.apply(widgetSnapshot{Ready: true, Revision: 1, Action: widgetAction{ID: 1, Type: "send-prompt", Text: "未完成"}})
	if draft.action.Peek().ID != 0 || draft.height.Peek() != 50 {
		t.Fatal("未完成的卡片不能交互")
	}
}

func TestActivityWidgetContinuousUpdates(t *testing.T) {
	r := started(t)
	r.backend.holdOp("item.widget")
	r.open("s1", 1)
	for n := 2; n <= 10; n++ {
		r.timeline("s1", 1, n, params{"rows": []params{{"key": "w", "turn": "u", "kind": "activity", "activity": params{"running": true, "widgets": []string{"w"}, "phases": []params{{"id": "w", "kind": "tools", "tools": []params{{"id": "w", "tool": "WidgetRenderer", "status": "running", "revision": string(rune('a' + n))}}}}}}}})
		r.Advance(50 * time.Millisecond)
	}
	r.settle()
	if got := len(r.backend.named("item.widget")); got != 1 {
		t.Fatalf("连续更新应合并为一次读取，收到 %d", got)
	}
	r.answer("item.widget", 0, params{"title": "预览一", "html": "one"}, nil)
	r.want("生成中")
	r.Advance(time.Second)
	r.settle()
	r.want("预览一")
	r.answer("item.widget", 1, params{"title": "预览二", "html": "two"}, nil)
	r.want("预览二")
	r.wantNo("预览一")
}
