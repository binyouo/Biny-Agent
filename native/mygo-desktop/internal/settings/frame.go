package settings

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	instant = 80 * time.Millisecond
	fast    = 150 * time.Millisecond
	steady  = 200 * time.Millisecond
)

var (
	easeOut      = ui.CubicBezier(0.16, 1, 0.3, 1)
	none         = st.RGBA(0, 0, 0, 0)
	focusOutline = st.FocusVisible(st.Shadow(st.BoxShadow{Spread: 1, Color: kit.Accent}))
	body         = st.Of(kit.Font(kit.SizeSettings), st.LineHeight(1.45), st.TextColor(kit.Text))
)

// View 绘制设置中心和它的弹窗，关闭时不占任何空间。
func (c *Center) View() {
	ui.Watch(func() string { return c.hooks.project() + "::" + read(c.hooks.SessionID) }, func(_, _ string) { c.enter() })
	// 离开编辑状态的变化来自页面自身，在这里统一汇报。
	ui.Watch(func() bool { return c.draft.pendingEdits.Get() }, func(_, _ bool) { c.draft.report() })
	ui.Show(c.open.Get, func() {
		c.modal(kit.Frost{Blur: 6, Tint: kit.Overlay}, c.requestClose, func() {
			size := ui.Current().Size()
			window := func() float32 { return size.Get().Width }
			c.panel = ui.Row().Role(ui.RoleDialog).Label("Biny 设置")
			c.panel.Style(body,
				st.Width(func() float32 { return dialogWidth(window()) }), st.Height(func() float32 { return min(740, size.Get().Height-48) }), st.Overflow(st.Clip),
				st.Radius(26), st.BorderWidth(1), st.BorderColor(kit.BorderStrong), st.Background(kit.Bg), st.Shadow(st.BoxShadow{Y: 12, Blur: 36, Color: kit.ShadowHeavy}),
				ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 220 * time.Millisecond, Ease: easeOut}, Opacity: true, Pose: true}),
				st.Enter(st.Opacity(0), st.Scale(0.97), st.Y(6)),
			).Children(func() {
				c.nav(func() float32 { return navWidth(window()) })
				ui.Column().Role(ui.RoleMain).Style(kit.Grow, st.Height(st.Fill)).Children(func() {
					narrow := func() bool { return window() <= 900 }
					c.titlebar(narrow)
					ui.DynamicOn(c.tab.Get, func(tab string) { c.content(pageOf(tab), narrow) })
					c.footer(narrow)
				})
			})
		})
		c.toastView()
	})
	c.questionView()
}

// PanelBounds 是设置窗口在主窗口里的位置，没有打开时第二个值为 false。
func (c *Center) PanelBounds() (ui.Rect, bool) {
	if !ui.Untrack(c.open.Get) {
		return ui.Rect{}, false
	}
	b := c.panel.Bounds()
	return b, b.W > 0 && b.H > 0
}

func dialogWidth(window float32) float32 {
	if window <= 720 {
		return min(980, window-32)
	}
	return min(980, window-48)
}

// narrower 表示页面的内容区不宽于 limit，在页面里调用。
func (c *Center) narrower(limit float32) func() bool {
	size := ui.Current().Size()
	return func() bool {
		window := size.Get().Width
		return dialogWidth(window)-navWidth(window) <= limit
	}
}

// modal 在整个窗口上方显示居中的内容，按 Esc 或点击外部时调用 dismiss。
func (c *Center) modal(backdrop ui.Material, dismiss func(), content func()) {
	ui.Overlay(func() {
		layer := ui.Column().Modal().Style(st.Position(st.Absolute), st.Insets(0), st.Align(st.Center), st.Justify(st.Center)).OverlayShortcut(0, ui.KeyEscape, dismiss)
		layer.Children(func() {
			ui.Box().Style(st.Position(st.Absolute), st.Insets(0)).Material(backdrop).OnPressInside(dismiss)
			content()
		})
	})
}

func (c *Center) titlebar(narrow func() bool) {
	ui.Row().Style(
		st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(7), st.Padding(16, 28, 14, 28), st.When(narrow, st.Padding(24, 24, 20, 24)),
		st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle),
	).Children(func() {
		current := func() page { return pageOf(c.tab.Get()) }
		c.title = ui.Row().Focusable().FocusRing(false).TabStop(false).Role(ui.RoleHeading).Label(func() string { return current().name() }).Style(kit.Grow, st.Align(st.Center), st.Gap(kit.Scaled(10)))
		c.title.Children(func() {
			kit.IconOf(func() string { return current().icon }, 20).Style(st.TextColor(kit.Secondary))
			ui.Text(func() string { return current().name() }).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(kit.SizeHeading), st.FontWeight(st.Semibold), st.LetterSpacing(-0.2), st.LineHeight(1.3)).AccessHidden(true)
		})
		kit.FilledIconButton("close", 28, 16, "关闭设置 · Esc", c.requestClose).Label("关闭设置").Style(st.Size(kit.Scaled(28)), st.MarginRight(-4), st.Radius(999))
	})
}

func (c *Center) content(p page, narrow func() bool) {
	d := c.draft
	unavailable := func() bool { return p.needs(&c.hooks) && d.snapshot.Get() == nil }
	blocked := func() bool { return p.tab != "通用" && unavailable() && (d.loading.Get() || d.loadError.Get() != "") }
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
				ui.Show(func() bool { return p.tab != "通用" && unavailable() }, func() {}, func() {
					ui.Column().Style(st.Width(st.Fill), st.MaxWidth(960), st.AlignSelf(st.Center), st.Gap(kit.Scaled(24)), st.When(p.wide, st.Grow(1), st.Basis(0), st.MinHeight(0)),
						ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: kit.Quick, Ease: easeOut}, Opacity: true}), st.Enter(st.Opacity(0.65)),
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
			button("打开项目…", primary, func() { c.closeThen(c.hooks.OpenProject) })
		}
	})
}

// status 是页脚左侧的保存状态。
func (c *Center) status() string {
	d := c.draft
	p := pageOf(c.tab.Get())
	unavailable := p.needs(&c.hooks) && d.snapshot.Get() == nil
	switch {
	case unavailable && p.tab != "通用" && d.loading.Get():
		return "正在加载设置…"
	case unavailable && p.tab != "通用" && d.loadError.Get() != "":
		return "设置尚未加载"
	case unavailable && d.loadError.Get() != "":
		return "部分设置读取失败"
	case p.instant && d.dirtyCount() == 0 && !d.isInvalid() && d.state.Get() != recoveryRequired:
		return "此页更改立即生效"
	case d.edits.Get() == nil && d.early.Get() == nil:
		return ""
	}
	switch {
	case d.state.Get() == recoveryRequired:
		return "需要恢复设置后才能继续"
	case d.manual.Get():
		return "保存中…"
	case d.isInvalid():
		if where := d.invalidPage(); where != "" {
			return "请检查填写的数值范围（" + where + "）"
		}
		return "请检查填写的数值范围"
	case d.dirtyCount() > 0:
		return "有未保存更改"
	case p.instant:
		return "此页更改立即生效"
	}
	return "无待保存更改"
}

func (c *Center) footer(narrow func() bool) {
	d := c.draft
	note := st.Of(kit.Font(12), st.LineHeight(1.5))
	failure := func() string {
		if message := d.saveError.Get(); message != "" {
			return message
		}
		return str(d.saved("pendingRecovery"), "message")
	}
	ui.Row().Role(ui.RoleGroup).Style(
		st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(14), st.Padding(10, 28), st.When(narrow, st.Padding(10, 24)), st.Background(kit.Raised),
		st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle), st.Shadow(st.BoxShadow{Y: -12, Blur: 24, Spread: -20, Color: kit.ShadowHeavy}),
	).Children(func() {
		ui.Column().Style(kit.Grow).Children(func() {
			ui.Show(func() bool { return failure() != "" }, func() {
				ui.Text(failure).Role(ui.RoleAlert).Selectable().Style(note, st.TextColor(kit.Red), st.MarginBottom(6))
			})
			ui.Text(c.status).Role(ui.RoleStatus).Style(note, st.TextColor(kit.Secondary))
			ui.Show(func() bool { return d.dirtyCount() > 0 && d.runtimeBlocked() }, func() {
				ui.Text("任务运行中，共享设置暂不能保存。更改已保留。").Style(note, st.TextColor(kit.Secondary), st.MarginTop(2))
			})
		})
		ui.Row().Style(st.NoShrink(true), st.Gap(7)).Children(func() {
			button("关闭", secondary, c.requestClose).Disabled(d.manual.Get).Style(st.MinWidth(76))
			showSave := func() bool {
				p := pageOf(c.tab.Get())
				return !p.instant || d.dirtyCount() > 0 || d.isInvalid() || d.state.Get() == recoveryRequired
			}
			ui.Show(showSave, func() {
				button("保存", primary, d.saveAll).Disabled(func() bool { return !d.canSave() || d.manual.Get() }).Busy(d.manual.Get).Style(
					st.MinWidth(76), st.Disabled(st.Opacity(1), st.TextColor(kit.Tertiary), st.Background(kit.Soft)))
			})
		})
	})
}

// toast 是设置中心顶部的一条提示。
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
