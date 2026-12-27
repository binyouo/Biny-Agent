package app

import (
	"encoding/base64"
	"fmt"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// View 是主窗口内容。窗口关闭后整棵视图销毁，Store 留在内存，重开时直接接上。
func (s *Store) View() {
	c := ui.Current()
	s.mountTheme()
	s.mountPersonal()
	s.work.mount()
	s.mountPresence()
	s.shortcuts()
	layout := &s.side.layout
	layout.mount()
	ui.Watch(c.WindowActive().Get, func(active, _ bool) {
		if !active {
			layout.blur()
		}
	})
	ui.Box().Style(fill(), st.Background(kit.Surface)).OnPointerMove(func(x, y float32) {
		s.pointer.Set(kit.PointerAt{X: x, Y: y, Inside: true})
		layout.pointer(x, y)
	}).OnHover(func(in bool) {
		if !in {
			s.pointer.Set(kit.PointerAt{})
		}
	}).Children(func() {
		ui.Row().Style(fill()).Children(func() {
			ui.Box().Style(st.NoShrink(true), st.Width(func() float32 { return layout.flow.Get() }))
			s.mainColumn()
			s.work.rail()
			s.panels.View()
		})
		s.side.view()
	})
	s.dialogViews()
	s.slashDialog()
	s.goalDialogView()
	s.search.view()
	s.capture.mount()
	s.notices.View()
	var tick func()
	tick = func() {
		s.clock.Set(s.clock.Peek() + 1)
		c.After(time.Minute, tick)
	}
	c.After(time.Minute, tick)
}

// mountTheme 让窗口跟随主题、字号和字体偏好。每个窗口各挂载一次。
func (s *Store) mountTheme() {
	c := ui.Current()
	ui.Effect(func() {
		size, family := kit.FontSize.Get(), kit.FontFamily.Get()
		light, dark := kit.Theme(false, size, family), kit.Theme(true, size, family)
		c.SetThemes(light, dark)
		switch s.theme.Get() {
		case "light":
			c.SetTheme(light)
		case "dark":
			c.SetTheme(dark)
		default:
			c.SetTheme(nil)
		}
		// 统一悬停提示外观与进退场动效，对齐桌面端提示样式。
		// SetTooltipStyle 要求所有属性均为常量，因此字号与字体在这里按当前偏好算成常量值。
		tip := []st.Attr{
			st.MaxWidth(260), st.Padding(6, 10), st.Radius(8),
			st.Background(kit.Raised), st.TextColor(kit.Text),
			st.FontSize(kit.SizeSmall * size / kit.DefaultFontSize), st.LineHeight(1.45),
			kit.Float,
			ui.Animate(&ui.Transition{
				Animation:    kit.Snappy,
				Opacity:      true,
				Pose:         true,
				ExitDuration: 90 * time.Millisecond,
				Flip:         true,
			}),
			st.Enter(st.Opacity(0), st.Y(4), st.Scale(0.94)),
			st.Exit(st.Opacity(0), st.Y(2), st.Scale(0.98)),
		}
		if stack := kit.UIStack(family); stack != "" {
			tip = append(tip, st.Font(stack))
		}
		c.SetTooltipStyle(st.Of(tip...))
	})
}

// ModalOpen 报告主窗口当前是否有快速搜索或弹窗遮罩打开。系统菜单快捷键据此避让弹窗。
func (s *Store) ModalOpen() bool {
	if s.search.open.Peek() || s.slashResult.Peek() != nil || s.goalEdit.Peek() != nil {
		return true
	}
	d := s.dialogs
	return d.date.Peek().URI != "" || d.sources.Peek().URI != "" || d.rename.Peek().Kind != "" || d.newProject.Peek() || d.project.Peek() || s.projects.open.Peek() || s.runtime.open.Peek() || s.delivery.open.Peek() || s.capture.open.Peek()
}

// shortcuts 登记主窗口的快捷键，组合键可以在设置的「快捷键」页修改。
func (s *Store) shortcuts() {
	bind := func(id string, run func()) {
		kit.BindAction(id, func() {
			if !ui.Current().ShortcutRepeated() && !s.ModalOpen() {
				run()
			}
		})
	}
	bind("new-task", s.NewTopLevelTask)
	bind("open-project", s.OpenProject)
	bind("search", s.OpenSearch)
	bind("focus-input", s.FocusInput)
	bind("toggle-sidebar", s.ToggleSidebar)
	bind("toggle-inspector", s.ToggleInspector)
	bind("settings", func() { s.OpenSettings("") })
	bind("stop", s.Stop)
	s.zoomShortcuts()
}

func (s *Store) zoomShortcuts() {
	kit.BindAction("zoom-in", func() { s.setFontSize(kit.FontSize.Peek() + 1) })
	kit.BindAction("zoom-out", func() { s.setFontSize(kit.FontSize.Peek() - 1) })
	kit.BindAction("zoom-reset", func() { s.setFontSize(kit.DefaultFontSize) })
}

// current 是目录里正在显示的会话。
func (s *Store) current() (desk.Session, bool) {
	here := desk.SessionRef{ProjectID: s.project.Get(), SessionID: s.session.Get()}
	for _, session := range s.catalog.sessions.Get() {
		if here.SessionID != "" && session.Ref() == here {
			return session, true
		}
	}
	return desk.Session{}, false
}

func (s *Store) title() string {
	if s.session.Get() == "" {
		return ""
	}
	if session, ok := s.current(); ok {
		return sessionTitle(session)
	}
	return s.state.Get().Title
}

// inWorktree 表示当前会话在独立的 Git 工作树里执行。刚创建的会话还没进目录时，沿用发送前的选择。
func (s *Store) inWorktree() bool {
	if s.session.Get() == "" {
		return false
	}
	session, _ := s.current()
	return session.Isolation == "worktree" || s.composer(s.composerKey()).isolated.Get()
}

// root 是当前会话执行时所在的目录。
func (s *Store) root() string {
	return firstOf(s.state.Peek().Checkout, s.workspace.Peek().Project.Path)
}

// localPath 把回复里的路径换成会话目录内的相对路径。工作树放在项目目录里，先按它自己的位置截取。
func (s *Store) localPath(target string) (string, bool) {
	if path, ok := projectPath(target, s.root()); ok {
		return path, true
	}
	return projectPath(target, s.workspace.Peek().Project.Path)
}

// fileArgs 是读取文件的参数。独立工作树会话附上会话编号，读它自己的检出。
func (s *Store) fileArgs(project string, args ...any) []any {
	args = append([]any{project}, args...)
	if project == s.project.Peek() && ui.Untrack(s.inWorktree) {
		args = append(args, s.session.Peek())
	}
	return args
}

// mainColumn 是对话区。内容位于标题栏下方，首页让输入区居中。
func (s *Store) mainColumn() {
	ui.ZStack().Role(ui.RoleMain).Style(st.Grow(1), st.Basis(0), st.MinWidth(0), st.Height(st.Fill), st.Background(kit.Surface)).Children(func() {
		ui.Show(func() bool { return s.phase.Get() == bridge.Failed || s.bootError.Get() != "" }, s.failedView, func() {
			ui.Show(s.personalPageOpen, func() { s.personal.Peek().page() })
			content := ui.Column().Hidden(s.personalPageOpen).Style(fill(), st.PaddingTop(titlebarHeight), st.Align(st.Center), st.When(s.hero, st.Justify(st.Center)))
			s.markContent(content)
			content.Children(func() {
				s.sessionLimitBanner()
				ui.Show(s.hero, s.heroView, func() { ui.Show(s.emptyChat, s.emptyView, s.timelineView) })
				s.composerArea(s.hero)
			})
		})
		s.titleBar()
		s.panels.Rail()
	})
}

// emptyChat 是还没说过话的项目对话，输入区留在底部。
func (s *Store) emptyChat() bool {
	return (s.session.Get() == "" || s.viewingProjectMain()) && len(s.rows.Get()) == 0 && !s.loading.Get()
}

func (s *Store) emptyView() {
	ui.Show(s.viewingProjectMain, s.work.welcome, s.emptyDraft)
}

func (s *Store) emptyDraft() {
	ui.Row().Style(st.Grow(1), st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.TextColor(kit.Secondary)).Children(func() {
		kit.Icon("message", 20)
		ui.Text(func() string {
			if s.project.Get() == "" {
				return "先打开一个项目，即可开始对话"
			}
			return "开始一段新的对话"
		})
		ui.Show(func() bool { return s.project.Get() == "" }, func() { kit.PrimaryButton("打开项目…", s.OpenProject) })
	})
}

func (s *Store) failedView() {
	ui.Column().Style(st.Grow(1), st.Align(st.Center), st.Justify(st.Center), st.Gap(10), st.Padding(24)).Children(func() {
		kit.Icon("circle-alert", 22).Style(st.TextColor(kit.Red))
		ui.Show(func() bool { return s.phase.Get() == bridge.Failed }, func() {
			ui.Text("后台没有启动").Style(kit.Font(15), st.FontWeight(st.Semibold))
			ui.Text(s.phaseError).Selectable().Style(st.TextColor(kit.Secondary), st.MaxWidth(520), st.TextAlign(st.Center))
			kit.PrimaryButton("重新启动", s.client.Retry)
		}, func() {
			ui.Text("无法读取设置和项目").Style(kit.Font(15), st.FontWeight(st.Semibold))
			ui.Text(s.bootError).Selectable().Style(st.TextColor(kit.Secondary), st.MaxWidth(520), st.TextAlign(st.Center))
			kit.PrimaryButton("重试", s.bootstrap)
		})
	})
}

// dataImage 解码项目图标等内嵌图片，格式不支持时返回 nil。
func dataImage(url string) ui.ImageSource {
	head, body, found := strings.Cut(url, ";base64,")
	if !found || !strings.HasPrefix(head, "data:image/") {
		return nil
	}
	data, err := base64.StdEncoding.DecodeString(body)
	if err != nil {
		return nil
	}
	if strings.HasPrefix(head, "data:image/svg") {
		if svg, err := ui.ParseSVG(data); err == nil {
			return svg
		}
		return nil
	}
	if bitmap, err := ui.DecodeBitmap(data); err == nil {
		return bitmap
	}
	return nil
}

// picture 是一张读取中或已读到的图片。
type picture struct {
	bitmap  *ui.Signal[*ui.Bitmap]
	loading *ui.Signal[bool]
}

// picture 返回项目内或附件里的图片，首次使用时读取。small 为真时只要缩略图。
func (s *Store) picture(projectID, path string, small bool) *picture {
	key := fmt.Sprint(projectID, "|", path, "|", small)
	if existing := s.pictures[key]; existing != nil {
		return existing
	}
	// 只保留最近用到的一批，重新显示时再读。
	if len(s.pictures) >= 64 {
		clear(s.pictures)
	}
	entry := &picture{bitmap: ui.NewSignal[*ui.Bitmap](nil), loading: ui.NewSignal(true)}
	s.pictures[key] = entry
	s.client.Invoke(func(source string, err error) {
		entry.loading.Set(false)
		if err != nil {
			delete(s.pictures, key)
			return
		}
		if bitmap, ok := dataImage(source).(*ui.Bitmap); ok {
			entry.bitmap.Set(bitmap)
		}
	}, "readInlineImage", projectID, path, small)
	return entry
}

// SettingsOpen 报告设置窗口是否打开。
func (s *Store) SettingsOpen() bool { return ui.Untrack(s.settings.IsOpen) }

// CloseSettings 关闭设置窗口，有未保存的更改时先询问。用户取消时回调 false。
func (s *Store) CloseSettings(done func(closed bool)) { s.settings.RequestClose(done) }

// HasRunningTasks 汇总当前会话和侧栏里仍在运行或等待确认的任务。
func (s *Store) HasRunningTasks() bool {
	return s.state.Get().Busy || slices.ContainsFunc(s.catalog.sessions.Get(), desk.Session.Running)
}

func (s *Store) FocusInput() {
	if s.panels.FocusAddress() {
		return
	}
	if p := s.personal.Peek(); p != nil {
		p.chat()
	}
	s.focusComposer()
}
func (s *Store) ToggleSidebar()   { s.side.layout.toggle() }
func (s *Store) ToggleInspector() { s.panels.ToggleInspector() }

// ChangeFontSize 按步长调整字号，0 表示恢复默认。
func (s *Store) ChangeFontSize(step float32) {
	if step == 0 {
		s.setFontSize(kit.DefaultFontSize)
		return
	}
	s.setFontSize(kit.FontSize.Peek() + step)
}

// sessionLimitBanner 在会话接近本地文件上限时提醒并可分叉出新会话。
func (s *Store) sessionLimitBanner() {
	ui.Show(func() bool {
		state := s.state.Get()
		return state.SessionID != "" && state.Limits != nil && state.Limits.NearSizeLimit && s.limitDismissed.Get() != state.SessionID
	}, func() {
		ui.Dynamic(func() {
			state := s.state.Get()
			limits := state.Limits
			if limits == nil || !limits.NearSizeLimit || s.limitDismissed.Get() == state.SessionID {
				return
			}
			ui.Row().Role(ui.RoleStatus).Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(10), st.Padding(8, 14), st.PaddingRight(func() float32 { return 14 + s.panels.RailInset() }), st.Background(kit.AmberBg), st.BorderWidth(1, 0, 1, 0), st.BorderColor(kit.Amber)).Children(func() {
				kit.Icon("warning", 14).Style(st.TextColor(kit.Amber), st.NoShrink(true))
				ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(2)).Children(func() {
					ui.Text(fmt.Sprintf("这个会话已写入 %.1f MB / %d MB（%d 个事件）。", float64(limits.SizeBytes)/1048576, limits.MaxSizeBytes/1048576, limits.EventCount)).Style(kit.Font(12), st.TextColor(kit.Amber), st.FontWeight(st.Medium))
					ui.Text(func() string {
						if s.viewingMain() {
							return "接近上限后可能无法继续，请在个人助手设置中新建主对话。"
						}
						if s.viewingProjectMain() {
							return "接近上限后可能无法继续，建议开始新的对话。项目里的事都还在，这段对话会收进「以前的会话」。"
						}
						return "接近上限后可能无法继续，越大打开和回放越慢，建议分叉出新会话继续。"
					}).Style(kit.Font(11), st.TextColor(kit.Secondary))
				})
				ui.Show(s.viewingProjectMain, func() {
					kit.Button("开始新的对话", func() { s.OpenProjectMain(s.project.Peek(), true) }).Disabled(func() bool { return s.state.Get().Busy })
				})
				ui.Show(func() bool { return !s.viewingMain() && !s.viewingProjectMain() }, func() {
					kit.Button("分叉新会话", func() { s.BranchSession(s.here()) }).Disabled(func() bool { return s.state.Get().Busy })
				})
				kit.FilledIconButton("close", 24, 14, "忽略会话大小提示", func() { s.limitDismissed.Set(state.SessionID) })
			})
		})
	})
}
