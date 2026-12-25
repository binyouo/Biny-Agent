package kit

import (
	"image"
	"image/color"
	"math"
	"testing"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func TestImageViewZoomsAtPointer(t *testing.T) {
	// 用颜色记录位置：红色对应横坐标，绿色对应纵坐标。
	picture := image.NewRGBA(image.Rect(0, 0, 1200, 600))
	for y := range 600 {
		for x := range 1200 {
			picture.SetRGBA(x, y, color.RGBA{R: uint8(x * 255 / 1200), G: uint8(y * 255 / 600), A: 255})
		}
	}
	view := NewImageView(ui.NewBitmap(picture))
	tester := ui.NewTester(func() {
		ui.Column().Style(st.Width(600), st.Height(400)).Children(func() { view.Canvas(st.Grow(1)) })
	}, 600, 400)
	defer tester.Close()
	tester.Frame()
	picturePoint := func(at ui.Point) (float64, float64) {
		pixel := tester.Image().RGBAAt(int(at.X), int(at.Y))
		return float64(pixel.R) / 255, float64(pixel.G) / 255
	}
	settle := func() {
		tester.Frame()
		tester.Frame()
	}
	at := ui.Point{X: 150, Y: 200}
	settle()
	if view.percent() != 50 {
		t.Fatalf("应先适应窗口：%d%%", view.percent())
	}
	x, y := picturePoint(at)
	for range 9 {
		tester.Wheel(at, 0, -40, false, 0)
		settle()
	}
	if view.percent() <= 100 {
		t.Fatalf("滚轮应放大：%d%%", view.percent())
	}
	if nx, ny := picturePoint(at); math.Abs(nx-x) > .02 || math.Abs(ny-y) > .02 {
		t.Fatalf("放大后指针下的位置变了：%.3f,%.3f → %.3f,%.3f", x, y, nx, ny)
	}
	before := view.percent()
	tester.Wheel(at, 0, 30, true, 0)
	settle()
	if view.percent() != before {
		t.Fatal("触控板滚动应平移，不应缩放")
	}
	tester.Pinch(at, .5)
	settle()
	if view.percent() >= before {
		t.Fatal("双指捏合应缩小")
	}
	tester.ClickCount(at, 2)
	settle()
	if view.percent() != 50 {
		t.Fatalf("双击应回到适应窗口：%d%%", view.percent())
	}
	tester.ClickCount(at, 2)
	settle()
	if view.percent() != 100 {
		t.Fatalf("再次双击应显示原图：%d%%", view.percent())
	}
}
