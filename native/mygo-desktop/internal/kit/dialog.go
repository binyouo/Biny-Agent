package kit

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var dialogPanel = st.Of(
	st.Background(Raised), st.Radius(16), st.TextColor(Text), st.MaxWidth(st.Percent(96)), st.MaxHeight(st.Percent(94)), st.Overflow(st.Clip),
	Modal,
	ui.Animate(&ui.Transition{Animation: ui.Animation{Spring: ui.SpringOptions{Duration: 340 * time.Millisecond, Bounce: 0.12}}, Opacity: true, Pose: true, ExitDuration: 125 * time.Millisecond}),
	st.Enter(st.Opacity(0), st.Y(10), st.Scale(0.95)), st.Exit(st.Opacity(0), st.Scale(0.98)),
)

// Dialog 是居中的模态窗口，背后内容变暗并模糊。Esc 和单击外部关闭，busy 为真时不关闭。
func Dialog(open *ui.Signal[bool], width float32, label string, busy func() bool, content func()) {
	ui.DialogBase(open, func(backdrop, panel ui.Element) {
		backdrop.Material(Frost{Blur: 3, Tint: DialogOverlay})
		panel.Label(label).Style(dialogPanel, st.Width(width))
		content()
	})
	if busy != nil {
		ui.Watch(open.Get, func(shown, before bool) {
			if !shown && before && busy() {
				open.Set(true)
			}
		})
	}
}

// DialogFor 在 item 有值时显示弹窗，关闭后清空。内容关闭期间保持最后一次的值，退场时不会闪空。
func DialogFor[T comparable](item *ui.Signal[T], width float32, label func(T) string, content func(value T, dismiss func())) {
	var zero T
	ui.DialogFor(item, func(value T, panel ui.Element) {
		panel.Label(label(value)).Style(dialogPanel, st.Width(width), st.Padding(0), st.Gap(0))
		content(value, func() { item.Set(zero) })
	})
}

// Header 是弹窗标题栏，右侧带关闭按钮。
func Header(title string, dismiss func()) {
	ui.Row().Style(st.Align(st.Center), st.Gap(12), st.Padding(12, 12, 12, 16), st.BorderWidth(0, 0, 1, 0), st.BorderColor(Border), st.NoShrink(true)).Children(func() {
		ui.Text(title).Role(ui.RoleHeading).Style(Grow, Font(SizeTitle), st.FontWeight(st.Semibold))
		FilledIconButton("close", 28, 16, "关闭", dismiss)
	})
}

// Actions 是弹窗底部的按钮行。
func Actions(content func()) ui.Element {
	return ui.Row().Style(st.Justify(st.End), st.Gap(8)).Children(content)
}

// Field 是弹窗里的单行输入框。
func Field(value *ui.Signal[string], label, placeholder string) *ui.TextInputElement {
	input := ui.TextInputBase(value)
	input.Label(label).Placeholder(placeholder).FocusRing(false).Style(FieldStyle)
	return input
}

// FieldRing 是输入框获得焦点时的强调色描边。内圈保证在会裁剪的容器里也完整可见。
var FieldRing = st.Focused(FieldGlow)

var FieldGlow = st.Shadow(st.BoxShadow{Spread: 1, Inset: true, Color: FieldFocusRing}, st.BoxShadow{Spread: 2.5, Color: Fade(Accent, 0.16)})

// FieldRingWithin 用于由外框描边、内含输入框的控件。
var FieldRingWithin = st.FocusWithin(FieldGlow)

var FieldStyle = st.Of(
	st.Width(st.Fill), st.MinHeight(32), st.Padding(6, 9), st.Radius(8), st.BorderWidth(1), st.BorderColor(Border), st.Background(Raised), st.TextColor(Text),
	st.PlaceholderColor(Tertiary), st.Hover(st.BorderColor(BorderStrong)), FieldRing, st.Disabled(st.Opacity(0.5)), Colors(Quick),
)
