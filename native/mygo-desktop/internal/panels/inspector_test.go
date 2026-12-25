package panels

import (
	"errors"
	"math"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func near(a, b float32) bool { return math.Abs(float64(a-b)) < 1 }

func (r *rig) column() ui.AccessInfo {
	r.t.Helper()
	return r.node(ui.RoleComplementary, "工作区工具")
}

func TestRailOpensAndHides(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.shot("rail-default")
	if bar := r.node(ui.RoleToolbar, "工作区工具").Bounds; !near(bar.X, 1190) || !near(bar.Y, 56) || !near(bar.W, 38) {
		t.Fatalf("工具条位置：%+v", bar)
	}
	r.click("文件")
	r.run(400 * time.Millisecond)
	if box := r.column().Bounds; !near(box.X, 780) || !near(box.W, 460) {
		t.Fatalf("检查器位置：%+v", box)
	}
	if len(r.nodes("工作区工具")) != 1 {
		t.Fatal("检查器展开后工具条应隐藏")
	}
	r.click("收起工作区工具")
	r.run(400 * time.Millisecond)
	if r.panels.Open() {
		t.Fatal("应收起检查器")
	}
	r.clean()
}

func TestRailAutoHide(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.click("自动隐藏工具栏")
	r.MoveTo(at(400, 400))
	r.run(800 * time.Millisecond)
	if len(r.nodes("保持工具栏展开")) != 0 {
		t.Fatal("指针离开后工具条应收起")
	}
	r.shot("rail-autohide")
	r.MoveTo(at(1236, 80))
	r.run(400 * time.Millisecond)
	r.click("保持工具栏展开")
	r.MoveTo(at(400, 400))
	r.run(800 * time.Millisecond)
	r.want("自动隐藏工具栏")
}

func TestInspectorResize(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.open(Files)
	r.Drag(at(1480-460+1, 500), at(1480-560+1, 500))
	r.settle()
	if box := r.column().Bounds; !near(box.W, 560) {
		t.Fatalf("拖动后的宽度：%v", box.W)
	}
	if got := r.count("setFilePanelWidth", 1).Args[0]; got != 560.0 {
		t.Fatalf("保存的宽度：%v", got)
	}
	// 可用宽度是 1480-260-360=860，接近最大宽度 24px 内吸附补齐。
	r.Drag(at(1480-560+1, 500), at(1480-840+1, 500))
	r.run(400 * time.Millisecond)
	if box := r.column().Bounds; !near(box.W, 860) {
		t.Fatalf("应补齐到最大宽度：%v", box.W)
	}
	r.node(ui.RoleSplitter, "调整检查器宽度")
	r.focus("调整检查器宽度")
	r.KeyPress(0, ui.KeyRight)
	r.settle()
	if got := r.count("setFilePanelWidth", 3).Args[0]; got != 844.0 {
		t.Fatalf("方向键后的宽度：%v", got)
	}
	r.run(400 * time.Millisecond)
	r.ClickCount(at(1480-844+2, 500), 2)
	r.run(400 * time.Millisecond)
	if box := r.column().Bounds; !near(box.W, 460) {
		t.Fatalf("双击应恢复默认宽度：%v", box.W)
	}
	r.clean()
}

func TestTabsKeyboardAndShortcuts(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.panels.ChangeCount = func() int { return 3 }
	r.panels.SetWidth(760)
	r.KeyPress(ui.Cmd|ui.Shift, ui.KeyD)
	r.run(400 * time.Millisecond)
	if !r.panels.Showing(Changes) {
		t.Fatal("⌘⇧D 应打开变更")
	}
	r.shot("header-wide")
	r.focus("变更，3 个文件")
	r.KeyPress(0, ui.KeyRight)
	r.settle()
	if !r.panels.Showing(Commit) || !r.Focused("提交") {
		t.Fatal("→ 应切到提交并移动焦点")
	}
	r.KeyPress(0, ui.KeyRight)
	r.settle()
	if !r.panels.Showing(Tools) || !r.Focused("工具") {
		t.Fatal("→ 应切到工具并移动焦点")
	}
	r.KeyPress(0, ui.KeyEnd)
	r.settle()
	if !r.panels.Showing(References) {
		t.Fatal("End 应切到最后一个面板")
	}
	r.KeyPress(ui.Cmd, ui.KeyP)
	r.settle()
	r.KeyPress(ui.Cmd, ui.KeyP)
	r.settle()
	if r.panels.Open() {
		t.Fatal("再次按 ⌘P 应收起")
	}
}

func TestSourceChange(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open(Files)
	r.session.Set(desk.SessionRef{ProjectID: "p1", SessionID: "s2"})
	r.run(400 * time.Millisecond)
	if r.panels.Open() {
		t.Fatal("切换会话应收起未固定的检查器")
	}
	r.open(Files)
	r.click("切换会话时保持工具栏展开")
	r.session.Set(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
	r.run(400 * time.Millisecond)
	if !r.panels.Open() {
		t.Fatal("固定后切换会话应保持展开")
	}
	r.project.Set(desk.Project{ID: "p2", Name: "other", Path: "/work/other"})
	r.run(400 * time.Millisecond)
	if r.panels.Open() || r.panels.pinned.Peek() {
		t.Fatal("切换项目应收起并取消固定")
	}
	r.clean()
}

var errTest = errors.New("示例错误")
