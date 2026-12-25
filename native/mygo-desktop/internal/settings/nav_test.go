package settings

import (
	"image/color"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestNavFeedbackStaysOnTarget(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("记忆")
	r.Advance(500 * time.Millisecond)
	// 取文字右侧的空白处，比较同一位置的底色，不绑定主题色值。
	background := func(row ui.Rect) color.RGBA {
		return r.Image().RGBAAt(int(row.X+row.W-20), int(row.Center().Y))
	}
	row := r.bounds("技能")
	rest := background(row)
	r.MoveTo(row.Center())
	r.Advance(200 * time.Millisecond)
	if background(row) == rest {
		t.Fatal("悬停时应有反馈")
	}
	r.MoveTo(ui.Point{X: row.X - 4, Y: row.Center().Y})
	r.Advance(200 * time.Millisecond)
	if background(row) != rest {
		t.Error("移到列表留白后仍有悬停底色")
	}

	targetRow := r.bounds("网络搜索")
	target := targetRow.Center()
	r.MoveTo(target)
	r.Advance(200 * time.Millisecond)
	hover := background(targetRow)
	r.Press(target, 0)
	r.Advance(100 * time.Millisecond)
	if background(targetRow) == hover || r.c.tab.Peek() != "记忆" {
		t.Error("按下时应给出反馈，松开前保留原页面")
	}
	r.Release(target)
	r.Advance(32 * time.Millisecond)
	if background(row) != rest {
		t.Error("跨行切换时选中背景遮住了中间的分类")
	}
	r.Advance(200 * time.Millisecond)
	selected := background(targetRow)
	r.MoveTo(ui.Point{})
	r.Advance(200 * time.Millisecond)
	if selected == hover || background(targetRow) != selected || r.c.tab.Peek() != "网络搜索" {
		t.Error("鼠标停留和移开时都应显示目标行的选中底色")
	}
}

func TestNavRevealsSelection(t *testing.T) {
	r := newRig(t, 800, 600)
	r.open("通用")
	r.enter("搜索设置", "关于")
	r.press(ui.KeyEnter)
	// 结果列表还在，Esc 回到分类。
	r.press(ui.KeyEscape)
	if r.c.query.Peek() != "" || !r.c.IsOpen() {
		t.Fatal("搜索结果里按 Esc 应回到分类而不关窗")
	}
	check := func() {
		t.Helper()
		item, ok := r.AccessByRole(ui.RoleButton, "关于")
		if !ok || !item.Selected || !near(item.Bounds.H, r.bounds("关于").H) {
			t.Fatalf("当前分类未完整显示：选中=%v，可见区域=%+v", item.Selected, item.Bounds)
		}
	}
	check()
	r.press(ui.KeyEscape)
	r.open("")
	check()
}
