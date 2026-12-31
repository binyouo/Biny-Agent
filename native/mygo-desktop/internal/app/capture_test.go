package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

func solid(w, h int, c color.RGBA) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for i := 0; i < len(img.Pix); i += 4 {
		copy(img.Pix[i:], []uint8{c.R, c.G, c.B, c.A})
	}
	return img
}

func encoded(t *testing.T, img image.Image) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestComposeCapture(t *testing.T) {
	red := color.RGBA{200, 0, 0, 255}
	src := solid(200, 120, red)
	blue := captureBackground{Colors: [2]color.RGBA{{0, 0, 200, 255}}}
	out := composeCapture(src, captureLayout{captureEdit: captureEdit{crop: image.Rect(50, 20, 150, 100), redacts: []image.Rectangle{image.Rect(60, 30, 90, 50)}}, padding: 16, background: blue})
	if out.Rect != image.Rect(0, 0, 132, 112) {
		t.Fatalf("尺寸 %v", out.Rect)
	}
	for _, c := range []struct {
		x, y int
		want color.RGBA
		what string
	}{{4, 4, blue.Colors[0], "背景"}, {100, 80, red, "画面"}, {16 + 20, 16 + 20, color.RGBA{0x25, 0x25, 0x25, 255}, "打码"}, {16, 16, blue.Colors[0], "圆角"}} {
		if got := out.RGBAAt(c.x, c.y); got != c.want {
			t.Errorf("%s 是 %v，应为 %v", c.what, got, c.want)
		}
	}
	// 透明背景保留透明，投影只落在画面外。
	clear := composeCapture(src, captureLayout{captureEdit: captureEdit{crop: src.Rect}, padding: 40, shadow: true})
	if a := clear.RGBAAt(0, 0).A; a > 4 {
		t.Errorf("角落不透明度 %d", a)
	}
	if a := clear.RGBAAt(140, 164).A; a == 0 {
		t.Error("画面下方没有投影")
	}
	if got := clear.RGBAAt(140, 100); got != red {
		t.Errorf("投影盖住了画面：%v", got)
	}
	// 背景图片居中裁切铺满。
	wide := solid(400, 40, color.RGBA{0, 200, 0, 255})
	if got := composeCapture(src, captureLayout{captureEdit: captureEdit{crop: src.Rect}, padding: 8, background: captureBackground{Image: wide}}).RGBAAt(2, 100); got.G != 200 {
		t.Errorf("背景图片是 %v", got)
	}
}

func TestBlurRegion(t *testing.T) {
	// 黑白相间的细条代表文字，模糊后相邻像素应当接近。
	img := solid(80, 30, color.RGBA{255, 255, 255, 255})
	for y := range 30 {
		for x := 0; x < 80; x += 4 {
			img.SetRGBA(x, y, color.RGBA{0, 0, 0, 255})
		}
	}
	blurRegion(img, image.Rect(10, 5, 60, 25))
	low, high := uint8(255), uint8(0)
	for x := 20; x < 50; x++ {
		v := img.RGBAAt(x, 15).R
		low, high = min(low, v), max(high, v)
	}
	if high-low > 60 {
		t.Errorf("模糊后仍可分辨：%d–%d", low, high)
	}
	if img.RGBAAt(0, 0).R != 0 || img.RGBAAt(1, 0).R != 255 {
		t.Error("区域外的内容被改动")
	}
}

func TestCaptureUnderlaysWebPages(t *testing.T) {
	red, green, blue := color.RGBA{200, 0, 0, 255}, color.RGBA{0, 200, 0, 255}, color.RGBA{0, 0, 200, 255}
	window := solid(200, 100, red)
	// 网页处是透明的孔，上面盖着一个弹窗。
	for y := 20; y < 80; y++ {
		for x := 20; x < 120; x++ {
			window.SetRGBA(x, y, color.RGBA{})
		}
	}
	for y := 40; y < 60; y++ {
		for x := 40; x < 60; x++ {
			window.SetRGBA(x, y, blue)
		}
	}
	page := make(chan []byte, 1)
	page <- encoded(t, solid(50, 30, green))
	failed := make(chan []byte, 1)
	failed <- nil
	shot, err := cutCapture(encoded(t, window), ui.Size{Width: 100, Height: 50}, ui.Rect{W: 100, H: 50}, nil, []capturedWeb{{ui.Rect{X: 5, Y: 5, W: 60, H: 40}, page}, {ui.Rect{X: 70, Y: 5, W: 10, H: 10}, failed}})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		x, y int
		want color.RGBA
	}{{30, 30, green}, {50, 50, blue}, {12, 12, red}, {150, 15, red}} {
		if got := shot.image.RGBAAt(c.x, c.y); got != c.want {
			t.Errorf("(%d,%d) 是 %v，应为 %v", c.x, c.y, got, c.want)
		}
	}
	if !shot.blank {
		t.Error("没有拍到的网页没有标出来")
	}
	failed <- nil
	if shot, err = cutCapture(encoded(t, window), ui.Size{Width: 100, Height: 50}, ui.Rect{W: 60, H: 50}, nil, []capturedWeb{{ui.Rect{X: 70, Y: 5, W: 10, H: 10}, failed}}); err != nil || shot.blank {
		t.Errorf("截取范围以外的网页不影响结果：%v %v", shot, err)
	}
}

func TestWindowCaptureTellsMissingWebContent(t *testing.T) {
	r, _ := captureRig(t)
	r.store.capture.marks.webs = map[int]captureWeb{0: {r.store.capture.marks.contents[firstKey(r.store.capture.marks.contents)], failingPage{}}}
	r.store.CaptureWindow(false)
	r.until("截图预览", func() bool { return r.store.capture.shown.Peek() != nil })
	r.want("有网页内容没有拍到，那一块是空白的")
}

type failingPage struct{}

func (failingPage) CapturePage() ([]byte, error) { return nil, errors.New("网页没有响应") }

func firstKey[V any](values map[int]V) int {
	for key := range values {
		return key
	}
	return -1
}

// 找不到或读不出邮箱位置时不能当作没有邮箱。
func TestAgentCaptureMasksEmails(t *testing.T) {
	r, _ := captureRig(t)
	reader := filepath.Join(t.TempDir(), "reader")
	capture := func(script string) (image.Image, error) {
		if err := os.WriteFile(reader, []byte("#!/bin/sh\ncat > /dev/null\n"+script), 0o700); err != nil {
			t.Fatal(err)
		}
		r.store.platform.TextReader = reader
		target := filepath.Join(t.TempDir(), "shot.png")
		body, _ := json.Marshal(params{"outputPath": target})
		var failure error
		finished := false
		r.store.SaveWindowCapture(body, func(_ any, err error) { failure, finished = err, true })
		r.until("截图结果", func() bool { return finished })
		if failure != nil {
			return nil, failure
		}
		data, err := os.ReadFile(target)
		if err != nil {
			t.Fatal(err)
		}
		return decodeCapture(data)
	}
	found, err := findEmails(reader, solid(100, 100, color.RGBA{A: 255}))
	if err == nil {
		t.Fatal("识别程序不存在却没有报错", found)
	}
	if _, err := capture("echo 40,50,60,12"); err != nil {
		t.Fatal(err)
	}
	// 左右要多盖约一个字符，上下只多盖几个像素，不能碰到相邻的行。
	if found, err := findEmails(reader, solid(200, 100, color.RGBA{A: 255})); err != nil || len(found) != 1 ||
		!image.Rect(34, 48, 106, 64).In(found[0]) || !found[0].In(image.Rect(28, 44, 112, 68)) {
		t.Fatal(found, err)
	}
	if _, err := capture("exit 1"); err == nil {
		t.Fatal("识别失败仍然交出了截图")
	}
}

// 检查邮箱期间编辑界面可以使用，但不能复制或保存。
func TestCaptureEditorWaitsForEmailCheck(t *testing.T) {
	r, _ := captureRig(t)
	dir := t.TempDir()
	reader, gate := filepath.Join(dir, "reader"), filepath.Join(dir, "go")
	if err := os.WriteFile(reader, []byte("#!/bin/sh\ncat > /dev/null\nwhile [ ! -e '"+gate+"' ]; do sleep 0.02; done\necho 900,900,200,20\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	r.store.platform.TextReader = reader
	e := r.store.capture
	r.store.CaptureWindow(false)
	r.until("截图预览", func() bool { return e.shown.Peek() != nil })
	r.want("正在检查画面里的邮箱")
	before := len(e.shot.private)
	e.export(false)
	if e.busy.Peek() {
		t.Fatal("检查完成前仍能复制")
	}
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	r.until("邮箱检查", func() bool { return !e.checking.Peek() })
	r.want("模糊会话标题和邮箱", "很小的邮箱也可能漏掉")
	if len(e.shot.private) != before+1 || len(e.layout().blurs) != before+1 {
		t.Fatal("邮箱没有加进遮盖区域", e.shot.private)
	}
	r.click("复制")
	r.until("复制完成", func() bool { return e.notice.Peek() == "已复制" })
}

// 用随包的识别程序检查真实文字，只在构建过原生组件的 Mac 上运行。
func TestFindEmailsInText(t *testing.T) {
	reader := os.Getenv("BINY_MYGO_TEXT_READER")
	if reader == "" {
		t.Skip("需要 BINY_MYGO_TEXT_READER")
	}
	tester := ui.NewTester(func() {
		ui.Column().Style(st.Padding(30), st.Gap(30), st.Background(st.RGB(255, 255, 255)), st.Width(st.Fill), st.Height(st.Fill)).Children(func() {
			ui.Text("联系 someone.name@example.org 获取帮助").Style(st.FontSize(13), st.TextColor(st.RGB(30, 30, 30)))
			ui.Text("普通文字，没有地址").Style(st.FontSize(13), st.TextColor(st.RGB(30, 30, 30)))
		})
	}, 500, 200)
	tester.SetScale(2)
	found, err := findEmails(reader, tester.Image())
	if err != nil || len(found) == 0 {
		t.Fatal(found, err)
	}
	// 只盖住邮箱，前后的文字仍然可读。
	var box image.Rectangle
	for _, area := range found {
		box = box.Union(area)
	}
	if box.Min.X < 80 || box.Dx() < 250 || box.Max.X > 560 || box.Max.Y > 110 {
		t.Fatal(box)
	}
}

func TestDecodeCaptureRejectsOversize(t *testing.T) {
	if _, err := decodeCapture([]byte("不是图片")); err == nil {
		t.Error("损坏的图片没有报错")
	}
}

// captureRig 用一张纯色窗口画面代替真实截屏。
func captureRig(t *testing.T) (*rig, *int) {
	r := newRig(t, 1280, 860)
	r.ready(sessionOne, sessionTwo)
	taken := 0
	r.store.platform.CaptureWindow = func(done func([]byte, error)) {
		taken++
		size := r.store.capture.window.Size().Peek()
		data := encoded(t, solid(int(size.Width)*2, int(size.Height)*2, color.RGBA{200, 0, 0, 255}))
		go done(data, nil)
	}
	return r, &taken
}

func TestWindowCaptureEditor(t *testing.T) {
	r, taken := captureRig(t)
	e := r.store.capture
	r.store.side.openProjects.Delete("p1")
	r.settle()
	r.Advance(time.Second)
	// 标题栏的「新任务」占一处。
	if marks := len(e.marks.titles); marks != 1 {
		t.Fatalf("收起的会话看不见，不应遮盖它的位置：%d", marks)
	}
	r.store.side.openProjects.Add("p1")
	r.settle()
	if marks := len(e.marks.titles); marks != 3 {
		t.Fatalf("展开后应遮盖两条会话的标题：%d", marks)
	}
	r.store.CaptureWindow(false)
	r.until("截图预览", func() bool { return e.shown.Peek() != nil && len(e.shot.private) > 0 })
	r.want("截取窗口")
	r.want("模糊会话标题", "邮箱、账号等其他内容不会自动遮住")
	r.wantNo("模糊会话标题和邮箱")
	r.shot("capture")
	if background := e.background.Peek(); background != "mist" {
		t.Errorf("没有内置图片时应使用渐变背景，实际是 %q", background)
	}
	if *taken != 1 {
		t.Fatalf("拍了 %d 次", *taken)
	}
	if !r.store.ModalOpen() {
		t.Error("编辑时主窗口的快捷操作没有让开")
	}

	// 打码、裁剪都进入历史，可以撤销和重做。
	port, _ := r.Find("截图预览")
	drag := func(x1, y1, x2, y2 float32) {
		r.Drag(ui.Point{X: port.X + port.W*x1, Y: port.Y + port.H*y1}, ui.Point{X: port.X + port.W*x2, Y: port.Y + port.H*y2})
		r.Frame()
	}
	edit := func() captureEdit { return e.history.Peek()[e.index.Peek()] }
	r.click("打码")
	drag(.4, .4, .6, .6)
	if len(edit().redacts) != 1 || edit().redacts[0].Dx() < 100 {
		t.Fatalf("打码区域 %v", edit().redacts)
	}
	before := edit().redacts[0]
	drag(.5, .5, .502, .502)
	if len(edit().redacts) != 1 {
		t.Error("误触也产生了打码")
	}
	r.click("裁剪")
	drag(.3, .3, .7, .7)
	if crop := edit().crop; crop.Empty() || crop == e.shot.image.Rect || !before.In(crop) {
		t.Fatalf("裁剪范围 %v，打码 %v", crop, before)
	}
	r.click("撤销")
	if edit().crop != e.shot.image.Rect || len(edit().redacts) != 1 {
		t.Error("撤销没有恢复裁剪")
	}
	r.click("重做")
	if edit().crop == e.shot.image.Rect {
		t.Error("重做没有生效")
	}

	r.click("复制")
	r.until("复制完成", func() bool { return e.notice.Peek() == "已复制" })
	data, err := r.ClipboardData().Read(transfer.PNG)
	if err != nil {
		t.Fatal("剪贴板里没有图片：", err)
	}
	out, err := decodeCapture(data)
	if err != nil {
		t.Fatal(err)
	}
	if want := edit().crop.Dx() + 128; out.Rect.Dx() != want {
		t.Errorf("导出宽度 %d，应为 %d", out.Rect.Dx(), want)
	}
	at := before.Min.Add(before.Size().Div(2)).Sub(edit().crop.Min).Add(image.Pt(64, 64))
	if got := out.RGBAAt(at.X, at.Y); got != (color.RGBA{0x25, 0x25, 0x25, 255}) {
		t.Errorf("导出的打码区域是 %v", got)
	}

	target := filepath.Join(t.TempDir(), "shot.png")
	r.store.platform.Window = func(action string, _ json.RawMessage, done func(any, error)) {
		done(map[string]any{"canceled": false, "filePath": target}, nil)
	}
	r.click("保存…")
	r.until("保存完成", func() bool { return e.notice.Peek() == "已保存" })
	if info, err := os.Stat(target); err != nil || info.Size() == 0 {
		t.Fatalf("没有写出文件：%v", err)
	}

	// 编辑界面开着时，Agent 不能把未打码的预览拍进去。
	var refused error
	r.store.SaveWindowCapture([]byte(`{"outputPath":"/tmp/x.png"}`), func(_ any, err error) { refused = err })
	if refused == nil || *taken != 1 {
		t.Error("编辑期间仍然截图")
	}

	r.click("重拍")
	r.Advance(time.Second)
	r.until("重拍完成", func() bool { return *taken == 2 && e.shown.Peek() != nil && !e.busy.Peek() })
	if len(e.history.Peek()) != 1 {
		t.Error("重拍后仍保留旧的编辑")
	}
	e.open.Set(false)
	r.Frame()
	r.until("关闭后释放画面", func() bool { return e.shot == nil })
}

func TestAgentWindowCapture(t *testing.T) {
	r, _ := captureRig(t)
	target := filepath.Join(t.TempDir(), "shot.png")
	run := func(input params) (result any, failure error) {
		body, _ := json.Marshal(input)
		finished := false
		r.store.SaveWindowCapture(body, func(value any, err error) { result, failure, finished = value, err, true })
		r.until("截图结果", func() bool { return finished })
		return
	}
	area := params{"x": 10, "y": 20, "width": 100, "height": 50}
	result, err := run(params{"scope": "window", "privacy": true, "rect": area, "outputPath": target})
	if err != nil {
		t.Fatal(err)
	}
	if fields := result.(map[string]any); fields["width"] != 200 || fields["height"] != 100 {
		t.Errorf("结果 %v", fields)
	}
	if _, err := run(params{"scope": "window", "outputPath": target}); err == nil {
		t.Error("覆盖了已有文件")
	}
	if _, err := run(params{"scope": "window", "outputPath": "shot.png"}); err == nil {
		t.Error("接受了相对路径")
	}
	if _, err := run(params{"rect": params{"x": 99999, "y": 0, "width": 5, "height": 5}, "outputPath": target + "2"}); err == nil {
		t.Error("窗口外的区域没有报错")
	}
}
