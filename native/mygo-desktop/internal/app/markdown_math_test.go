package app

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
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

func TestTableFormulasAfterStreaming(t *testing.T) {
	r := started(t)
	r.backend.holdOp("render.diagram")
	r.open("s1", 1, RowData{Key: "table", Kind: "assistant", Turn: "t", Text: "| 项 | 周期 |\n|---|---|\n| 甲 | $x_i$ |\n| 乙 | $x_i$ |"})
	r.Advance(time.Second)
	r.settle()
	if len(r.backend.named("render.diagram")) != 0 {
		t.Fatal("流式表格请求了公式")
	}
	r.store.rows.Peek()[0].done.Set(true)
	r.settle()
	r.Advance(time.Second)
	r.settle()
	calls := r.backend.named("render.diagram")
	if len(calls) != 1 || len(calls[0].Params["formulas"].([]any)) != 1 {
		t.Fatalf("完成的表格应请求一次公式，实际 %d %v", len(calls), calls[0].Params)
	}
	r.answer("render.diagram", 0, params{"formulas": []any{params{"image": formulaStripe(t, 16, 14), "width": 16, "height": 12, "depth": 2}}}, nil)
	r.Advance(time.Second)
	shot := r.Image()
	body, ok := r.AccessByRole(ui.RoleGroup, "回复正文")
	if !ok || body.Offscreen {
		t.Fatal("表格不在可见回复内")
	}
	bounds := body.Bounds
	inkRows := 0
	for y := int(bounds.Y); y < int(bounds.Y+bounds.H); y++ {
		for x := int(bounds.X); x < int(bounds.X+bounds.W); x++ {
			p := shot.RGBAAt(x, y)
			if p.R > 245 && p.B < 10 && p.G < 10 {
				inkRows++
				break
			}
		}
	}
	if inkRows < 20 {
		t.Fatalf("已请求公式但表格没有绘出两行，着色行数 %d", inkRows)
	}
	r.click("复制表格")
	r.click("CSV")
	if data := r.Clipboard(); data != "项,周期\n甲,x_i\n乙,x_i" {
		t.Fatalf("公式导出错误 %q", data)
	}
}

func TestWideEquationScroll(t *testing.T) {
	r := newRig(t, 820, 760)
	r.ready(sessionOne)
	// 用不同颜色标出左右两端，确保横向滚动确实能看到原尺寸图的末尾。
	r.backend.set("render.diagram", params{"formulas": []any{params{"image": formulaStripe(t, 960, 24), "width": 960, "height": 24, "depth": 0}}})
	r.open("s1", 1, RowData{Key: "math", Kind: "assistant", Turn: "t", Text: "$$\nx+y\n$$", Done: true})
	r.Advance(time.Second)
	r.settle()
	r.Advance(time.Second)
	box, ok := r.AccessByRole(ui.RoleGroup, "公式 x+y")
	if !ok || box.Bounds.W >= 960 {
		t.Fatal(box, r.Texts())
	}
	pos := ui.Point{X: box.Bounds.X + box.Bounds.W/2, Y: box.Bounds.Y + 10}
	sample := func() color.RGBA { return r.Image().RGBAAt(int(pos.X), int(pos.Y)) }
	if p := sample(); p.R < 240 || p.B > 10 {
		t.Fatal("公式左端被裁剪或缩放", box, p)
	}
	r.Scroll(pos, 1200, 0)
	r.Advance(time.Second)
	if p := sample(); p.B < 240 || p.R > 10 {
		t.Fatal("无法滚至公式右端", box, p)
	}
}

func formulaStripe(t *testing.T, width, height int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(img, img.Bounds(), image.NewUniform(color.RGBA{R: 255, A: 255}), image.Point{}, draw.Src)
	draw.Draw(img, image.Rect(width/2, 0, width, height), image.NewUniform(color.RGBA{B: 255, A: 255}), image.Point{}, draw.Src)
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(b.Bytes())
}
