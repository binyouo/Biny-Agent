package kit

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// GhostButton 平时没有边框和底色，用于弹窗里的取消等次要动作。
func GhostButton(label string, run func()) ui.Element {
	none := st.RGBA(0, 0, 0, 0)
	return Button(label, run).Style(st.BorderColor(none), st.Background(none), st.Hover(st.Background(Hover)))
}

// ErrorText 在有内容时显示一条错误。
func ErrorText(message ui.Reader[string]) {
	ui.Show(func() bool { return message.Get() != "" }, func() {
		ui.Text(message.Get).Role(ui.RoleAlert).Selectable().Style(Font(12), st.TextColor(Red))
	})
}

// KeyCap 是按键说明里的一个键。
func KeyCap(name string) ui.Element {
	return ui.Text(name).Style(st.MinWidth(20), st.Height(20), st.Padding(0, 5), st.Radius(5), st.TextAlign(st.Center), st.LineHeight(2), st.Background(Soft), st.BorderWidth(0, 0, 1, 0), st.BorderColor(BorderStrong), st.NoShrink(true), Font(SizeMicro))
}

// Disclosure 是展开内容前的三角箭头。
func Disclosure(open ui.Reader[bool]) ui.Element {
	return ui.Box().Style(st.Size(12), st.NoShrink(true), st.Rotate(-90), st.When(open.Get, st.Rotate(0))).Children(func() { Icon("chevron", 12) })
}

// SelectOption 是下拉框里的一项。
type SelectOption struct{ Value, Label string }

// Select 是外观与输入框一致的下拉框。
func Select(label string, options func() []SelectOption, value func() string, choose func(string)) ui.Element {
	open := ui.NewSignal(false)
	current := func() string {
		for _, option := range options() {
			if option.Value == value() {
				return option.Label
			}
		}
		return ""
	}
	button := ui.ButtonBase().Label(func() string { return label + "：" + current() }).FocusRing(false).Style(FieldStyle, st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(8), FocusRing).Children(func() {
		ui.Text(current).Style(st.SingleLine(true), Grow)
		Icon("chevron", 14).Style(st.TextColor(Secondary))
	})
	DropMenu(button, open, MenuOption{Label: label, Place: ui.Placement{Offset: 4, EdgeMargin: 8, MatchWidth: true}}, func(m *Menu) {
		for _, option := range ui.Untrack(options) {
			m.Choice(option.Label, option.Value == ui.Untrack(value), func() { choose(option.Value) })
		}
	})
	return button
}
