package app

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func (r *rig) bounds(name string) ui.Rect {
	r.t.Helper()
	info, ok := r.AccessNamed(name)
	if !ok {
		r.t.Fatalf("找不到「%s」：%q", name, r.Texts())
	}
	return info.Bounds
}

func TestBreadcrumbRevealsProjectInSidebar(t *testing.T) {
	r := started(t)
	r.open("s1", 1, userRow("u", "测试"))
	r.state("s1", func(*SessionState) {})
	d := r.store.side
	crumb := r.bounds("在侧栏中显示 示例项目")
	if left := d.layout.width.Peek(); crumb.X < left || crumb.X > left+30 || crumb.Y+crumb.H > titlebarHeight {
		t.Fatalf("项目应在标题栏左侧：%+v", crumb)
	}
	r.shot("breadcrumb")

	d.openProjects.Delete("p1")
	d.folded.Add("projects")
	d.layout.toggle()
	r.Advance(time.Second)
	r.click("在侧栏中显示 示例项目")
	r.Advance(400 * time.Millisecond)
	if d.layout.collapsed.Peek() || d.folded.PeekHas("projects") || !d.openProjects.Has("p1") || d.revealed.Peek() != r.store.here() {
		t.Fatalf("没有在侧栏找到会话：收起=%t 分区收起=%t 项目=%t 目标=%v", d.layout.collapsed.Peek(), d.folded.PeekHas("projects"), d.openProjects.Has("p1"), d.revealed.Peek())
	}
	r.Advance(200 * time.Millisecond)
	r.shot("breadcrumb-revealed")
	r.Advance(2 * time.Second)
	if d.revealed.Peek() != (desk.SessionRef{}) {
		t.Fatal("定位结束后，重建的行不应再次滚动")
	}
	if len(r.backend.named("selectProject")) != 0 || r.store.session.Peek() != "s1" {
		t.Fatal("定位项目不应离开当前会话")
	}
}

func TestBreadcrumbScrollsToSessionBeyondLimit(t *testing.T) {
	r := newRig(t, 1000, 420)
	var sessions []desk.Session
	for i := range 20 {
		sessions = append(sessions, desk.Session{ID: fmt.Sprint("s", i), Title: fmt.Sprint("会话", i), Status: "completed"})
	}
	r.ready(sessions...)
	r.open("s15", 1, userRow("u", "测试"))
	r.state("s15", func(*SessionState) {})
	if _, ok := r.AccessByRole(ui.RoleButton, "会话15"); ok {
		t.Fatal("会话应先收在「显示全部」里")
	}
	r.click("在侧栏中显示 示例项目")
	for range 20 {
		r.Advance(50 * time.Millisecond)
	}
	row, ok := r.AccessByRole(ui.RoleButton, "会话15")
	if !ok || row.Offscreen || row.Bounds.Y < 41 || row.Bounds.Y+row.Bounds.H > 420-46 {
		t.Fatalf("当前会话没有滚到可见处：%t %+v", ok, row)
	}
	r.shot("breadcrumb-scrolled")
}

func TestNewTaskCreatesWorktreeOnlyWhenSending(t *testing.T) {
	r := started(t)
	if _, ok := r.AccessByRole(ui.RoleGroup, "执行位置"); ok {
		t.Fatal("在项目目录里执行的新任务不应显示执行位置")
	}
	r.store.NewTask("p1", false, true)
	r.settle()
	r.want("独立工作树")
	drafts := len(r.backend.named("startDraft"))
	r.shot("strip-worktree")
	r.backend.set("send", errors.New("无法创建工作树"))
	r.typeMessage("隔离执行")
	r.Key(0, ui.KeyEnter)
	r.settle()
	if sends := r.backend.named("send"); len(sends) != 1 || sends[0].Params["isolated"] != true || r.input() != "隔离执行" {
		t.Fatalf("应由发送请求说明执行位置，创建失败时草稿应保留：%+v %q", sends, r.input())
	}
	r.click("取消独立工作树")
	if calls := r.backend.named("startDraft"); len(calls) != drafts+1 || calls[drafts].Args[1] != nil || calls[drafts].Args[2] != true {
		t.Fatalf("改回当前目录应放弃后台草稿：%+v", calls)
	}

	r.store.NewTask("p1", false, true)
	r.settle()
	r.backend.set("send", Receipt{SessionID: "s9"})
	r.click("发送消息")
	r.settle()
	if sends := r.backend.named("send"); len(sends) != 2 || sends[1].Params["isolated"] != true {
		t.Fatalf("应在独立工作树里执行：%+v", sends)
	}
	if r.store.session.Peek() != "s9" || !ui.Untrack(r.store.inWorktree) {
		t.Fatal("新会话应标明独立工作树")
	}
}

func TestHeroNamesProjectInTitlebar(t *testing.T) {
	r := started(t)
	r.shot("hero")
	if crumb := r.bounds("在侧栏中显示 示例项目"); crumb.Y+crumb.H > titlebarHeight {
		t.Fatalf("首页应在标题栏显示项目：%+v", crumb)
	}
}

func TestWorktreeBarFollowsSession(t *testing.T) {
	r := newRig(t, 1000, 720)
	r.ready(desk.Session{ID: "s1", Title: "会话一", Status: "completed", Isolation: "worktree"})
	r.open("s1", 1, userRow("u", "测试"))
	r.state("s1", func(*SessionState) {})
	r.want("独立工作树")
	// 刚建好的工作树不算合并过；需要处理的状态在任务结束后直接写出来。
	// 请求在后台发出，等它到了再数。
	r.request("worktree.read", 0)
	reads := len(r.backend.named("worktree.read"))
	for _, step := range []struct {
		status params
		want   string
	}{
		{params{"sessionId": "s1", "status": "active", "exists": true, "mergedIntoBase": true, "unchanged": true}, "独立工作树"},
		{params{"sessionId": "s1", "status": "conflicted", "exists": true}, "有合并冲突"},
		{params{"sessionId": "s1", "status": "active", "exists": false}, "工作树不可用"},
		{params{"sessionId": "s1", "status": "active", "exists": true, "problem": "unreadable"}, "读不了状态"},
		{params{"sessionId": "s1", "status": "active", "exists": true, "problem": "off-branch"}, "不在原来的分支"},
		{params{"sessionId": "s1", "status": "active", "exists": true, "mergedIntoBase": true}, "已合并"},
	} {
		r.backend.set("worktree.read", params{"status": step.status})
		r.state("s1", func(state *SessionState) { state.Busy = true })
		r.state("s1", func(state *SessionState) { state.Busy = false })
		r.settle()
		r.want(step.want)
	}
	if now := len(r.backend.named("worktree.read")); reads != 1 || now != 7 {
		t.Errorf("工作树状态读取了 %d、%d 次", reads, now)
	}

	r = started(t)
	r.open("s1", 1, userRow("u", "测试"))
	r.state("s1", func(*SessionState) {})
	if _, ok := r.AccessByRole(ui.RoleGroup, "执行位置"); ok {
		t.Fatal("在项目目录里执行的会话不应显示执行位置")
	}
}

func TestBreadcrumbShrinksLongTitle(t *testing.T) {
	r := newRig(t, 720, 560)
	r.ready(desk.Session{ID: "s1", Title: "一个非常长的会话标题用来确认窄窗口里只截断标题而不会挤掉项目名称或盖住右侧工具条", Status: "completed"})
	r.open("s1", 1, userRow("u", "测试"))
	r.state("s1", func(*SessionState) {})
	r.store.side.layout.toggle()
	r.Advance(time.Second)
	r.shot("breadcrumb-narrow")
	group, ok := r.AccessByRole(ui.RoleGroup, "当前位置")
	crumb := r.bounds("在侧栏中显示 示例项目")
	if !ok || crumb.X < sidebarChromeWidth || crumb.W < 60 || group.Bounds.X+group.Bounds.W > 720-r.store.panels.RailInset() {
		t.Fatalf("标题栏布局越界：%+v %+v", group.Bounds, crumb)
	}
}
