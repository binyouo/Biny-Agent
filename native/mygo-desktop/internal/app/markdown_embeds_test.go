package app

import (
	"testing"
	"time"
)

func TestActivityWidgetRefresh(t *testing.T) {
	r := started(t)
	r.backend.holdOp("item.widget")
	r.open("s1", 1)
	send := func(seq int, status string) {
		r.timeline("s1", 1, seq, params{"rows": []params{{"key": "widgets", "kind": "activity", "turn": "u", "activity": params{
			"toolCount": 1, "widgets": []string{"w"}, "phases": []params{{"id": "w", "kind": "tools", "verb": "绘制", "tools": []params{{"id": "w", "tool": "WidgetRenderer", "status": status, "revision": status}}}},
		}}}})
		r.Advance(time.Second)
		r.settle()
	}
	send(2, "running")
	send(3, "success")
	calls := r.backend.named("item.widget")
	if len(calls) != 2 || calls[1].Params["itemId"] != "w" || calls[1].Params["sessionId"] != "s1" {
		t.Fatal(calls)
	}
	r.answer("item.widget", 1, params{"title": "完成的图表", "html": "<b>ok</b>", "executable": true}, nil)
	r.answer("item.widget", 0, params{"title": "部分图表", "html": "<b>draft"}, nil)
	r.want("完成的图表")
	r.wantNo("部分图表")
	r.click("复制可视化源码")
	if r.Clipboard() != "<b>ok</b>" {
		t.Fatal(r.Clipboard())
	}
	send(4, "failed")
	r.answer("item.widget", 2, params{"title": "失败预览", "html": "<b>draft"}, nil)
	r.want("预览未完成")
}

func TestPatternWaitsForClosedFence(t *testing.T) {
	for _, language := range []string{"strudel", "tidal"} {
		r := started(t)
		const code = "note(\"c3 e3 g3\")"
		start := "```" + language + "\n" + code
		r.open("s1", 1, RowData{Key: "a", Kind: "assistant", Text: start, Turn: "t"})
		r.Advance(time.Second)
		r.settle()
		if len(r.backend.named("render.pattern")) != 0 {
			t.Fatal("不应请求未闭合的音乐片段")
		}
		row := r.store.rows.Peek()[0]
		row.text.Set(start + "\n```")
		row.done.Set(true)
		r.Advance(time.Second)
		r.settle()
		calls := r.backend.named("render.pattern")
		if len(calls) != 1 || calls[0].Params["code"] != code {
			t.Fatalf("%s %d calls %q", language, len(calls), r.Texts())
		}
		r.want("音乐片段")
	}
}

func TestHTMLBlockIsNativeAndInert(t *testing.T) {
	r := started(t)
	const content = `<div><h3>按日汇总</h3><p>有效 <b>三次</b> &amp; 五次</p><ul><li>第一项</li><li>第二项</li></ul><a href="javascript:alert(1)">只读</a><img src="https://example.invalid/tracker" alt="图例"><script>alert("禁止执行")</script><iframe src="https://example.invalid">禁止嵌入</iframe></div>`
	r.open("s1", 1, RowData{Key: "a", Kind: "assistant", Text: content, Done: true})
	r.Advance(time.Second)
	r.settle()
	for _, label := range []string{"按日汇总", "三次", "第一项", "第二项", "图例", "只读"} {
		r.want(label)
	}
	for _, label := range []string{"禁止执行", "禁止嵌入", "javascript:", "<div>", "tracker"} {
		r.wantNo(label)
	}
	if len(r.opened) > 0 || len(r.backend.named("readInlineImage")) > 0 {
		t.Fatal("HTML 不得自动访问资源")
	}
}
