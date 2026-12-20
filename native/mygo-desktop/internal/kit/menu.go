package kit

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Menu 是在窗口内绘制的菜单，外观对应 .biny-sidebar-menu。方向键、Home、End、Esc 和焦点归还由系统菜单行为提供。
type Menu struct {
	parts  *ui.MenuParts
	dense  bool
	Option MenuOption
}

// MenuOption 决定菜单宽度和样式变体。
type MenuOption struct {
	Label string
	Width float32
	// Session 是会话右键菜单的变体：内边距更小、行更高。
	Session bool
	Place   ui.Placement
}

var menuPanel = st.Of(
	st.Background(Raised), st.BorderWidth(1), st.BorderColor(Border), st.Radius(12), st.TextColor(Text), st.Overflow(st.Scroll), st.MaxWidth(st.Percent(98)),
	st.Shadow(st.BoxShadow{Y: 10, Blur: 28, Color: ShadowHeavy}),
	ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: Base, Ease: EaseEmphasized}, Opacity: true, Pose: true, ExitDuration: Quick, Flip: true}),
	st.Enter(st.Opacity(0), st.Y(4), st.Scale(0.98)), st.Exit(st.Opacity(0), st.Y(4), st.Scale(0.98)),
)

var menuItem = st.Of(
	st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Width(st.Fill), st.Radius(8), Font(13),
	st.Hover(st.Background(Hover)), st.Focused(st.Background(Hover)), st.Disabled(st.Opacity(0.45)), Colors(Quick),
)

// DropMenu 把菜单接到按钮上，单击按钮打开或关闭。
func DropMenu(anchor ui.Element, open *ui.Signal[bool], option MenuOption, build func(m *Menu)) {
	if option.Place == (ui.Placement{}) {
		option.Place = ui.Placement{Offset: 6, EdgeMargin: 8}
	}
	popup(anchor.MenuBase(open), option, build)
}

// ContextMenu 在右键单击处打开菜单。
func ContextMenu(target ui.Element, open *ui.Signal[bool], option MenuOption, build func(m *Menu)) {
	option.Place = ui.Placement{Offset: 6, EdgeMargin: 8}
	popup(ui.ContextMenuBase(target, open), option, build)
}

func popup(parts *ui.MenuParts, option MenuOption, build func(m *Menu)) {
	width := option.Width
	if width == 0 {
		width = 248
	}
	parts.Popup(func(panel ui.Element) {
		padding := float32(6)
		if option.Session {
			padding = 4
		}
		panel.Label(option.Label).Style(menuPanel, st.Width(Scaled(width)), st.Padding(padding))
		build(&Menu{parts: parts, Option: option})
	}, option.Place)
}

// Row 是一行菜单项，内容由调用方填写。
func (m *Menu) Row(run func()) ui.Element {
	item := m.parts.Item().FocusRing(false).Style(menuItem, st.Padding(6, 10), st.MinHeight(32)).OnClick(run)
	if m.Option.Session {
		item.Style(st.Padding(7, 10), st.MinHeight(Scaled(34)))
	}
	return item
}

// Item 是带图标的菜单项。
func (m *Menu) Item(icon, label string, run func()) ui.Element {
	return m.Row(run).Label(label).Children(func() {
		Icon(icon, 16)
		ui.Text(label).Style(st.MinWidth(0))
	})
}

// Danger 是删除、移除等不可恢复的动作。
func (m *Menu) Danger(icon, label string, run func()) ui.Element {
	return m.Item(icon, label, run).Style(st.TextColor(Red))
}

// Choice 是单选项，选中时前面有勾。
func (m *Menu) Choice(label string, checked bool, run func()) ui.Element {
	return m.Row(run).Label(label).Checked(checked).Children(func() {
		ui.Row().Style(st.Size(15), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center)).Children(func() {
			if checked {
				Icon("check", 14)
			}
		})
		ui.Text(label).Style(st.MinWidth(0))
	})
}

// Copy 复制文字后在原处显示结果，菜单保持打开。
func (m *Menu) Copy(label, value string) ui.Element {
	copied := ui.NewSignal(false)
	c := ui.Current()
	return m.Row(func() {
		c.WriteClipboard(value)
		copied.Set(true)
		c.After(1200e6, func() { copied.Set(false) })
	}).KeepOpen().Label(label).Children(func() {
		IconOf(func() string {
			if copied.Get() {
				return "check"
			}
			return "copy"
		}, 15)
		ui.Text(func() string {
			if copied.Get() {
				return "已复制"
			}
			return label
		})
	})
}

// Heading 是一组选项的标题。
func (m *Menu) Heading(text string) {
	ui.Text(text).Style(st.Padding(4, 8, 3, 8), st.TextColor(Secondary), Font(11))
}

// Separator 在两组菜单项之间画分隔线。
func (m *Menu) Separator() {
	m.parts.Separator().Style(st.Height(1), st.Margin(5, 4), st.Background(Border))
}

// Submenu 添加带侧向子面板的菜单项；悬停、点击或按右方向键展开，左方向键或 Esc 收起。
func (m *Menu) Submenu(label string, width float32, trigger func(item ui.Element), build func(panel ui.Element)) ui.Element {
	sub := m.parts.Submenu()
	sub.Trigger.FocusRing(false).Style(menuItem, st.Padding(6, 10), st.MinHeight(32))
	trigger(sub.Trigger)
	if width == 0 {
		width = 248
	}
	sub.Popup(func(panel ui.Element) {
		panel.Label(label).Style(menuPanel, st.Width(Scaled(width)), st.MaxHeight(480))
		build(panel)
	}, ui.Placement{Side: ui.SideRight, Offset: 6, EdgeMargin: 8})
	return sub.Trigger
}

// Close 立即关闭菜单。
func (m *Menu) Close() { m.parts.Close() }
