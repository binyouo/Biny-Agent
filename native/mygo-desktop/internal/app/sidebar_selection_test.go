package app

import (
	"image/color"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestSidebarSessionHighlight(t *testing.T) {
	r := newRig(t, 800, 600)
	r.ready(sessionOne, sessionTwo)
	r.open("s1", 1)
	row := func(title string) ui.Rect {
		t.Helper()
		item, ok := r.AccessNamed(title)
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
		r.SetDark(dark)
		r.MoveTo(ui.Point{X: 500, Y: 300})
		r.Advance(time.Second)
		active, idle := background("会话一"), background("会话二")
		if active == idle {
			t.Fatalf("深色模式 %v，选中和普通会话底色相同 %v", dark, active)
		}
		// 悬停只加一层浅底色，不提亮标题，移开时不会出现明显的明暗跳动。
		r.MoveTo(row("会话二").Center())
		r.Advance(time.Second)
		hover := background("会话二")
		if hover == idle || hover == active || background("会话一") != active {
			t.Fatalf("悬停应只显示浅底色：普通 %v，悬停 %v，选中 %v", idle, hover, background("会话一"))
		}
		if _, ok := r.AccessNamed("归档 会话二"); !ok {
			t.Fatal("会话行应提供归档按钮")
		}
		r.click("会话二")
		r.Advance(time.Second)
		if background("会话一") != idle || background("会话二") != active {
			t.Fatal("切换途中高亮未跟随点击，或被悬停覆盖")
		}
		r.click("会话一")
	}
}
