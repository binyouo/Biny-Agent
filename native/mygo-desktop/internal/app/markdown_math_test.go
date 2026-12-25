package app

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// formulas 是第 index 次渲染请求里的公式源码。
func (r *rig) formulas(index int) []string {
	r.t.Helper()
	calls := r.backend.named("render.diagram")
	if index >= len(calls) {
		r.t.Fatalf("没有第 %d 次公式请求：%q", index+1, r.Texts())
	}
	var sources []string
	for _, item := range calls[index].Params["formulas"].([]any) {
		sources = append(sources, item.(map[string]any)["tex"].(string))
	}
	return sources
}

// answerFormulas 答复第 index 次公式请求，每个公式都画成 16×14 的红色块。
func (r *rig) answerFormulas(index int) {
	r.t.Helper()
	images := make([]any, len(r.formulas(index)))
	for i := range images {
		images[i] = params{"image": formulaMark(r.t), "width": 16, "height": 12, "depth": 2}
	}
	r.answer("render.diagram", index, params{"formulas": images}, nil)
}

func formulaMark(t *testing.T) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 16, 14))
	draw.Draw(img, img.Bounds(), image.NewUniform(color.RGBA{R: 255, A: 255}), image.Point{}, draw.Src)
	return encodePNG(t, img)
}

// marks 数出画面上的公式图片。每个图片是一个独立的红色块。
func (r *rig) marks() int {
	shot := r.Image()
	red := func(x, y int) bool {
		if !(image.Point{X: x, Y: y}).In(shot.Bounds()) {
			return false
		}
		p := shot.RGBAAt(x, y)
		return p.R > 245 && p.G < 10 && p.B < 10
	}
	count := 0
	for y := shot.Bounds().Min.Y; y < shot.Bounds().Max.Y; y++ {
		for x := shot.Bounds().Min.X; x < shot.Bounds().Max.X; x++ {
			if red(x, y) && !red(x-1, y) && !red(x, y-1) && !red(x+1, y-1) {
				count++
			}
		}
	}
	return count
}

func (r *rig) wait() {
	r.settle()
	r.Advance(time.Second)
	r.settle()
}

func TestChatFormulaBatch(t *testing.T) {
	r := started(t)
	r.backend.holdOp("render.diagram")
	r.open("s1", 1, RowData{Key: "reply", Kind: "assistant", Turn: "t", Done: true, Text: "行内 $x_i$ 与 $x_i$\n\n$$\n\\frac{1}{2}\n$$"})
	r.wait()
	calls := r.backend.named("render.diagram")
	if len(calls) != 1 || calls[0].Params["language"] != "math" || !slices.Equal(r.formulas(0), []string{"x_i", "\\frac{1}{2}"}) {
		t.Fatalf("公式未去重合批 %+v %v", calls, r.Texts())
	}
	r.answerFormulas(0)
	r.wait()
	if len(r.backend.named("render.diagram")) != 1 || r.marks() != 3 {
		t.Fatalf("重排时重复请求，或没有画出公式：%d", r.marks())
	}
	r.SetDark(true)
	r.wait()
	if next := r.backend.named("render.diagram"); len(next) != 2 || next[1].Params["dark"] != true {
		t.Fatal("主题切换后未重绘")
	}
	if r.marks() != 3 {
		t.Fatal("重绘期间退回了源码，正文高度会跳动")
	}
	r.open("s2", 2, userRow("q", "另一条会话"))
	r.answerFormulas(1)
	r.want("另一条会话")
	r.wantNo("行内")
}

func TestStreamingFormulas(t *testing.T) {
	r := started(t)
	r.backend.holdOp("render.diagram")
	written := "## 标题 $h$\n\n> 引用 $q$\n\n- 项 $a$\n- 项 $b$\n\n```txt\n代码\n```\n\n脚注 $n$[^1]\n\n[^1]: 说明\n\n$$\nm\n$$\n\n"
	r.open("s1", 1, RowData{Key: "reply", Kind: "assistant", Turn: "t", Text: written + "正在写 $x"})
	r.wait()
	if got := r.formulas(0); !slices.Equal(got, []string{"h", "q", "a", "b", "m"}) {
		t.Fatalf("应只请求已经写完的公式 %q", got)
	}
	row := r.store.rows.Peek()[0]
	row.text.Set(written + "正在写 $x_i")
	r.wait()
	if calls := r.backend.named("render.diagram"); len(calls) != 1 {
		t.Fatal("为没写完的公式发起了渲染")
	}
	r.click("复制代码")
	r.want("已复制")
	r.answerFormulas(0)
	if r.marks() != 5 {
		t.Fatalf("输出过程中应显示 5 个公式，实际 %d：%q", r.marks(), r.Texts())
	}
	r.want("已复制")
	r.want("正在写")

	row.text.Set(written + "正在写 $x_i$\n")
	row.done.Set(true)
	r.settle()
	if r.marks() != 5 {
		t.Fatalf("写完时已有的公式退回了源码：%d", r.marks())
	}
	r.wait()
	if got := r.formulas(1); !slices.Equal(got, []string{"n", "x_i"}) {
		t.Fatalf("写完后应只补画剩下的公式 %q", got)
	}
	r.answerFormulas(1)
	if r.marks() != 7 {
		t.Fatalf("写完后应显示 7 个公式，实际 %d", r.marks())
	}
}

func TestStreamingTableFormulas(t *testing.T) {
	r := started(t)
	r.backend.holdOp("render.diagram")
	r.open("s1", 1, RowData{Key: "table", Kind: "assistant", Turn: "t", Text: "| 项 | 周期 |\n|---|---|\n| 甲 | $x_i$ |\n| 乙 | $x_i"})
	r.wait()
	if got := r.formulas(0); !slices.Equal(got, []string{"x_i"}) || len(r.backend.named("render.diagram")) != 1 {
		t.Fatalf("表格应只请求写完的公式 %q", got)
	}
	r.answerFormulas(0)
	if r.marks() == 0 {
		t.Fatal("输出过程中没有显示表格里的公式")
	}
	row := r.store.rows.Peek()[0]
	row.text.Set("| 项 | 周期 |\n|---|---|\n| 甲 | $x_i$ |\n| 乙 | $x_i$ |")
	row.done.Set(true)
	r.wait()
	if len(r.backend.named("render.diagram")) != 1 || r.marks() != 2 {
		t.Fatalf("写完后重复请求或没有画出两行公式：%d", r.marks())
	}
	r.click("复制表格")
	r.click("CSV")
	if data := r.Clipboard(); data != "项,周期\n甲,x_i\n乙,x_i" {
		t.Fatalf("公式导出错误 %q", data)
	}
}

func TestFormulasSurviveScrolling(t *testing.T) {
	r := started(t)
	r.backend.holdOp("render.diagram")
	rows := []RowData{{Key: "math", Kind: "assistant", Turn: "t0", Done: true, Text: "公式 $x_i$"}}
	for i := range 40 {
		rows = append(rows, RowData{Key: fmt.Sprint("text", i), Kind: "assistant", Turn: fmt.Sprint("t", i+1), Done: true, Text: fmt.Sprintf("第 %d 段", i+1)})
	}
	r.open("s1", 1, rows...)
	r.wait()
	if len(r.backend.named("render.diagram")) != 0 {
		t.Fatal("为屏幕外的消息发起了渲染")
	}
	scroll := func(y float32) {
		r.Scroll(ui.Point{X: 600, Y: 300}, 0, y)
		r.wait()
	}
	scroll(-100_000)
	r.want("公式")
	r.answerFormulas(0)
	if r.marks() != 1 {
		t.Fatal("没有画出公式")
	}
	scroll(100_000)
	r.wantNo("公式")
	scroll(-100_000)
	if len(r.backend.named("render.diagram")) != 1 || r.marks() != 1 {
		t.Fatal("滚回来后重新渲染了公式")
	}
}

func TestFormulaRetry(t *testing.T) {
	r := started(t)
	r.backend.holdOp("render.diagram")
	r.open("s1", 1, RowData{Key: "math", Kind: "assistant", Turn: "t", Done: true, Text: "公式 $x_i$"})
	r.wait()
	r.answer("render.diagram", 0, nil, errors.New("等待渲染的图表太多，请稍后重试。"))
	r.wait()
	r.answerFormulas(1)
	if r.marks() != 1 {
		t.Fatal("临时失败后没有重试")
	}
	r.open("s1", 2, RowData{Key: "other", Kind: "assistant", Turn: "t", Done: true, Text: "公式 $y$"})
	for i := range mathAttempts {
		r.wait()
		r.answer("render.diagram", 2+i, nil, errors.New("图表渲染超时。"))
		r.wait()
	}
	r.Advance(time.Minute)
	r.settle()
	if calls := len(r.backend.named("render.diagram")); calls != 2+mathAttempts {
		t.Fatalf("持续失败时应停止重试，共请求 %d 次", calls)
	}
	r.want("公式")
}

func TestManyFormulas(t *testing.T) {
	r := newRig(t, 1000, 5000)
	r.ready(sessionOne)
	r.backend.holdOp("render.diagram")
	var text strings.Builder
	for i := range 200 {
		fmt.Fprintf(&text, "第 $x_{%d}$ 项\n\n", i)
	}
	r.open("s1", 1, RowData{Key: "math", Kind: "assistant", Turn: "t", Done: true, Text: text.String()})
	r.wait()
	for i := range 7 {
		if size := len(r.formulas(i)); size != min(mathBatch, 200-i*mathBatch) {
			t.Fatalf("第 %d 批有 %d 个公式", i+1, size)
		}
		r.answerFormulas(i)
	}
	r.wait()
	missing := 0
	for _, item := range r.store.math.items {
		if item.source == nil {
			missing++
		}
	}
	if len(r.store.math.items) != 200 || missing > 0 || len(r.backend.named("render.diagram")) != 7 {
		t.Fatalf("公式没有全部画出：%d 个，缺 %d 个", len(r.store.math.items), missing)
	}
}

func TestFormulaCacheKeepsVisible(t *testing.T) {
	p := newMathPress(nil)
	add := func(tex string, views map[*mathView]bool) {
		p.used++
		item := &equation{Width: 1000, Height: 1000, source: ui.NewBitmap(image.NewRGBA(image.Rect(0, 0, 1, 1))), views: views, used: p.used}
		p.items[mathKey{formula: formula{TeX: tex}}] = item
		p.size += item.bytes()
	}
	add("正在显示", map[*mathView]bool{{}: true})
	for _, tex := range []string{"最旧", "较旧", "较新", "最新"} {
		add(tex, nil)
	}
	p.prune()
	var kept []string
	for key := range p.items {
		kept = append(kept, key.TeX)
	}
	slices.Sort(kept)
	if !slices.Equal(kept, []string{"最新", "正在显示"}) || p.size > mathCacheBytes/2 {
		t.Fatalf("缓存清理后剩下 %q，共 %d 字节", kept, p.size)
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
	return encodePNG(t, img)
}

func encodePNG(t *testing.T, img image.Image) string {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(b.Bytes())
}
