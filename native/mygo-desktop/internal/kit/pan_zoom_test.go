package kit

import (
	"image"
	"testing"

	"github.com/egoist/mygo/ui"
)

func TestPanZoomKeepsPlainScrolling(t *testing.T) {
	view := NewPanZoom()
	picture := ui.NewBitmap(image.NewRGBA(image.Rect(0, 0, 800, 400)))
	tester := ui.NewTester(func() {
		ui.Column().Children(func() {
			view.View(func() ui.ImageSource { return picture }, "图表", 200)
			ui.Row().Children(func() { view.Controls("图") })
		})
	}, 600, 400)
	defer tester.Close()
	tester.Frame()
	at := ui.Point{X: 300, Y: 100}
	tester.Wheel(at, 0, 40, false, 0)
	tester.Frame()
	if view.moved() {
		t.Fatal("普通滚轮应留给对话滚动")
	}
	tester.Wheel(at, 0, -40, false, ui.Cmd)
	tester.Frame()
	if view.zoom.Peek() != 125 {
		t.Fatalf("按住 Cmd 滚动应放大：%d", view.zoom.Peek())
	}
	tester.Drag(at, ui.Point{X: 340, Y: 130})
	tester.Frame()
	if offset := view.offset.Peek(); offset != (ui.Point{X: 40, Y: 30}) || view.dragging.Peek() {
		t.Fatalf("拖动后的位置不对：%+v", offset)
	}
	for range 20 {
		view.by(panZoomStep)
	}
	if view.zoom.Peek() != panZoomMax {
		t.Fatalf("放大应有上限：%d", view.zoom.Peek())
	}
	node, ok := tester.AccessNamed("还原图")
	if !ok || node.Disabled {
		t.Fatal("移动后应能还原")
	}
	view.Reset()
	if view.moved() {
		t.Fatal("还原后应回到完整显示")
	}
}
