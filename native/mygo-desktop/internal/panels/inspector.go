package panels

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	defaultWidth   = 460
	minWidth       = 300
	maxStoredWidth = 4096
	// minChatWidth 是对话区的最小宽度，collapsedReserve 是侧栏收起后左上角按钮仍占用的宽度。
	minChatWidth     = 360
	collapsedReserve = 190

	renderDefaultWidth = 420
	renderMinWidth     = 300

	headerHeight = 40
)

func (p *Panels) sidebar() float32 {
	if p.SidebarWidth == nil {
		return 0
	}
	return p.SidebarWidth()
}

// available 是侧栏以外的全部宽度。
func (p *Panels) available() float32 { return max(0, p.window.Get()-p.sidebar()) }

func (p *Panels) maxWidth() float32 {
	if p.view.Get() == Rendering {
		return p.available()
	}
	return filePanelMaxWidth(p.window.Get(), p.sidebar())
}

// lowestWidth 在 Windows 上多留出窗口按钮的位置，标题行才放得下全部工具图标。
func lowestWidth() float32 { return minWidth + kit.WindowControls() }

func filePanelWidth(width, window, sidebar float32) float32 {
	return min(filePanelMaxWidth(window, sidebar), max(lowestWidth(), round(width)))
}

func filePanelMaxWidth(window, reserve float32) float32 {
	if reserve <= 0 {
		reserve = collapsedReserve
	}
	return max(min(lowestWidth(), window), float32(int(window-reserve-minChatWidth)))
}

// Width 是检查器展开后的宽度。
func (p *Panels) Width() float32 {
	switch {
	case p.Focused():
		return p.available()
	case p.view.Get() == Rendering:
		return min(p.renderWidth.Get(), p.available())
	}
	return filePanelWidth(p.width.Get(), p.window.Get(), p.sidebar())
}

func round(v float32) float32 { return float32(int(v + 0.5)) }

// View 是检查器列，收起时宽度为零。
func (p *Panels) View() {
	p.mount()
	shown := func() bool {
		if p.project.Get().ID == "" {
			return false
		}
		for _, visited := range p.visited {
			if visited.Get() {
				return true
			}
		}
		return false
	}
	ui.Show(shown, p.column)
}

// Resizing 表示正在拖动检查器宽度。
func (p *Panels) Resizing() bool {
	if p.view.Get() == Rendering {
		return p.renderResizing.Get()
	}
	return p.resizing.Get()
}

func (p *Panels) column() {
	type flow struct {
		width   float32
		instant bool
		snap    bool
	}
	target := func() flow {
		width := float32(0)
		if p.Open() {
			width = p.Width()
		}
		snap := p.snapping.Get()
		instant := p.Focused() || p.Resizing() && !snap || p.SidebarResizing != nil && p.SidebarResizing()
		return flow{width, instant, snap}
	}
	start := ui.Untrack(target)
	if !ui.Current().Instant() && start.width > 0 && !p.ready.Peek() {
		start.width = 0
	}
	ease := ui.Animation{Duration: 300 * time.Millisecond, Ease: ui.CubicBezier(0, 0, 0.58, 1)}
	width := ui.NewAnimated(start.width, ease)
	focused := false
	apply := func(now flow) {
		switch {
		case now.instant || focused:
			width.Jump(now.width)
		case now.snap:
			width.Animate(now.width, ui.Animation{Duration: 200 * time.Millisecond, Ease: ease.Ease})
		default:
			width.Set(now.width)
		}
		focused = ui.Untrack(p.Focused)
	}
	ui.Watch(target, func(now, _ flow) { apply(now) })
	ui.Current().After(0, func() { apply(ui.Untrack(target)) })

	closed := func() bool { return !p.Open() }
	ui.Box().Style(
		st.Width(width.Get), st.Height(st.Fill), st.NoShrink(true), st.MinWidth(0), st.Overflow(st.Clip), st.Background(kit.Surface), st.When(closed, st.Opacity(0)),
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 300 * time.Millisecond, Ease: ease.Ease}, Opacity: true}),
	).IgnoreInput(closed).AccessHidden(closed).Children(func() {
		ui.Column().Role(ui.RoleComplementary).Label("工作区工具").Style(
			st.Width(p.Width), st.Height(st.Fill), st.NoShrink(true), st.BorderWidth(0, 0, 0, 1), st.BorderColor(kit.Border), text13, st.LineHeight(1.5), st.TextColor(kit.Text),
		).Children(func() {
			ui.Show(func() bool { return p.view.Get() != Rendering }, p.header)
			ui.Box().Style(rest, st.Overflow(st.Clip)).Children(func() {
				for _, info := range viewInfos {
					ui.Show(p.visited[info.id], func() { p.page(info) })
				}
			})
		})
		ui.Show(func() bool { return !p.Focused() }, p.resizer)
	})
}

// page 是一个打开过的面板，切走后保留内容和滚动位置，只是不再显示。
func (p *Panels) page(info viewInfo) {
	hidden := func() bool { return p.view.Get() != info.id }
	area := ui.Column().Role(ui.RoleTabPanel).Label(info.label).IgnoreInput(hidden).AccessHidden(hidden).Style(
		st.Position(st.Absolute), st.Insets(0), st.Overflow(st.Clip), st.When(hidden, st.Opacity(0), st.X(8)), st.Enter(st.Opacity(0), st.X(8)),
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: kit.Base, Ease: kit.EaseEmphasized}, Opacity: true, Pose: true}),
	).Children(func() {
		switch info.id {
		case Terminal:
			ui.DynamicOn(func() checkout { return p.scope.Get().checkout }, p.terminalView)
		case Browser:
			ui.DynamicOn(func() string { return p.project.Get().ID }, p.browserView)
		default:
			ui.DynamicOn(p.scope.Get, func(s *scope) {
				if s.project == "" {
					return
				}
				switch info.id {
				case Files:
					s.files.view()
				case Changes:
					if p.ChangesView != nil {
						p.ChangesView()
					}
				case Commit:
					s.commit.view()
				case Tools:
					if p.ToolsView != nil {
						p.ToolsView()
					}
				case References:
					s.references.view()
				case Rendering:
					p.renderingView(s)
				}
			})
		}
	})
	if info.id == Browser {
		p.browser.area = area
	}
}

var tabLabel = st.Of(text12, st.FontWeight(st.Medium))

// compactTabs 在放不下全部文字时只留图标。展开时多留 24px，避免在临界宽度来回切换。
func (p *Panels) compactTabs() *ui.Signal[bool] {
	c := ui.Current()
	measure := func() float32 {
		total := float32(-2)
		for _, info := range p.views() {
			label := info.label
			if info.id == Changes && p.changeCount() > 0 {
				label += "99+"
			}
			total += 2 + 8 + 14 + 6 + c.ShapeText(label, tabLabel, 0).Width + 8
		}
		return total
	}
	compact := ui.NewSignal(ui.Untrack(func() bool { return p.Width()-80-kit.WindowControls() < measure() }))
	ui.Watch(func() bool {
		need := measure()
		if compact.Get() {
			need += 24
		}
		return p.Width()-80-kit.WindowControls() < need
	}, func(small, _ bool) { compact.Set(small) })
	return compact
}

func (p *Panels) header() {
	compact := p.compactTabs()
	tabs := map[View]ui.Element{}
	ui.Row().DragWindow().Style(st.Width(st.Fill), st.NoShrink(true), st.Height(headerHeight), st.Align(st.Center), st.Gap(4), st.Padding(0, 8), st.PaddingRight(func() float32 { return 8 + kit.WindowControls() }), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Fade(kit.Border, 0.55)), st.Background(kit.Surface)).Children(func() {
		move := func(e ui.KeyEvent) bool {
			views := ui.Untrack(p.views)
			at := 0
			for i, info := range views {
				if info.id == p.view.Peek() {
					at = i
				}
			}
			switch e.Key {
			case ui.KeyHome:
				at = 0
			case ui.KeyEnd:
				at = len(views) - 1
			case ui.KeyRight:
				at = (at + 1) % len(views)
			case ui.KeyLeft:
				at = (at + len(views) - 1) % len(views)
			default:
				return false
			}
			p.Show(views[at].id)
			if tab := tabs[views[at].id]; tab.Valid() {
				tab.Focus()
			}
			return true
		}
		thumb := new(int)
		ui.Row().Role(ui.RoleTabList).Label("工具切换").OnKey(move).Style(kit.Grow, st.Align(st.Center), st.Gap(2), st.Overflow(st.Clip), st.Height(28)).Children(func() {
			ui.For(p.views, func(info viewInfo) View { return info.id }, func(info viewInfo) {
				tabs[info.id] = p.tab(info, compact, thumb)
			})
		})
		pin := toolButton("pin", 28, 14, "切换会话时保持工具栏展开", func() { p.pinned.Set(!p.pinned.Peek()) }).Tooltip("切换会话时保持展开")
		pressed(pin, p.pinned.Get)
		toolButton("close", 28, 16, "收起工作区工具", p.Close)
	})
}

func (p *Panels) tab(info viewInfo, compact *ui.Signal[bool], thumb any) ui.Element {
	active := func() bool { return p.view.Get() == info.id }
	count := func() int {
		switch info.id {
		case Changes:
			return p.changeCount()
		case Commit:
			return p.gitCount.Get()
		}
		return 0
	}
	label := func() string {
		if count() > 0 {
			return info.label + "，" + itoa(count()) + " 个文件"
		}
		return info.label
	}
	return ui.ButtonBase().Role(ui.RoleTab).Label(label).Tooltip(label).AccessSelected(active).FocusRing(false).OnClick(func() { p.Show(info.id) }).Style(
		st.Direction(st.Horizontal), st.NoShrink(true), st.Height(28), st.Padding(4, 8), st.Radius(8), st.Gap(6), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Secondary),
		st.When(compact, st.Width(28), st.Padding(0), st.Radius(14)), st.Hover(st.Background(kit.Fade(kit.Hover, 0.7)), st.TextColor(kit.Text)), st.Pressed(st.Scale(0.96)), st.When(active, st.TextColor(kit.Accent)),
		kit.FocusRing, kit.Interactive(kit.Quick),
	).Children(func() {
		ui.Show(active, func() {
			ui.Box().IgnoreInput(true).Style(
				st.Position(st.Absolute), st.Insets(0), st.ZIndex(-1), st.Radius(8), st.When(compact, st.Radius(14)),
				st.Background(kit.Selected),
				ui.Animate(&ui.Transition{Animation: kit.SpringModerate, Match: thumb}),
			)
		})
		ui.Show(compact, func() {
			kit.Icon(info.icon, 16)
			ui.Show(func() bool { return count() > 0 }, func() {
				ui.Box().Style(st.Position(st.Absolute), st.Top(3), st.Right(3), st.Size(6), st.Radius(3), st.Background(kit.Accent))
			})
		}, func() {
			kit.Icon(info.icon, 14)
			ui.Text(info.label).Style(tabLabel, st.FixedLineHeight(18), st.NoWrap(true))
			ui.Show(func() bool { return count() > 0 }, func() { badge(count) })
		})
	})
}

func (p *Panels) resizer() {
	dragging := ui.NewSignal(false)
	rendering := func() bool { return p.view.Peek() == Rendering }
	bounds := func() (lo, hi float32) {
		lo, hi = ui.Untrack(lowestWidth), ui.Untrack(p.maxWidth)
		return min(lo, hi), hi
	}
	clamp := func(width float32) float32 {
		lo, hi := bounds()
		return round(min(hi, max(lo, width)))
	}
	set := func(width float32) {
		if rendering() {
			p.renderWidth.Set(width)
		} else {
			p.width.Set(width)
		}
	}
	save := func(width float32) {
		set(width)
		// 预览宽度只在本次使用中有效。
		if !rendering() {
			p.shell.Client.Run(p.shell.Fail, "setFilePanelWidth", width)
		}
	}
	finish := func() {
		if !dragging.Peek() {
			return
		}
		dragging.Set(false)
		p.snapping.Set(false)
		p.resizing.Set(false)
		p.renderResizing.Set(false)
	}
	ui.OnCleanup(finish)
	var from, startWidth float32
	current := func() float32 { return ui.Untrack(p.Width) }
	bar := ui.Box().Role(ui.RoleSplitter).Label("调整检查器宽度").Orientation(ui.Vertical).Focusable().FocusRing(false).Range(minWidth, maxStoredWidth, func() float64 { return float64(p.Width()) })
	bar.Style(st.Position(st.Absolute), st.Top(0), st.Bottom(0), st.Left(0), st.Width(6), st.ZIndex(3), st.Cursor(st.CursorResizeColumn), st.Justify(st.Center)).Group().OnPointer(func(e ui.PointerEvent) {
		switch e.Kind {
		case ui.PointerPress:
			if e.Button != 0 {
				return
			}
			if e.Clicks == 2 {
				width := float32(defaultWidth)
				if rendering() {
					width = renderDefaultWidth
				}
				save(clamp(width))
				return
			}
			from, startWidth = e.Window.X, current()
			dragging.Set(true)
			if rendering() {
				p.renderResizing.Set(true)
			} else {
				p.resizing.Set(true)
			}
		case ui.PointerMove:
			if !dragging.Peek() {
				return
			}
			_, hi := bounds()
			next := clamp(startWidth + from - e.Window.X)
			// 接近最大宽度 24px 内吸附到最大；从最大宽度往回拖时不吸附，否则离不开最大值。
			snap := startWidth < hi-10 && next >= hi-24
			if snap {
				next = hi
			}
			p.snapping.Set(snap)
			set(next)
		case ui.PointerRelease, ui.PointerCancel:
			if dragging.Peek() {
				finish()
				save(current())
			}
		}
	}).OnKey(func(e ui.KeyEvent) bool {
		switch e.Key {
		case ui.KeyLeft:
			save(clamp(current() + 16))
		case ui.KeyRight:
			save(clamp(current() - 16))
		default:
			return false
		}
		return true
	}).Children(func() {
		shown := st.When(func() bool { return dragging.Get() }, st.Opacity(1))
		ui.Box().Style(st.Position(st.Absolute), st.Top(0), st.Bottom(0), st.Left(0), st.Width(1), st.Background(kit.Accent), st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), shown, kit.Colors(kit.Quick))
		ui.Box().Style(st.Size(6, 24), st.Radius(4), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), shown, kit.Colors(kit.Quick)).Draw(func(pt *ui.Painter, r ui.Rect) {
			for y := r.Y + 3; y < r.Y+r.H-2; y += 6 {
				pt.Fill(ui.Rect{X: r.X + r.W/2 - 1, Y: y, W: 2, H: 2}, kit.Tertiary, 1)
			}
		})
	})
}
