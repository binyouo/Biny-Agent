package settings

import (
	"cmp"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	instant = 80 * time.Millisecond
	fast    = 150 * time.Millisecond
	steady  = 200 * time.Millisecond
	// pageEnter 是换页时内容淡入的时长。
	pageEnter = 240 * time.Millisecond
)

var (
	easeOut      = ui.CubicBezier(0.16, 1, 0.3, 1)
	none         = st.RGBA(0, 0, 0, 0)
	focusOutline = st.FocusVisible(st.Shadow(st.BoxShadow{Spread: 1, Color: kit.Accent}))
	body         = st.Of(kit.Font(kit.SizeSettings), st.LineHeight(1.45), st.TextColor(kit.Text))
)

// headerHeight 是窗口顶部可以拖动的一行，与主窗口的标题栏同高。
const headerHeight = 52

// View 是设置窗口的全部内容。
func (c *Center) View() {
	c.window = ui.Current()
	c.draft.wait = c.window.After
	ui.OnCleanup(func() { c.window, c.draft.wait = nil, nil })
	// 打开设置后才有项目时直接接上。已经在设置某个项目时由用户决定要不要换。
	ui.Watch(func() string { now, _ := c.elsewhere(); return now.ID }, func(id, _ string) {
		if id != "" && c.editing.Peek().Project.ID == "" {
			c.follow()
		}
	})
	// 离开编辑状态的变化来自页面自身，在这里统一汇报。
	ui.Watch(func() bool { return c.draft.pendingEdits.Get() }, func(_, _ bool) { c.draft.report() })
	ui.Watch(c.unsaved, func(edited, _ bool) {
		if c.hooks.Edited != nil {
			c.hooks.Edited(edited)
		}
	})
	// 任务结束、填写改对后，留在草稿里的改动接着自动保存。
	ui.Watch(c.draft.canSave, func(ok, _ bool) {
		if ok {
			c.draft.autosave()
		}
	})
	// 录制快捷键时按键都交给录制框，Esc 只取消录制。
	unlessRecording := func(run func()) func() {
		return func() {
			if !recordingKey.Peek() {
				run()
			}
		}
	}
	// Esc 先退出搜索结果回到分类，再按一次才关窗。
	ui.Shortcut(0, ui.KeyEscape, unlessRecording(func() {
		if c.query.Peek() != "" {
			c.query.Set("")
			c.chosen.Set(0)
			return
		}
		c.requestClose()
	}))
	ui.Shortcut(ui.Cmd, ui.KeyF, unlessRecording(func() { c.search.Focus() }))
	// 不在输入框里时按 / 也能开始搜索；输入框里的 / 照常输入。
	ui.Shortcut(0, ui.KeySlash, unlessRecording(func() { c.search.Focus() }))
	ui.Shortcut(ui.Cmd, ui.KeyS, unlessRecording(c.draft.saveNow))
	size := c.window.Size()
	window := func() float32 { return size.Get().Width }
	narrow := func() bool { return window() <= 900 }
	ui.Row().Role(ui.RoleGroup).Label("Biny 设置").Style(body, st.Size(st.Fill), st.Background(kit.Bg)).Children(func() {
		c.nav(func() float32 { return navWidth(window()) })
		c.main = ui.Column().Role(ui.RoleMain)
		c.main.Style(kit.Grow, st.Height(st.Fill)).Children(func() {
			c.titlebar(narrow)
			c.otherProject(narrow)
			c.notice(narrow)
			// 换项目后页面从头建立，不把上一个项目的内容和操作带过来。
			ui.DynamicOn(func() [2]string { return [2]string{c.tab.Get(), c.editing.Get().Project.ID} }, func(at [2]string) { c.content(pageOf(at[0]), narrow) })
		})
	})
	c.toastView()
	c.questionView()
}

// Surface 是设置窗口的大小和其中内容区的位置，供窗口截图使用。没有打开时第三个值为 false。
func (c *Center) Surface() (window ui.Size, content ui.Rect, ok bool) {
	if c.window == nil {
		return ui.Size{}, ui.Rect{}, false
	}
	return c.window.Size().Peek(), c.main.Bounds(), true
}

// narrower 表示页面的内容区不宽于 limit，在页面里调用。
func (c *Center) narrower(limit float32) func() bool {
	size := ui.Current().Size()
	return func() bool {
		window := size.Get().Width
		return window-navWidth(window) <= limit
	}
}

func (c *Center) titlebar(narrow func() bool) {
	ui.Row().Style(
		st.Width(st.Fill), st.Height(headerHeight), st.NoShrink(true), st.Align(st.Center), st.Padding(0, 28), st.When(narrow, st.Padding(0, 24)),
		st.PaddingRight(func() float32 { return 28 + kit.WindowControls() }), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle),
	).Children(func() {
		current := func() page { return pageOf(c.tab.Get()) }
		c.title = ui.Row().Focusable().FocusRing(false).TabStop(false).Role(ui.RoleHeading).Label(func() string { return current().name() }).Style(kit.Grow, st.Align(st.Center), st.Gap(kit.Scaled(10)))
		c.title.Children(func() {
			kit.IconOf(func() string { return current().icon }, 20).Style(st.TextColor(kit.Secondary))
			ui.Text(func() string { return current().name() }).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(kit.SizeHeading), st.FontWeight(st.Semibold), st.LetterSpacing(-0.2), st.LineHeight(1.3)).AccessHidden(true)
		})
		// 标题能接收焦点，会接走鼠标按下；上面盖一层只负责拖动窗口的区域。
		ui.Box().DragWindow().AccessHidden(true).Style(st.Position(st.Absolute), st.Top(0), st.Bottom(0), st.Left(0), st.Right(0))
	})
}

// otherProject 在主窗口换了项目后说明这里仍在设置哪个项目。
func (c *Center) otherProject(narrow func() bool) {
	name := func() string { now, _ := c.elsewhere(); return now.Name }
	ui.Show(func() bool { _, ok := c.elsewhere(); return ok && c.editing.Get().Project.ID != "" }, func() {
		ui.Row().Role(ui.RoleStatus).Style(
			st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(12), st.Padding(8, 28), st.When(narrow, st.Padding(8, 24)), st.Background(kit.Raised), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle),
		).Children(func() {
			ui.Text(func() string {
				return "这里仍在设置「" + c.editing.Get().Project.Name + "」，主窗口已切换到「" + name() + "」。"
			}).Style(kit.Grow, kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Secondary))
			textButton("改为设置当前项目", c.switchProject)
		})
	})
}

func (c *Center) content(p page, narrow func() bool) {
	d := c.draft
	unavailable := func() bool { return p.needs(&c.hooks) && d.snapshot.Get() == nil }
	blocked := func() bool { return !p.early && unavailable() && (d.loading.Get() || d.loadError.Get() != "") }
	orphan := func() bool { _, ok := c.hooks.workspace(); return p.project && !ok }
	// 右侧多留出滚动条的位置。
	inset := st.Of(st.Padding(20, 38, 28, 28), st.When(narrow, st.Padding(20, 34, 28, 24)))
	shell := ui.Column
	if !p.wide {
		shell = func() ui.Element { return ui.ScrollView().TrackScroll(c.scroll) }
	}
	frame := shell().Style(inset, st.When(p.wide, st.PaddingBottom(0)))
	frame.Style(kit.Grow, st.Width(st.Fill)).Children(func() {
		ui.Show(blocked, func() { c.loadState() }, func() {
			ui.Show(orphan, c.openProject, func() {
				ui.Show(func() bool { return !p.early && unavailable() }, func() {}, func() {
					// 换页时内容淡入并上移几像素，看得出换了页又不拖慢操作。
					ui.Column().Style(st.Width(st.Fill), st.MaxWidth(960), st.AlignSelf(st.Center), st.Gap(kit.Scaled(24)), st.When(p.wide, st.Grow(1), st.Basis(0), st.MinHeight(0)),
						ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: pageEnter, Ease: easeOut}, Opacity: true, Pose: true}), st.Enter(st.Opacity(0), st.Y(5)),
					).Children(func() { p.view(c) })
				})
			})
		})
	})
}

// needs 表示页面要等快照到达。没有项目时只有屏幕采集历史有全局设置可读。
func (p page) needs(hooks *Hooks) bool {
	if p.tab == "Computer History" {
		return hooks.project() != ""
	}
	return p.snapshot && hooks.project() != ""
}

func (c *Center) loadState() {
	d := c.draft
	stateBox(func() {
		ui.Show(func() bool { return d.loadError.Get() != "" && !d.loading.Get() }, func() {
			ui.Column().Role(ui.RoleAlert).Style(st.Gap(8)).Children(func() {
				ui.Text("无法加载设置").Style(stateTitle)
				ui.Text(d.loadError.Get).Selectable().Style(st.TextColor(kit.Secondary), st.LineHeight(1.5))
			})
			button("重新加载", secondary, d.retry).Label("重新加载设置")
		}, func() {
			ui.Row().Role(ui.RoleStatus).Style(st.Align(st.Center), st.Gap(10), st.TextColor(kit.Secondary)).Children(func() {
				kit.Orb(kit.OrbConnecting, 18)
				kit.Shimmer(func() string { return "正在加载设置…" }, kit.Font(13), st.LineHeight(1.5))
			})
		})
	})
}

var stateTitle = st.Of(kit.Font(16), st.FontWeight(st.Medium))

// stateBox 是页面没有内容可显示时的说明。
func stateBox(content func()) {
	ui.Column().Style(st.Width(st.Fill), st.Align(st.Start), st.Justify(st.Center), st.Gap(14), st.MinHeight(180), st.Padding(20), st.Radius(12), st.Background(kit.Raised)).Children(content)
}

func (c *Center) openProject() {
	stateBox(func() {
		ui.Column().Style(st.Gap(8)).Children(func() {
			ui.Text("先打开一个项目").Style(stateTitle)
			ui.Text("此设置页需要关联本地项目文件夹。").Style(st.TextColor(kit.Secondary), st.LineHeight(1.5))
		})
		if c.hooks.OpenProject != nil {
			button("打开项目…", primary, c.hooks.OpenProject)
		}
	})
}

// unsavedNote 说明还没能保存的更改，没有时为空。设置随改随存，只有保存失败、任务运行中暂不能写入或填写有误时才需要说明。
func (c *Center) unsavedNote() (text string, failed bool) {
	d := c.draft
	switch {
	case d.state.Get() == recoveryRequired:
		return cmp.Or(d.saveError.Get(), str(d.saved("pendingRecovery"), "message"), "上次保存没有完成，需要先恢复设置。"), true
	case d.dirtyCount() == 0:
		return "", false
	case d.saveError.Get() != "":
		return d.saveError.Get(), true
	case d.isInvalid():
		return "「" + d.invalidPage() + "」里有填写需要修改，改好后会自动保存。", false
	case d.runtimeBlocked():
		return "任务运行中，共享设置暂不能写入。更改已保留，任务结束后自动保存。", false
	}
	return "", false
}

// notice 是内容区顶部的一行说明，可以重试或撤回没能保存的更改。
func (c *Center) notice(narrow func() bool) {
	d := c.draft
	text := func() string { text, _ := c.unsavedNote(); return text }
	failed := func() bool { _, failed := c.unsavedNote(); return failed }
	ui.Show(func() bool { return text() != "" }, func() {
		ui.Row().Role(ui.RoleAlert).Style(
			st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(10), st.Padding(8, 28), st.When(narrow, st.Padding(8, 24)), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle),
			st.Background(func() st.Color {
				if failed() {
					return kit.RedBg
				}
				return kit.AmberBg
			}),
			ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: steady, Ease: easeOut}, Opacity: true}), st.Enter(st.Opacity(0)),
		).Children(func() {
			kit.Icon("warning", 15).Style(st.NoShrink(true), st.TextColor(func() st.Color {
				if failed() {
					return kit.Red
				}
				return kit.Amber
			}))
			ui.Text(text).Selectable().Style(kit.Grow, kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Text))
			ui.Show(func() bool { return d.saveError.Get() != "" && d.state.Get() != recoveryRequired }, func() {
				textButton("重试", d.retrySave).Label("重试保存设置")
			})
			ui.Show(func() bool { return d.dirtyCount() > 0 && d.state.Get() != recoveryRequired }, func() {
				textButton("撤回更改", d.discard).Label("撤回没有保存的更改").Disabled(func() bool { return d.state.Get() == saving })
			})
		})
	})
}

// toast 是设置窗口顶部的一条提示。
type toast struct {
	text string
	warn bool
	seq  int
}

func (c *Center) toastView() {
	dismiss := func(seq int) {
		if c.toast.Peek().seq == seq {
			c.toast.Set(toast{seq: seq})
		}
	}
	ui.Watch(c.toast.Get, func(next, _ toast) {
		if next.text != "" {
			after(c.Client, 6*time.Second, func() { dismiss(next.seq) })
		}
	})
	ui.Show(func() bool { return c.toast.Get().text != "" }, func() {
		ui.Overlay(func() {
			ui.Row().Style(st.Position(st.Absolute), st.Top(14), st.Left(0), st.Right(0), st.Justify(st.Center)).PassThrough(true).Children(func() {
				ui.DynamicOn(c.toast.Get, func(next toast) {
					if next.text == "" {
						return
					}
					role := ui.RoleStatus
					if next.warn {
						role = ui.RoleAlert
					}
					ui.Row().Role(role).Label(next.text).Style(
						st.MaxWidth(420), st.Align(st.Center), st.Gap(8), st.Padding(8, 8, 8, 14), st.Radius(999), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), st.TextColor(kit.Text), kit.Font(12), st.FontWeight(st.Medium), st.LineHeight(1.45),
						st.Shadow(st.BoxShadow{Y: 1, Blur: 2, Color: kit.ShadowSoft}, st.BoxShadow{Y: 6, Blur: 16, Color: kit.ShadowSoft}),
						ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 240 * time.Millisecond, Ease: ui.EaseOut}, Opacity: true, Pose: true, ExitDuration: 180 * time.Millisecond}), st.Enter(st.Opacity(0), st.Y(-8)), st.Exit(st.Opacity(0), st.Y(-8)),
					).Children(func() {
						if next.warn {
							kit.Icon("warning", 16).Style(st.TextColor(kit.Amber))
						}
						kit.Ellipsis(next.text)
						kit.FilledIconButton("close", 20, 14, "关闭提示", func() { dismiss(next.seq) }).Style(st.TextColor(kit.Tertiary))
					})
				})
			})
		})
	})
}
