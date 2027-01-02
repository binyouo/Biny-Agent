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

		// 悬停保持底色不变，只照亮鼠标附近的标题，右侧替换为归档和删除按钮。
		r.MoveTo(ui.Point{X: b2.X + 20, Y: b2.Center().Y})
		r.Advance(time.Second)
		hoverEarly := r.Image()
		hover := hoverEarly.RGBAAt(int(b2.X+4), int(b2.Center().Y))
		if hover != idle || background("会话一") != active {
			t.Fatalf("深色模式 %v，悬停不应改变行底色：普通 %v，悬停 %v，选中 %v", dark, idle, hover, background("会话一"))
		}
		earlyPeak, earlyPeakX, _ := titleStats(hoverEarly, b2, idle, dark)
		saveShot(t, hoverEarly, "sidebar-hover-early-"+mode)

		// 停住不动时光也停住，移动后才跟过去。
		r.Advance(550 * time.Millisecond)
		if diff := titleCropDiff(hoverEarly, r.Image(), b2); diff > 2 {
			t.Fatalf("深色模式 %v，鼠标不动时标题仍在变化，最大像素差 %d", dark, diff)
		}
		r.MoveTo(ui.Point{X: b2.X + 90, Y: b2.Center().Y})
		r.Advance(time.Second)
		hoverLate := r.Image()
		latePeak, latePeakX, _ := titleStats(hoverLate, b2, idle, dark)
		saveShot(t, hoverLate, "sidebar-hover-late-"+mode)

		if earlyPeak <= idlePeak+120 || latePeak <= idlePeak+120 {
			t.Fatalf("深色模式 %v，悬停标题峰值应显著高于静态：idle=%d early=%d late=%d", dark, idlePeak, earlyPeak, latePeak)
		}
		if latePeakX <= earlyPeakX+20 || titleCropDiff(hoverEarly, hoverLate, b2) < 25 {
			t.Fatalf("深色模式 %v，光应跟随鼠标向右移动：earlyPeakX=%d latePeakX=%d", dark, earlyPeakX, latePeakX)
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

// 底色块在按下时滑向目标行，松开在行外时滑回当前会话。
func TestSidebarGroundFollowsPress(t *testing.T) {
	r := newRig(t, 800, 600)
	r.ready(sessionOne, desk.Session{ID: "s2", ProjectID: "p1", Title: "会话二", UpdatedAt: "2026-04-01T11:55:00Z"})
	r.open("s1", 1)
	r.SetDark(false)
	ground := func(title string) color.RGBA {
		t.Helper()
		item, ok := r.AccessByRole(ui.RoleButton, title)
		if !ok {
			t.Fatalf("找不到侧栏会话 %q", title)
		}
		return r.Image().RGBAAt(int(item.Bounds.X+4), int(item.Bounds.Center().Y))
	}
	r.MoveTo(ui.Point{X: 500, Y: 300})
	r.Advance(time.Second)
	active, idle := ground("会话一"), ground("会话二")
	if active == idle {
		t.Fatal("当前会话没有底色")
	}
	item, _ := r.AccessByRole(ui.RoleButton, "会话二")
	r.Press(item.Bounds.Center(), 0)
	r.Advance(40 * time.Millisecond)
	saveShot(t, r.Image(), "sidebar-ground-sliding")
	if ground("会话二") == active && ground("会话一") == idle {
		t.Fatal("底色应滑过去，而不是直接跳到新行")
	}
	r.Advance(time.Second)
	if ground("会话二") != active || ground("会话一") != idle {
		t.Fatal("按住时底色应到达被按下的行")
	}
	r.MoveTo(ui.Point{X: 500, Y: 300})
	r.Release(ui.Point{X: 500, Y: 300})
	r.Advance(time.Second)
	if ground("会话一") != active || ground("会话二") != idle {
		t.Fatal("在行外松开后底色应回到当前会话")
	}
}

// 切走时旧会话的标题从亮色直接过渡到常态颜色，中途不能比常态更暗。
func TestSidebarTitleStaysVisibleOnSwitch(t *testing.T) {
	r := newRig(t, 800, 600)
	r.ready(sessionOne, desk.Session{ID: "s2", ProjectID: "p1", Title: "会话二", UpdatedAt: "2026-04-01T11:55:00Z"})
	r.open("s1", 1)
	bounds := func(title string) ui.Rect {
		t.Helper()
		item, ok := r.AccessByRole(ui.RoleButton, title)
		if !ok {
			t.Fatalf("找不到侧栏会话 %q", title)
		}
		return item.Bounds
	}
	for _, dark := range []bool{false, true} {
		r.SetDark(dark)
		r.MoveTo(ui.Point{X: 500, Y: 300})
		r.Advance(time.Second)
		peak := func() int {
			box, img := bounds("会话一"), r.Image()
			value, _, _ := titleStats(img, box, img.RGBAAt(int(box.X+4), int(box.Center().Y)), dark)
			return value
		}
		at := bounds("会话二").Center()
		r.MoveTo(at)
		r.Press(at, 0)
		r.Advance(time.Second)
		r.Release(at)
		var frames []int
		for range 15 {
			r.Advance(16 * time.Millisecond)
			frames = append(frames, peak())
		}
		r.Advance(time.Second)
		rest := peak()
		for i, value := range frames {
			if value < rest-6 {
				t.Fatalf("深色模式 %v，第 %d 帧旧会话标题变暗：%d，常态 %d", dark, i, value, rest)
			}
		}
		r.click("会话一")
		r.Advance(time.Second)
	}
}

// 收起的分区写明里面有几项，重启后仍然收着。
func TestSidebarSectionsStayFolded(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.ready(sessionOne, sessionTwo)
	r.click("目录")
	r.Advance(time.Second)
	r.settle()
	r.shot("sidebar-folded")
	if !r.store.prefs.Bool(foldPreference + "projects") {
		t.Fatal("没有记住收起的目录")
	}
	if again := newSidebar(r.store); again.projects.Peek() || !again.pinned.Peek() {
		t.Fatal("重启后没有恢复原来的展开状态")
	}
	r.click("目录")
	if r.store.prefs.Bool(foldPreference + "projects") {
		t.Fatal("展开后仍记着收起")
	}
}
