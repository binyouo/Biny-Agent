package panels

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const railHideDelay = 350 * time.Millisecond

// railState 决定自动隐藏的工具条何时露出：指针停留或键盘焦点在里面时。
type railState struct {
	autoHide, hover, focus *ui.Signal[bool]
	hiding                 func()
}

func newRailState() railState {
	return railState{autoHide: ui.NewSignal(false), hover: ui.NewSignal(false), focus: ui.NewSignal(false)}
}

func (r *railState) reset() {
	stop(&r.hiding)
	r.hover.Set(false)
	r.focus.Set(false)
}

func (r *railState) point(inside bool) {
	stop(&r.hiding)
	if inside {
		r.hover.Set(true)
		return
	}
	r.hiding = ui.Current().After(railHideDelay, func() { r.hiding = nil; r.hover.Set(false) })
}

// Rail 是浮在对话区右上方的工具条，放在对话区的层叠容器里。检查器展开后隐藏。
func (p *Panels) Rail() {
	ui.Show(func() bool { return p.project.Get().ID != "" }, p.railView)
}

func (p *Panels) railView() {
	r := &p.rail
	visible := func() bool { return !p.Open() }
	collapsed := func() bool { return visible() && r.autoHide.Get() && !r.hover.Get() && !r.focus.Get() }
	hidden := func() bool { return !visible() || collapsed() }
	ui.OnCleanup(func() { stop(&r.hiding) })
	focus := func(el ui.Element) ui.Element {
		return el.OnFocus(func(in bool) { r.focus.Set(in && el.FocusVisible()) })
	}
	ui.Show(func() bool { return visible() && r.autoHide.Get() }, func() {
		sensor := ui.ButtonBase().Label("显示工具栏").Expanded(func() bool { return !collapsed() }).FocusRing(false).OnHover(r.point).OnClick(func() { r.point(true) })
		focus(sensor).Style(st.Position(st.Absolute), st.Top(56), st.Right(0), st.Size(12, 48), st.Align(st.End), st.Justify(st.Center), st.TextColor(kit.Secondary), st.ZIndex(1)).Children(func() {
			ui.Box().Style(st.Size(3, 28), st.Radius(3, 0, 0, 3), st.Background(kit.Secondary), st.When(func() bool { return !collapsed() }, st.Opacity(0)), kit.Colors(200*time.Millisecond))
		})
	})
	rail := ui.Column().Role(ui.RoleToolbar).Label("工作区工具").Orientation(ui.Vertical).OnHover(r.point).IgnoreInput(hidden).AccessHidden(hidden)
	rail.Style(
		st.Position(st.Absolute), st.Top(56), st.Right(12), st.ZIndex(2), st.Width(38), st.MaxHeight(func() float32 { return max(120, ui.Current().Size().Get().Height-68) }), st.Overflow(st.Scroll),
		st.Align(st.Center), st.Gap(2), st.Padding(6, 4), st.Radius(13), st.BorderWidth(1), st.BorderColor(kit.Fade(kit.Border, 0.72)), st.Background(kit.Raised),
		st.Shadow(st.BoxShadow{Y: 4, Blur: 16, Color: kit.ShadowSoft}),
		st.When(hidden, st.Opacity(0), st.X(50)),
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 280 * time.Millisecond, Ease: kit.EaseEmphasized}, Pose: true, Opacity: true}), st.Enter(st.Opacity(0), st.X(88)),
	).Scrollbars(false).Children(func() {
		ui.For(p.views, func(info viewInfo) View { return info.id }, func(info viewInfo) {
			button := toolButton(info.icon, 28, 16, info.label, func() { p.Toggle(info.id) }).TooltipPlacement(ui.Placement{Side: ui.SideLeft, Offset: 8})
			focus(button)
			if info.id == Changes {
				count := p.changeCount
				button.Children(func() {
					ui.Show(func() bool { return count() > 0 }, func() {
						badge(count).Style(st.Position(st.Absolute), st.Top(-2), st.Right(-2))
					})
				})
			}
		})
		label := func() string {
			if r.autoHide.Get() {
				return "保持工具栏展开"
			}
			return "自动隐藏工具栏"
		}
		ui.Box().Style(st.Size(16, 1), st.NoShrink(true), st.Margin(1, 0, 2, 0), st.Background(kit.Border))
		pin := toolButton("pin", 28, 14, label, func() { r.autoHide.Set(!r.autoHide.Peek()) }).TooltipPlacement(ui.Placement{Side: ui.SideLeft, Offset: 8})
		pressed(focus(pin), r.autoHide.Get)
	})
}
