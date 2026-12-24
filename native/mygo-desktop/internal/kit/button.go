package kit

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 动效时长与 biny.css 的变量一致。
const (
	Quick = 140 * time.Millisecond
	Base  = 180 * time.Millisecond
)

var (
	EaseEmphasized = ui.CubicBezier(0.22, 1, 0.36, 1)
	EaseHover      = ui.CubicBezier(0.2, 0, 0, 1)
	EaseStandard   = ui.CubicBezier(0.4, 0, 0.2, 1)
	ease           = ui.CubicBezier(0.25, 0.1, 0.25, 1)
)

// Colors 是悬停、选中等状态变化时的颜色过渡。
func Colors(duration time.Duration) st.Attr {
	return ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: duration, Ease: ease}, Colors: true, Opacity: true})
}

// FocusRing 是键盘焦点的描边。
var FocusRing = st.FocusVisible(st.Shadow(st.BoxShadow{Spread: 2, Color: Fade(Accent, 0.62)}))

// IconButton 是只有图标的圆形按钮，悬停只提亮图标。名称同时是提示和无障碍名称。
func IconButton(name string, size, icon float32, label string, run func()) ui.Element {
	return IconButtonOf(func() string { return name }, size, icon, label, run)
}

// IconButtonOf 的图标随 name 变化，用于复制成功等短暂反馈。
func IconButtonOf(name func() string, size, icon float32, label string, run func()) ui.Element {
	return ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).OnClick(run).Style(
		st.Size(size), st.NoShrink(true), st.Radius(size/2), st.Align(st.Center), st.Justify(st.Center), st.TextColor(Secondary),
		st.Hover(st.TextColor(Text)), st.Pressed(st.Scale(0.88)), st.Disabled(st.Opacity(0.4)), FocusRing, Interactive(120*time.Millisecond),
	).Children(func() { IconOf(name, icon) })
}

// FilledIconButton 悬停时带底色，用于工具条和面板。
func FilledIconButton(name string, size, icon float32, label string, run func()) ui.Element {
	return IconButton(name, size, icon, label, run).Style(st.Hover(st.Background(Hover)))
}

var dialogButton = st.Of(
	st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.Padding(7, 11), st.Radius(8), st.BorderWidth(1), st.NoShrink(true),
	st.BorderColor(Border), st.Background(Raised), st.TextColor(Text), Lift, st.Hover(st.Background(Soft), st.BorderColor(BorderStrong)), st.Pressed(st.Scale(0.96)), st.Disabled(st.Opacity(0.5)), FocusRing, Interactive(Quick),
)

// Button 是弹窗和页面里的普通按钮。
func Button(label string, run func()) ui.Element {
	return ui.ButtonBase().Label(label).FocusRing(false).OnClick(run).Style(dialogButton).Children(func() { ui.Text(label).Style(st.NoWrap(true)) })
}

// PrimaryButton 是一组按钮里的主要动作。
func PrimaryButton(label string, run func()) ui.Element {
	return Button(label, run).Style(st.BorderWidth(0), st.Padding(8, 12), PrimaryFill, st.FontWeight(st.Medium), FocusRing)
}

// Grow 让元素占满剩余宽度并允许内容截断。
var Grow = st.Of(st.Grow(1), st.Basis(0), st.MinWidth(0))

// GrowDown 让元素占满剩余高度并允许内部滚动。
var GrowDown = st.Of(st.Grow(1), st.Basis(0), st.MinHeight(0))

// Ellipsis 是单行截断的文字，截断时悬停显示全文。
func Ellipsis[V ui.StringValue](text V) ui.Element {
	return ui.Text(text).Style(st.SingleLine(true), st.MinWidth(0)).TooltipTruncated()
}

// CheckBox 是 14px 的复选框。
func CheckBox[V ui.StringValue](checked func() bool, label V, toggle func()) ui.Element {
	return ui.ButtonBase().Role(ui.RoleCheckBox).Label(label).Checked(checked).FocusRing(false).OnClick(toggle).Style(
		st.Size(14), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(3), st.BorderWidth(1), st.BorderColor(BorderStrong), st.Background(Raised),
		st.When(checked, st.BorderColor(SwitchOn), st.Background(SwitchOn)), st.TextColor(OnBrand), st.Pressed(st.Scale(0.86)), FocusRing, Interactive(Quick),
	).Children(func() {
		ui.Show(checked, func() {
			Icon("check", 11).Style(ui.Animate(&ui.Transition{Animation: Lively, Opacity: true, Pose: true, ExitDuration: 80 * time.Millisecond}), st.Enter(st.Opacity(0), st.Scale(0.3)), st.Exit(st.Opacity(0), st.Scale(0.6)))
		})
	})
}
