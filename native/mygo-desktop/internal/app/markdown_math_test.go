package app

import (
	"testing"
	"time"
)

func TestChatFormulaBatch(t *testing.T) {
	r := started(t)
	r.backend.holdOp("render.diagram")
	r.open("s1", 1, RowData{Key: "reply", Kind: "assistant", Turn: "t", Text: "行内 $x_i$ 与 $x_i$\n\n$$\n\\frac{1}{2}\n$$"})
	r.Advance(time.Second)
	r.settle()
	if len(r.backend.named("render.diagram")) != 0 {
		t.Fatal("不应重绘未完成的内容")
	}
	r.store.rows.Peek()[0].done.Set(true)
	r.settle()
	r.Advance(time.Second)
	r.settle()
	calls := r.backend.named("render.diagram")
	if len(calls) != 1 || calls[0].Params["language"] != "math" || len(calls[0].Params["formulas"].([]any)) != 2 {
		t.Fatalf("公式未去重合批 %+v %v", calls, r.Texts())
	}
	image := params{"image": mediaTestImage, "width": 26, "height": 17, "depth": 4}
	r.answer("render.diagram", 0, params{"formulas": []any{image, image}}, nil)
	r.Advance(time.Second)
	r.settle()
	if len(r.backend.named("render.diagram")) != 1 {
		t.Fatal("重排时重复请求")
	}
	r.SetDark(true)
	r.settle()
	r.Advance(time.Second)
	r.settle()
	if next := r.backend.named("render.diagram"); len(next) != 2 || next[1].Params["dark"] != true {
		t.Fatal("主题切换后未重绘")
	}
	r.open("s2", 2, userRow("q", "另一条会话"))
	r.answer("render.diagram", 1, params{"formulas": []any{image, image}}, nil)
	r.want("另一条会话")
	r.wantNo("行内")
}
