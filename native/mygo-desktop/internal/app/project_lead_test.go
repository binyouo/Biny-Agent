package app

import (
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// 概况点开右侧一栏，点一件在原处看详情；Esc 先回列表，再收起。
func TestProjectStripOpensThePanel(t *testing.T) {
	r := projectRig(t, 1480, 920)
	strip := "项目里的事：4 件事 · 1 件在做 · 1 件排队 · 2 件等你"
	r.click(strip)
	r.Advance(time.Second)
	r.want("查看 登录按钮改成深蓝", "查看 补上导入失败的提示", "做完了（1）", "项目说明")
	r.wantNo("查看 去掉没用的依赖")
	r.shot("lead-panel")
	r.click("做完了（1）")
	r.Advance(time.Second)
	r.want("查看 去掉没用的依赖")
	r.click("查看 导出文件名带上日期")
	r.Advance(time.Second)
	r.want("你说的", "合并到项目", "交给「导出文件名带上日期」")
	r.Key(0, ui.KeyEscape)
	r.settle()
	r.want("查看 登录按钮改成深蓝")
	r.wantNo("交给「")
	r.Key(0, ui.KeyEscape)
	r.Advance(time.Second)
	r.wantNo("做完了（1）")
	r.click("导出文件名带上日期，等你看")
	r.click("回到项目里的事")
	r.want("查看 登录按钮改成深蓝")
	r.click("关闭项目里的事")
	r.Advance(time.Second)
	r.wantNo("查看 登录按钮改成深蓝")

	r.updateWork(workFixture("e", "去掉没用的依赖", "done", nil))
	r.want("项目里的事：1 件事都了结了")
	r.updateWork()
	r.wantNo("件事都了结了")
}

// 项目平时只有一行，手动展开才列出没了结的事，重开窗口还是上次的样子；点一件在项目对话里展开。
func TestProjectWorkNestsInTheSidebar(t *testing.T) {
	r := projectRig(t, 1480, 920)
	if r.sideHas("登录按钮改成深蓝，在做") {
		t.Fatal("没展开就列出来了")
	}
	r.MoveTo(ui.Point{X: 700, Y: 600})
	r.Advance(time.Second)
	r.shot("lead-sidebar-folded")
	before := len(r.backend.named("projectMain"))
	r.clickSide("展开项目里的事，4 件，2 件等你")
	r.Advance(time.Second)
	if r.sideHas("去掉没用的依赖，已合并") {
		t.Fatal("做完的不该留在侧栏里")
	}
	if again := newSidebar(r.store); !again.openWorks.PeekHas("p1") {
		t.Fatal("没有记住展开")
	}
	r.clickSide("导出文件名带上日期，等你看")
	r.want("交给「导出文件名带上日期」", "合并到项目")
	r.Advance(time.Second)
	r.MoveTo(ui.Point{X: 700, Y: 600})
	r.Advance(time.Second)
	r.shot("lead-sidebar")
	r.store.theme.Set("dark")
	r.Advance(time.Second)
	r.shot("lead-sidebar-dark")
	r.store.theme.Set("light")
	if len(r.backend.named("projectMain")) != before {
		t.Fatal("已经在项目对话里，不用重新打开")
	}

	// 收起后，来了新的事或正看着其中一件都不自己弹开。
	r.clickSide("收起项目里的事，4 件，2 件等你")
	r.Advance(time.Second)
	r.updateWork(workFixture("z", "新派的事", "running", nil), exportItem(), importItem(nil))
	for _, name := range []string{"新派的事，在做", "导出文件名带上日期，等你看"} {
		if r.sideHas(name) {
			t.Fatalf("收起后还列着 %s", name)
		}
	}
	if again := newSidebar(r.store); again.openWorks.PeekHas("p1") {
		t.Fatal("没有记住收起")
	}
	r.clickSide("展开项目里的事，3 件，2 件等你")
	r.Advance(time.Second)
	// 点项目本身，回到没有选中任何一件的对话。
	r.clickSide("示例项目")
	r.wantNo("交给「")

	// 从旧会话里点过来，也直接看到那件事。
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
	r.timeline("s1", 1, 1, params{"reset": true, "rows": demoRows()})
	r.Advance(time.Second)
	r.settle()
	r.want("以前的会话，回到「示例项目」的对话")
	r.shot("lead-old-session")
	r.clickSide("补上导入失败的提示，等你定")
	r.timeline("main", 2, 1, params{"reset": true, "rows": []any{workRow("a", "登录按钮改成深蓝")}})
	r.settle()
	if here := r.store.here(); here != projectMainRef {
		t.Fatalf("没有回到项目对话：%v", here)
	}
	r.want("交给「补上导入失败的提示」")
}

func TestProjectSidebarCapsLongLists(t *testing.T) {
	r := projectRig(t, 1480, 920)
	var items []params
	for i := range 9 {
		items = append(items, workFixture(string(rune('a'+i)), fmt.Sprintf("第 %d 件", i+1), "review", nil))
	}
	r.updateWork(items...)
	r.clickSide("展开项目里的事，9 件，9 件等你")
	r.Advance(time.Second)
	if !r.sideHas("第 5 件，等你看") || r.sideHas("第 6 件，等你看") {
		t.Fatal("侧栏先只列前几件")
	}
	r.clickSide("显示全部 · 还有 4 件")
	if !r.sideHas("第 9 件，等你看") {
		t.Fatal("没有列出全部")
	}
	r.clickSide("只看前几件")
	if r.sideHas("第 9 件，等你看") {
		t.Fatal("没有收回去")
	}
}

// 项目上面先说正在发生的：等你的和在做的，写明是哪个项目；正在看的那件不列，都没有时整段不显示。
func TestSidebarStatusSection(t *testing.T) {
	r := projectRig(t, 1480, 920)
	r.clickSide("示例项目：补上导入失败的提示，等你定")
	r.want("交给「补上导入失败的提示」")
	if r.sideHas("示例项目：补上导入失败的提示，等你定") || !r.sideHas("示例项目：登录按钮改成深蓝，在做") {
		t.Fatal("正在看的那件不该再列在上面")
	}
	r.clickSide("在做")
	r.Advance(time.Second)
	if r.sideHas("示例项目：登录按钮改成深蓝，在做") || !newSidebar(r.store).foldedStatus.PeekHas("running") {
		t.Fatal("没有收起或没有记住")
	}
	r.updateWork()
	r.wantNo("等你处理")
}

func (r *rig) sideHas(name string) bool {
	for _, info := range r.AccessAll() {
		if info.Name == name && info.Role == ui.RoleButton && info.Bounds.X < r.store.side.layout.width.Peek() {
			return true
		}
	}
	return false
}
