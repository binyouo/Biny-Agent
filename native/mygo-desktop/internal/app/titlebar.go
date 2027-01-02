package app

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// changeBranch 切换或新建分支，成功后刷新项目快照和提交面板。
func (s *Store) changeBranch(method, project, branch, message string, done func(error)) {
	s.client.Invoke(func(workspace desk.Workspace, err error) {
		if err == nil {
			s.mergeWorkspace(workspace)
			s.panels.BranchChanged(project)
			s.tell(message + " " + branch)
		}
		done(err)
	}, method, project, branch)
}

// titleBar 位于对话区顶部，承载当前位置与连接状态。
func (s *Store) titleBar() {
	layout := &s.side.layout
	c := ui.Current()
	inline := func() float32 {
		if c.Size().Get().Width <= 720 {
			return 10
		}
		return 18
	}
	// 侧栏收起后，左侧要给红绿灯和三个常驻按钮留出位置；右侧让出浮动工具条，或 Windows 的窗口按钮。
	lead := func() float32 {
		return inline() + max(0, max(sidebarChromeWidth, layout.visual.Get())-layout.flow.Get())
	}
	trail := func() float32 {
		if s.panels.Open() {
			return inline()
		}
		return inline() + max(s.panels.RailInset(), kit.WindowControls())
	}
	ui.Row().DragWindow().Style(st.Position(st.Absolute), st.Top(0), st.Left(0), st.Right(0), st.Height(titlebarHeight), st.Align(st.Center), st.PaddingTop(10), st.PaddingLeft(lead), st.PaddingRight(trail)).Children(func() {
		ui.DynamicOn(s.personal.Get, func(p *personalUI) {
			if p != nil {
				ui.Text("Biny").Role(ui.RoleHeading).Style(kit.Font(kit.SizeBody), st.FontWeight(st.Semibold), st.NoWrap(true))
				return
			}
			s.breadcrumb()
		})
		s.connectionStatus()
	})
}

// breadcrumb 是「项目 / 会话」。点它在侧栏里找到当前会话；新任务页也显示，说明会在哪个项目里执行。
func (s *Store) breadcrumb() {
	project := ui.NewMemo(func() desk.Project { return s.workspace.Get().Project })
	// 在项目里时写项目的名字，其余写目录名。
	place := func() string {
		if s.inProject(desk.SessionRef{ProjectID: s.project.Get(), SessionID: s.session.Get()}) {
			return s.work.overview.Get()[project.Get().ID].Name
		}
		return project.Get().Name
	}
	title := func() string {
		if s.session.Get() == "" {
			return "新任务"
		}
		if s.viewingProjectMain() {
			return ""
		}
		return s.title()
	}
	ui.Show(func() bool { return project.Get().ID != "" }, func() {
		ui.Row().Role(ui.RoleGroup).Label("当前位置").Style(st.MinWidth(0), st.MaxWidth(st.Fill), st.Align(st.Center), st.Gap(2), kit.Font(kit.SizeBody)).Children(func() {
			inWork := func() bool { return s.work.ofSession(s.session.Get()) != nil }
			ui.ButtonBase().Label(func() string {
				if inWork() {
					return "回到项目对话 " + place()
				}
				return "在侧栏中显示 " + place()
			}).Tooltip(func() string {
				if inWork() {
					return "回到项目对话"
				}
				if project.Get().Missing {
					return "在侧栏中显示（路径不可用：" + project.Get().Path + "）"
				}
				return "在侧栏中显示"
			}).FocusRing(false).OnClick(func() {
				if ui.Untrack(inWork) {
					s.OpenProjectMain(project.Peek().ID, false)
					return
				}
				s.side.reveal(desk.SessionRef{ProjectID: project.Peek().ID, SessionID: s.session.Peek()})
			}).Style(
				st.Height(24), st.MaxWidth(200), st.NoShrink(true), st.Align(st.Center), st.Padding(0, 6), st.Radius(7), st.TextColor(kit.Secondary),
				st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Pressed(st.Scale(0.97)), kit.Interactive(kit.Quick), kit.FocusRing,
			).Children(func() {
				ui.Text(place).Style(st.SingleLine(true), st.MinWidth(0), st.When(func() bool { return project.Get().Missing }, st.TextColor(kit.Red)))
			})
			ui.Show(func() bool { return title() != "" }, func() {
				ui.Text("/").AccessHidden(true).Style(st.NoShrink(true), st.TextColor(kit.Tertiary), st.Opacity(0.6))
				s.markTitle(ui.Text(title).Style(st.SingleLine(true), st.MinWidth(0), st.Padding(0, 6), st.FontWeight(st.Medium)))
			})
		})
	})
}

// worktreeBar 在输入框上方标明任务会在独立工作树里执行，直接修改项目目录时不显示。
func (s *Store) worktreeBar() {
	composer := func() *Composer { return s.composer(s.composerKey()) }
	ui.Show(func() bool {
		return s.personal.Get() == nil && s.project.Get() != "" && (s.inWorktree() || composer().isolated.Get())
	}, func() {
		ui.Row().Role(ui.RoleGroup).Label("执行位置").Style(st.Width(st.Fill), st.MinWidth(0), st.NoShrink(true), st.Padding(0, 6, 0, 3)).Children(func() {
			ui.Show(func() bool { return s.session.Get() == "" }, func() {
				ui.ButtonBase().Label("取消独立工作树").Tooltip("发送时从当前分支的最新提交创建独立工作树，未提交的更改不会带进去。单击改回当前目录").FocusRing(false).
					OnClick(func() { s.currentComposer().setIsolated(false) }).Style(worktreeTag).Children(func() {
					kit.Icon("folder-git", 12)
					ui.Text("独立工作树")
					kit.Icon("close", 10)
				})
			}, s.runtime.worktreeLabel)
		})
	})
}

var worktreeTag = st.Of(
	st.Direction(st.Horizontal), st.Height(24), st.MaxWidth(260), st.MinWidth(0), st.Align(st.Center), st.Gap(5), st.Padding(0, 6), st.Radius(7), kit.Font(kit.SizeSmall), st.TextColor(kit.Tertiary),
	st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Pressed(st.Scale(0.97)), kit.Interactive(kit.Quick), kit.FocusRing,
)

// connectionStatus 只在后台没有就绪时出现。
func (s *Store) connectionStatus() {
	text := ""
	ui.Show(func() bool { return s.connecting.Get() != "" }, func() {
		ui.Row().Role(ui.RoleStatus).Style(st.Position(st.Absolute), st.Top(10), st.Right(func() float32 { return max(60, kit.WindowControls()+12) }), st.Height(titlebarHeight-10), st.Align(st.Center), st.Gap(6), st.TextColor(kit.Tertiary), kit.FadeRise(kit.Base, -4)).Children(func() {
			kit.Orb(kit.OrbConnecting, 14)
			kit.Shimmer(func() string {
				// 退场动画期间保留原文。
				if now := s.connecting.Get(); now != "" {
					text = now
				}
				return text
			}, kit.Font(12), st.NoWrap(true))
		})
	})
}
