package app

import (
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func saveShot(t *testing.T, img *image.RGBA, name string) {
	t.Helper()
	dir := os.Getenv("BINY_MYGO_SHOTS")
	if dir == "" {
		return
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file, err := os.Create(filepath.Join(dir, name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if err := png.Encode(file, img); err != nil {
		t.Fatal(err)
	}
}

func titleStats(img *image.RGBA, box ui.Rect, bg color.RGBA, dark bool) (peakDiff int, peakX int, changed int) {
	x0, x1 := int(box.X+6), int(box.X+box.W-58)
	y0, y1 := int(box.Y+4), int(box.Y+box.H-4)
	for y := y0; y < y1; y++ {
		for x := x0; x < x1; x++ {
			c := img.RGBAAt(x, y)
			luma := int(c.R) + int(c.G) + int(c.B)
			base := int(bg.R) + int(bg.G) + int(bg.B)
			diff := luma - base
			if !dark {
				diff = -diff
			}
			if diff > 40 {
				changed++
				if diff > peakDiff {
					peakDiff, peakX = diff, x
				}
			}
		}
	}
	return peakDiff, peakX, changed
}

func titleCropDiff(a, b *image.RGBA, box ui.Rect) int {
	x0, x1 := int(box.X+6), int(box.X+box.W-58)
	y0, y1 := int(box.Y+4), int(box.Y+box.H-4)
	maxDiff := 0
	for y := y0; y < y1; y++ {
		for x := x0; x < x1; x++ {
			pa, pb := a.RGBAAt(x, y), b.RGBAAt(x, y)
			for _, d := range []int{int(pa.R) - int(pb.R), int(pa.G) - int(pb.G), int(pa.B) - int(pb.B)} {
				if d < 0 {
					d = -d
				}
				if d > maxDiff {
					maxDiff = d
				}
			}
		}
	}
	return maxDiff
}

func TestSidebarSessionHighlight(t *testing.T) {
	r := newRig(t, 800, 600)
	longSession := desk.Session{ID: "s2", ProjectID: "p1", Title: "整理 demo 现在的实现方案", UpdatedAt: "2026-04-01T11:55:00Z"}
	r.ready(sessionOne, longSession)
	r.store.side.history.Set(true)
	r.open("s1", 1)
	row := func(title string) ui.Rect {
		t.Helper()
		// 标题栏也显示当前会话标题，侧栏行是同名的按钮。
		item, ok := r.AccessByRole(ui.RoleButton, title)
		if !ok || item.Offscreen {
			t.Fatalf("找不到侧栏会话 %q", title)
		}
		return item.Bounds
	}
	// 取按钮左侧内边距的底色，避开标题和右侧操作区。
	background := func(title string) color.RGBA {
		b := row(title)
		return r.Image().RGBAAt(int(b.X+4), int(b.Center().Y))
	}
	for _, dark := range []bool{false, true} {
		mode := "light"
		if dark {
			mode = "dark"
		}
		r.SetDark(dark)
		r.MoveTo(ui.Point{X: 500, Y: 300})
		r.Advance(time.Second)
		active, idle := background("会话一"), background("整理 demo 现在的实现方案")
		if active == idle {
			t.Fatalf("深色模式 %v，选中和普通会话底色相同 %v", dark, active)
		}
		idleImg := r.Image()
		b2 := row("整理 demo 现在的实现方案")
		idlePeak, _, idleN := titleStats(idleImg, b2, idle, dark)
		if idleN == 0 {
			t.Fatalf("未检测到会话标题像素")
		}
		saveShot(t, idleImg, "sidebar-idle-"+mode)

		// 悬停保持底色不变，只在标题上扫过亮带，右侧替换为归档和删除按钮。
		r.MoveTo(b2.Center())
		r.Advance(450 * time.Millisecond)
		hoverEarly := r.Image()
		hover := hoverEarly.RGBAAt(int(b2.X+4), int(b2.Center().Y))
		if hover != idle || background("会话一") != active {
			t.Fatalf("深色模式 %v，悬停不应改变行底色：普通 %v，悬停 %v，选中 %v", dark, idle, hover, background("会话一"))
		}
		earlyPeak, earlyPeakX, _ := titleStats(hoverEarly, b2, idle, dark)
		saveShot(t, hoverEarly, "sidebar-hover-early-"+mode)

		r.Advance(550 * time.Millisecond)
		hoverLate := r.Image()
		latePeak, latePeakX, _ := titleStats(hoverLate, b2, idle, dark)
		saveShot(t, hoverLate, "sidebar-hover-late-"+mode)

		if earlyPeak <= idlePeak+120 || latePeak <= idlePeak+120 {
			t.Fatalf("深色模式 %v，悬停标题峰值应显著高于静态：idle=%d early=%d late=%d", dark, idlePeak, earlyPeak, latePeak)
		}
		if latePeakX <= earlyPeakX+20 || titleCropDiff(hoverEarly, hoverLate, b2) < 25 {
			t.Fatalf("深色模式 %v，悬停扫光应随时间向右移动：earlyPeakX=%d latePeakX=%d", dark, earlyPeakX, latePeakX)
		}
		if _, ok := r.AccessNamed("归档 整理 demo 现在的实现方案"); !ok {
			t.Fatal("会话行应提供归档按钮")
		}

		// 移开鼠标后标题恢复静态。
		r.MoveTo(ui.Point{X: 500, Y: 300})
		r.Advance(time.Second)
		if diff := titleCropDiff(idleImg, r.Image(), b2); diff > 2 {
			t.Fatalf("深色模式 %v，移开悬停后标题未恢复静态，最大像素差 %d", dark, diff)
		}

		r.click("整理 demo 现在的实现方案")
		r.Advance(time.Second)
		if background("会话一") != idle || background("整理 demo 现在的实现方案") != active {
			t.Fatal("切换途中高亮未跟随点击，或被悬停覆盖")
		}
		saveShot(t, r.Image(), "sidebar-selected-"+mode)
		r.click("会话一")
	}
}
