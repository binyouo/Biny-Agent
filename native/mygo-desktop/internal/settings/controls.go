package settings

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

var (
	actionBg     = kit.Fade(kit.Text, 0.07)
	actionHover  = kit.Fade(kit.Text, 0.12)
	actionActive = kit.Fade(kit.Text, 0.16)

	caption = st.Of(kit.Font(kit.SizeLabel), st.LineHeight(1.48), st.TextColor(kit.Tertiary))
	heading = st.Of(kit.Font(kit.SizeSettings), st.LineHeight(1.45), st.FontWeight(st.Semibold), st.TextColor(kit.Text))
	faint   = st.Of(kit.Font(kit.SizeLabel), st.TextColor(kit.Tertiary))
)

func px(size float32) func() float32 { return kit.Scaled(size) }

// atLeast 随字号放大，调小字号时不小于默认尺寸，控件始终容易点中。
func atLeast(size float32) func() float32 {
	return func() float32 { return size * max(1, kit.Scale()) }
}

// pad 是随字号缩放的内边距。
func pad(vertical, horizontal float32) st.Attr {
	return st.Padding(func() st.Edges { return st.Pad(vertical*kit.Scale(), horizontal*kit.Scale()) })
}

// section 是一组设置，标题在卡片外面。
func section(title string, content func()) ui.Element {
	return spot(title, ui.Column()).Role(ui.RoleGroup).Label(title).Style(st.Width(st.Fill), st.Gap(px(8))).Children(func() {
		ui.Text(title).Role(ui.RoleHeading).Style(heading, st.Padding(0, 2))
		content()
	})
}

// sectionAbout 的标题下方带一行说明。
func sectionAbout(title, about string, content func()) ui.Element {
	return spot(title, ui.Column()).Role(ui.RoleGroup).Label(title).Style(st.Width(st.Fill), st.Gap(px(8))).Children(func() {
		ui.Column().Style(st.Width(st.Fill), st.Gap(4), st.Padding(0, 2)).Children(func() {
			ui.Text(title).Role(ui.RoleHeading).Style(heading)
			ui.Text(about).Style(caption)
		})
		content()
	})
}

// sectionWith 的标题右侧带控件。
func sectionWith(title string, control, content func()) ui.Element {
	return spot(title, ui.Column()).Role(ui.RoleGroup).Label(title).Style(st.Width(st.Fill), st.Gap(px(8))).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(px(8)), st.MinHeight(px(28)), st.Padding(0, 12, 0, 2)).Children(func() {
			ui.Text(title).Role(ui.RoleHeading).Style(heading)
			control()
		})
		content()
	})
}

func formatBytes(size int64) string {
	switch {
	case size < 1024:
		return fmt.Sprintf("%d B", size)
	case size < 1024*1024:
		return fmt.Sprintf("%.1f KB", float64(size)/1024)
	case size < 1024*1024*1024:
		return fmt.Sprintf("%.1f MB", float64(size)/(1024*1024))
	default:
		return fmt.Sprintf("%.1f GB", float64(size)/(1024*1024*1024))
	}
}

var desktopHeading = st.Of(kit.Font(12), st.LineHeight(1.5), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))

func desktopSection(icon, title string, action, body func()) {
	spot(title, ui.Column()).Role(ui.RoleGroup).Label(title).Style(st.Width(st.Fill), st.Gap(px(8))).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Padding(0, 2), st.Gap(8), desktopHeading, st.When(icon == "trash", st.TextColor(kit.Red))).Children(func() {
			kit.Icon(icon, 16)
			ui.Text(title).Role(ui.RoleHeading).Style(kit.Grow)
			if action != nil {
				action()
			}
		})
		body()
	})
}

func refreshButton(label string, run func(), busy func() bool) {
	squareButton("refresh", label, quiet, run).Disabled(busy)
}

var card = st.Of(st.Width(st.Fill), st.Radius(12), st.Background(kit.Raised), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle))

// rows 是用细线分隔的一组设置行。
func rows(content func()) ui.Element {
	return ui.Column().Style(card, st.Overflow(st.Clip)).Children(content)
}

// form 是带内边距的一组控件。
func form(content func()) ui.Element {
	return ui.Column().Style(card, pad(12, 20), st.Gap(px(12))).Children(content)
}

// rule 是行与行之间的细线。第一行的细线在卡片外面，会被裁掉。
func rule() {
	ui.Box().Style(st.Position(st.Absolute), st.Top(-1), st.Left(20), st.Right(0), st.Height(1), st.Background(kit.BorderSubtle)).IgnoreInput(true)
}

// line 是设置行的外框，内容由调用方填写。
func line(content func()) ui.Element {
	return ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(px(20)),
		st.Padding(func() st.Edges { return st.Pad(kit.Dense(12)*kit.Scale(), 20*kit.Scale()) }), st.MinHeight(func() float32 { return kit.Dense(48) * kit.Scale() })).Children(func() {
		rule()
		content()
	})
}

// labels 是设置行左侧的名称和说明，说明为空时不占位置。
func labels[L, D ui.StringValue](label L, detail D) {
	ui.Column().Style(kit.Grow, st.Gap(3)).Children(func() {
		ui.Text(label).Style(kit.Font(kit.SizeSettings), st.FontWeight(st.Medium), st.TextColor(kit.Text))
		note(detail)
	})
}

// note 是次要说明，为空时不占位置。
func note[D ui.StringValue](detail D) {
	switch detail := any(detail).(type) {
	case string:
		if detail != "" {
			ui.Text(detail).Style(caption, st.LineHeight(1.4))
		}
	case func() string:
		ui.Show(func() bool { return detail() != "" }, func() { ui.Text(detail).Style(caption, st.LineHeight(1.4)) })
	}
}

func row[L, D ui.StringValue](label L, detail D, control func()) ui.Element {
	return spot(label, line(func() {
		labels(label, detail)
		control()
	}))
}

// switchRow 是带开关的设置行。disabled 可以为空。
func switchRow[L, D ui.StringValue](label L, detail D, on func() bool, set func(bool), disabled func() bool) ui.Element {
	return spot(label, line(func() {
		labels(label, detail)
		toggle(label, on, set, disabled)
	})).Style(st.Gap(px(16)))
}

// chosenLook 是 Selected 为真时的外观，代替系统默认的强调色底。
func chosenLook(background, text st.Color) st.Attr {
	return st.Checked(st.Background(background), st.TextColor(text))
}

func never() bool { return false }

func toggle[L ui.StringValue](label L, on func() bool, set func(bool), disabled func() bool) ui.Element {
	if disabled == nil {
		disabled = never
	}
	return ui.ButtonBase().Role(ui.RoleSwitch).Label(label).Checked(on).Disabled(disabled).FocusRing(false).OnClick(func() { set(!ui.Untrack(on)) }).Style(
		st.Width(atLeast(32)), st.Height(atLeast(19)), st.NoShrink(true), st.Radius(999), st.Background(kit.SwitchOff), st.Hover(st.Background(kit.SwitchOffHover)),
		st.When(on, st.Background(kit.SwitchOn), st.Hover(st.Background(kit.SwitchOnHover))), st.Disabled(st.Opacity(0.5)), focusOutline, colors(fast),
	).Children(func() {
		// 按下状态里的尺寸只能是常量，字号变化时整块重建。打开后轨道是正文色，深色下滑块换成底色才看得清。
		ui.DynamicOn(func() float32 { return max(1, kit.Scale()) }, func(scale float32) {
			ui.Box().Style(
				st.Position(st.Absolute), st.Top(2*scale), st.Left(2*scale), st.Width(15*scale), st.Height(15*scale), st.Radius(999), st.Background(kit.SwitchThumb),
				kit.SwitchKnobShadow, st.When(on, st.Background(kit.SwitchThumbOn)),
				st.GroupPressed(st.Width(19*scale)), st.When(on, st.Left(15*scale), st.GroupPressed(st.Left(11*scale))),
				ui.Animate(&ui.Transition{Animation: kit.Lively, Position: true, Width: true}),
			).IgnoreInput(true)
		})
	})
}

func colors(duration time.Duration) st.Attr {
	return ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: duration, Ease: kit.EaseStandard}, Colors: true, Opacity: true, Pose: true, Shadow: true})
}

type option struct{ value, label string }

// segmented 是并排的单选项，选中的底色滑到新的位置。
func segmented(label string, options []option, value func() string, set func(string), disabled func() bool) ui.Element {
	if disabled == nil {
		disabled = never
	}
	thumb := new(int)
	return ui.Row().Role(ui.RoleRadioGroup).Label(label).FocusGroup(ui.Horizontal).Style(st.MaxWidth(st.Percent(100)), st.AlignSelf(st.Center), st.NoShrink(true), st.Gap(2), st.Padding(3), st.Radius(999), st.Background(kit.SegmentTrack)).Children(func() {
		for _, item := range options {
			selected := func() bool { return value() == item.value }
			ui.ButtonBase().Role(ui.RoleRadio).Label(item.label).Checked(selected).Disabled(disabled).FocusRing(false).OnClick(func() { set(item.value) }).Style(
				st.MinHeight(px(28)), st.Align(st.Center), st.Justify(st.Center), st.Padding(4, 13), st.Radius(999), st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text)),
				st.Pressed(st.Scale(0.97)), st.When(selected, st.TextColor(kit.Text)), st.Disabled(st.Opacity(0.5)), focusOutline, colors(fast),
			).Children(func() {
				ui.Show(selected, func() { segmentThumb(thumb) })
				ui.Text(item.label).Style(st.NoWrap(true), kit.Font(13), st.LineHeight(1.35))
			})
		}
	})
}

// Segmented 供远程窗口共用设置里的分段单选。
func Segmented(label string, options []kit.SelectOption, value func() string, set func(string), disabled func() bool) ui.Element {
	items := make([]option, 0, len(options))
	for _, item := range options {
		items = append(items, option{item.Value, item.Label})
	}
	return segmented(label, items, value, set, disabled)
}

func segmentThumb(match any) {
	ui.Box().Style(st.Position(st.Absolute), st.Insets(0), st.ZIndex(-1), st.Radius(999), st.Background(kit.SegmentThumb), kit.ThumbShadow,
		ui.Animate(&ui.Transition{Animation: kit.Snappy, Match: match})).IgnoreInput(true)
}

// choices 是工具条里的单选按钮组，外观与 segmented 一致。
func choices(label string, options func() []option, value func() string, set func(string)) ui.Element {
	thumb := new(int)
	return ui.Row().Role(ui.RoleGroup).Label(label).Style(st.NoShrink(true), st.Gap(2), st.Padding(3), st.Radius(999), st.Background(kit.SegmentTrack)).Children(func() {
		ui.For(options, func(item option) string { return item.value }, func(item option) {
			selected := func() bool { return value() == item.value }
			text := func() string {
				for _, current := range options() {
					if current.value == item.value {
						return current.label
					}
				}
				return item.label
			}
			ui.ButtonBase().Label(text).Selected(selected).FocusRing(false).OnClick(func() { set(item.value) }).Style(
				st.MinHeight(px(28)), st.Align(st.Center), st.Padding(4, 12), st.Radius(999), st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text)), chosenLook(none, kit.Text), focusOutline, colors(fast),
			).Children(func() {
				ui.Show(selected, func() { segmentThumb(thumb) })
				ui.Text(text).Style(st.NoWrap(true), kit.Font(13), st.LineHeight(1.35))
			})
		})
	})
}

// kind 是按钮的用途，决定外观。
type kind int

const (
	secondary kind = iota
	primary
	// quiet 没有底色，用在行内；danger 和 quietDanger 用于删除等不可恢复的动作。
	quiet
	danger
	quietDanger
)

// 设置里的文字按钮与全应用一致：高 27、圆角 6、没有描边和阴影，图标 13、文字 12.5，按下缩到 0.96。
var buttonBase = st.Of(
	st.Direction(st.Horizontal), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Gap(px(6)), st.MinHeight(atLeast(27)), pad(0, 12), st.Radius(6),
	st.TextColor(kit.Text), st.Disabled(st.Opacity(0.5)), st.Pressed(st.Scale(0.96)), focusOutline, colors(fast),
)

// redSoft 是删除类按钮悬停时的淡红底。
var redSoft = kit.Fade(kit.Red, 0.12)

func buttonStyle(k kind) st.Attr {
	switch k {
	case primary:
		return st.Of(buttonBase, kit.PrimaryFill)
	case quiet:
		return st.Of(buttonBase, pad(0, 10), kit.GhostLook)
	case danger:
		return st.Of(buttonBase, st.TextColor(kit.Red), st.Hover(st.Background(redSoft)))
	case quietDanger:
		return st.Of(buttonBase, pad(0, 10), st.TextColor(kit.Red), st.Hover(st.Background(redSoft)))
	}
	return st.Of(buttonBase, kit.SecondaryLook)
}

// buttonIcon 是文字按钮里图标的边长。
const buttonIcon = 13

var buttonText = st.Of(st.NoWrap(true), kit.Font(12.5), st.FontWeight(st.Medium), st.LineHeight(1.4))

// button 是设置里的动作按钮。
func button[L ui.StringValue](label L, k kind, run func()) ui.Element {
	return iconButton("", label, k, run)
}

// iconButton 在文字前加一个图标，icon 为空时只有文字。
func iconButton[L ui.StringValue](icon string, label L, k kind, run func()) ui.Element {
	return ui.ButtonBase().Label(label).FocusRing(false).OnClick(run).Style(buttonStyle(k)).Children(func() {
		if icon != "" {
			kit.Icon(icon, buttonIcon)
		}
		ui.Text(label).Style(buttonText)
	})
}

// squareButton 是列表项和标题旁只有图标的动作。平时不带底色，一排动作不会抢过正文；悬停铺浅灰底、图标转深，删除类动作悬停时变红。
func squareButton[L ui.StringValue](icon string, label L, k kind, run func()) ui.Element {
	look := st.Of(st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Soft)))
	if k == danger || k == quietDanger {
		look = st.Of(st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Red), st.Background(redSoft)))
	}
	return ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).OnClick(run).Style(
		st.Size(atLeast(26)), st.NoShrink(true), st.Radius(7), st.Align(st.Center), st.Justify(st.Center), look,
		st.Pressed(st.Scale(0.9)), st.Disabled(st.Opacity(0.4)), focusOutline, colors(fast),
	).Children(func() { kit.Icon(icon, 15) })
}

// textButton 是标题旁和说明里的轻量动作，只有文字，悬停时才出现底色。
func textButton(label string, run func()) ui.Element { return plainButton("", label, quiet, run) }

// plainButton 与 textButton 相同，可以带图标，删除类动作用 quietDanger。
func plainButton(icon, label string, k kind, run func()) ui.Element {
	look := kit.GhostLook
	if k == danger || k == quietDanger {
		look = st.Of(st.TextColor(kit.Red), st.Hover(st.Background(redSoft)))
	}
	return ui.ButtonBase().Label(label).FocusRing(false).OnClick(run).Style(
		st.Direction(st.Horizontal), st.AlignSelf(st.Center), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Gap(px(6)), st.MinHeight(atLeast(26)), pad(0, 10), st.Radius(6), look,
		st.Pressed(st.Scale(0.96)), st.Disabled(st.Opacity(0.5)), focusOutline, colors(fast),
	).Children(func() {
		if icon != "" {
			kit.Icon(icon, buttonIcon)
		}
		ui.Text(label).Style(buttonText)
	})
}

// headerAlign 抵消轻量按钮的内边距，让它的文字与标题或卡片内容对齐。
var headerAlign = st.Margin(0, -10)

// commandBar 显示一条可在终端执行的命令，右侧复制。
func commandBar(command, label string, copy func(), disabled func() bool) {
	ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8), st.Padding(4, 5, 4, 11), st.Radius(8), st.Background(kit.Code), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle)).Children(func() {
		ui.Text(command).Selectable().Style(kit.Grow, kit.Font(11.5), kit.Mono, st.LineHeight(1.5), st.TextColor(kit.Secondary))
		squareButton("copy", label, quiet, copy).Disabled(disabled)
	})
}

// roundButton 是只有图标的圆形按钮，带浅底色。
func roundButton[L ui.StringValue](icon string, label L, run func()) ui.Element {
	return ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).OnClick(run).Style(buttonStyle(secondary), st.Padding(0), st.Width(atLeast(27)), st.Height(atLeast(27)), st.Radius(999)).Children(func() { kit.Icon(icon, 15) })
}

// fieldBase 是输入框：高 27、圆角 7、一圈细描边，浅色下透明底，获得焦点时描边换成石墨色并在内侧铺一圈淡光晕。
var fieldBase = st.Of(
	st.MinHeight(atLeast(27)), st.MaxWidth(st.Percent(100)), pad(4, 10), st.Radius(7), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.FieldFill),
	st.TextColor(kit.Text), kit.Font(12.5), st.LineHeight(1.4), st.Disabled(st.Opacity(0.5)), colors(fast),
)

var fieldRing = kit.FieldGlow

// hintColor 是输入框里提示文字的颜色，比说明文字更浅，不会被看成已经填好的值。
var hintColor = kit.Fade(kit.Tertiary, 0.6)

// pickBase 是下拉框的触发按钮：与输入框同高，没有描边，浅灰底，悬停时加深一级、文字转深。
var pickBase = st.Of(
	st.MinHeight(atLeast(27)), st.MaxWidth(st.Percent(100)), st.Padding(0, 6, 0, 9), st.Radius(7), st.Background(kit.Soft), st.TextColor(kit.Secondary),
	kit.Font(12.5), st.LineHeight(1.4), st.Hover(st.Background(kit.Selected), st.TextColor(kit.Text)),
	st.Pressed(st.Scale(0.98)), st.Disabled(st.Opacity(0.5)), colors(fast),
)

var optionRow = st.Of(
	st.Direction(st.Horizontal), st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.MinHeight(px(30)), st.Padding(6, 8), st.Radius(6), st.TextColor(kit.Text),
	st.Hover(st.Background(kit.HoverTint)), st.Disabled(st.Opacity(0.5)),
)

var popupPanel = st.Of(
	kit.Floating, st.Padding(4), st.Gap(2), body, st.Overflow(st.Scroll),
)

// choose 是单选下拉框。选项和当前值都跟随变化更新，disabled 可以为空。
func choose(label string, options func() []option, value func() string, set func(string), disabled func() bool) ui.Element {
	return chooseFace(label, options, value, set, disabled, nil)
}

// chooseFace 与 choose 相同，face 不为空时每个选项和当前值都用对应的字体显示，选字体时不用逐个试。
func chooseFace(label string, options func() []option, value func() string, set func(string), disabled func() bool, face func(string) string) ui.Element {
	in := func(value string) st.Attr {
		if face == nil {
			return st.Of()
		}
		return st.Font(face(value))
	}
	if disabled == nil {
		disabled = never
	}
	chosen := ui.NewSignal(ui.Untrack(value))
	ui.Watch(value, func(next, _ string) { chosen.Set(next) })
	ui.Watch(chosen.Get, func(next, _ string) {
		if next != ui.Untrack(value) {
			set(next)
			chosen.Set(ui.Untrack(value))
		}
	})
	current := func() string {
		for _, item := range options() {
			if item.value == value() {
				return item.label
			}
		}
		return ""
	}
	parts := ui.SelectBase(chosen)
	parts.Trigger.Label(label).Value(current).Disabled(disabled).FocusRing(false).Style(
		pickBase, st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(px(6)), st.NoShrink(true), focusOutline).Children(func() {
		shown := ui.Text(current).Style(kit.Grow, st.SingleLine(true))
		if face != nil {
			shown.Style(st.Font(func() string { return face(value()) }))
		}
		kit.Icon("chevron", 12).Style(st.Opacity(0.7))
	})
	size := ui.Current().Size()
	parts.Popup(func(panel ui.Element) {
		panel.Label(label).Material(kit.Glass{}).Style(popupPanel, st.MaxHeight(min(320, ui.Untrack(size.Get).Height*0.7)))
		for _, item := range ui.Untrack(options) {
			selected := item.value == ui.Untrack(value)
			parts.Item(item.value).Label(item.label).FocusRing(false).Style(optionRow, st.Focused(st.Background(kit.HoverTint)), st.When(selected, st.Background(kit.SelectedTint))).Children(func() {
				ui.Text(item.label).Style(kit.Grow, in(item.value))
				ui.Box().Style(st.Size(16), st.NoShrink(true)).Children(func() {
					if selected {
						kit.Icon("check", 16)
					}
				})
			})
		}
	}, ui.Placement{Offset: 4, EdgeMargin: 8})
	return parts.Trigger
}

func fixed[T any](value T) func() T { return func() T { return value } }

// bind 让输入框与外部的值保持一致：输入时写出，外部变化时更新文字。
func bind(value func() string) *ui.Signal[string] {
	text := ui.NewSignal(ui.Untrack(value))
	ui.Watch(value, func(next, _ string) { text.Set(next) })
	return text
}

func input(label, placeholder string, text *ui.Signal[string]) *ui.TextInputElement {
	field := ui.TextInputBase(text).Placeholder(placeholder)
	field.Label(label).FocusRing(false).Style(fieldBase, st.Width(st.Fill), st.PlaceholderColor(hintColor), st.Focused(fieldRing))
	return field
}

// textField 是单行输入框，每次输入都写出。
func textField(label, placeholder string, value func() string, set func(string)) *ui.TextInputElement {
	text := bind(value)
	return input(label, placeholder, text).OnChange(func() { set(text.Peek()) })
}

func textArea(label, placeholder string, text *ui.Signal[string]) *ui.TextAreaElement {
	area := ui.TextAreaBase(text).Placeholder(placeholder)
	area.Label(label).FocusRing(false).Style(fieldBase, st.Width(st.Fill), st.MinHeight(px(88)), st.PlaceholderColor(hintColor), st.Focused(fieldRing))
	return area
}

func formatNumber(value float64) string { return strconv.FormatFloat(value, 'f', -1, 64) }

// number 是带步进箭头的数值输入框。清空时回调 false。离开输入框或按回车时，超出范围的值收回到范围内，随改随存才不会停在无效值上。
func number(label, placeholder string, value func() (float64, bool), set func(float64, bool), low, high, step float64) ui.Element {
	box, field, text := numberText(label, placeholder, value, set, low, high, step, true)
	clamp := func() {
		typed, err := strconv.ParseFloat(strings.TrimSpace(text.Peek()), 64)
		if err != nil || math.IsNaN(typed) || math.IsInf(typed, 0) {
			return
		}
		next := min(max(typed, low), high)
		if step == math.Trunc(step) {
			next = math.Round(next)
		}
		if next != typed {
			text.Set(formatNumber(next))
			set(next, true)
		}
	}
	field.OnSubmit(clamp).OnFocus(func(in bool) {
		if !in {
			clamp()
		}
	})
	return box
}

// numberText 同时返回外框里的输入框和正在编辑的文字，供失去焦点时规整。
func numberText(label, placeholder string, value func() (float64, bool), set func(float64, bool), low, high, step float64, arrows bool) (ui.Element, *ui.TextInputElement, *ui.Signal[string]) {
	shown := func() string {
		if current, ok := value(); ok {
			return formatNumber(current)
		}
		return ""
	}
	text := ui.NewSignal(ui.Untrack(shown))
	ui.Watch(shown, func(next, _ string) {
		if typed, err := strconv.ParseFloat(strings.TrimSpace(text.Peek()), 64); err != nil || formatNumber(typed) != next {
			text.Set(next)
		}
	})
	var field *ui.TextInputElement
	box := ui.Row().Group()
	box.Style(fieldBase, st.Padding(0), st.NoShrink(true), st.FocusWithin(fieldRing)).Children(func() {
		field = ui.TextInputBase(text).Placeholder(placeholder).OnChange(func() {
			typed := strings.TrimSpace(text.Peek())
			if typed == "" {
				set(0, false)
			} else if next, err := strconv.ParseFloat(typed, 64); err == nil && !math.IsNaN(next) && !math.IsInf(next, 0) {
				set(next, true)
			}
		})
		field.Label(label).FocusRing(false).Style(kit.Grow, pad(4, 0), st.PaddingLeft(px(10)), kit.Tabular, st.PlaceholderColor(hintColor))
		by := stepper{label: label, text: text, low: low, high: high, step: step, apply: func(next float64) { set(next, true) }}
		by.keys(box, field.Element)
		if arrows {
			by.arrows(field.Element)
		}
	})
	return box, field, text
}

// slider 是带进度底色的滑杆。
func slider[L ui.StringValue](label L, value func() float64, set func(float64), low, high, step float64, disabled func() bool) ui.Element {
	if disabled == nil {
		disabled = never
	}
	position := ui.NewSignal(ui.Untrack(value))
	ui.Watch(value, func(next, _ float64) { position.Set(next) })
	ui.Watch(position.Get, func(next, _ float64) {
		if next != ui.Untrack(value) {
			set(next)
		}
	})
	part := func() float32 { return float32(min(max((position.Get()-low)/(high-low), 0), 1)) }
	return ui.SliderBase(position, low, high, ui.SliderOptions{Step: step}).Label(label).Disabled(disabled).FocusRing(false).Style(st.Width(st.Fill), st.Height(22), st.Align(st.Center), st.Disabled(st.Opacity(0.5))).Children(func() {
		ui.Row().Style(st.Position(st.Absolute), st.Left(0), st.Right(0), st.Top(8), st.Height(6), st.Radius(999), st.Background(actionActive), st.Overflow(st.Clip)).IgnoreInput(true).Children(func() {
			ui.Box().Style(st.Height(st.Fill), st.Width(func() st.Length { return st.Percent(part() * 100) }), st.Background(kit.SwitchOn))
		})
		ui.Row().Style(st.Position(st.Absolute), st.Left(0), st.Right(16), st.Top(3), st.Height(16)).IgnoreInput(true).Children(func() {
			ui.Box().Style(st.Position(st.Absolute), st.Left(func() st.Length { return st.Percent(part() * 100) }), st.Size(16), st.Radius(999), st.Background(kit.SwitchThumb), kit.ThumbShadow,
				st.GroupHover(st.Scale(1.12)), st.GroupPressed(st.Scale(1.2)), ui.Animate(&ui.Transition{Animation: kit.Lively, Pose: true}))
		})
	})
}

// alert 显示一条错误，没有内容时不占位置。
func alert(message func() string) {
	ui.Show(func() bool { return message() != "" }, func() {
		ui.Text(message).Role(ui.RoleAlert).Selectable().Style(kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Red))
	})
}

// failure 是读取失败的一行说明，右侧可以重试。
func failure(message func() string, retry func()) {
	ui.Show(func() bool { return message() != "" }, func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
			ui.Text(message).Role(ui.RoleAlert).Selectable().Style(kit.Grow, kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Red))
			button("重新加载", secondary, retry)
		})
	})
}

// searchBox 是页面里的搜索框。
func searchBox(label, placeholder string, query *ui.Signal[string]) ui.Element {
	return ui.Row().Style(
		st.Height(px(24)), st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(6), st.Padding(0, 8), st.Radius(12), st.TextColor(kit.Tertiary),
		st.Background(kit.Fade(kit.Soft, 0.7)), st.Hover(st.Background(kit.Fade(kit.Soft, 0.85))), st.FocusWithin(st.Shadow(st.BoxShadow{Inset: true, Spread: 2, Color: kit.FieldFocusRing})), colors(fast),
	).Children(func() {
		kit.Icon("search", 13)
		ui.TextInputBase(query).Placeholder(placeholder).Label(label).FocusRing(false).Style(kit.Grow, kit.Font(12), st.TextColor(kit.Text), st.PlaceholderColor(kit.Tertiary)).OnKey(func(e ui.KeyEvent) bool {
			if e.Key != ui.KeyEscape || query.Peek() == "" {
				return false
			}
			query.Set("")
			return true
		})
	})
}

// toolbarSearch 是扩展设置页工具栏里的 32px 搜索框，与按钮和分段控件对齐。
func toolbarSearch(label, placeholder string, query *ui.Signal[string]) ui.Element {
	return ui.Row().Style(
		st.Height(func() float32 { return max(32, 32*kit.Scale()) }), st.MinWidth(140), st.Align(st.Center), st.Gap(6), st.Padding(0, 10), st.Radius(8), st.TextColor(kit.Tertiary),
		st.Background(kit.Fade(kit.Soft, 0.7)), st.Hover(st.Background(kit.Fade(kit.Soft, 0.85))), st.FocusWithin(st.Shadow(st.BoxShadow{Inset: true, Spread: 2, Color: kit.FieldFocusRing})), colors(fast),
	).Children(func() {
		kit.Icon("search", 13)
		ui.TextInputBase(query).Placeholder(placeholder).Label(label).FocusRing(false).Style(kit.Grow, kit.Font(12), st.TextColor(kit.Text), st.PlaceholderColor(kit.Tertiary)).OnKey(func(e ui.KeyEvent) bool {
			if e.Key != ui.KeyEscape || query.Peek() == "" {
				return false
			}
			query.Set("")
			return true
		})
	})
}

// pathBadge 是技能卡片右下角的等宽路径标签。
func pathBadge(path string) {
	if path == "" {
		return
	}
	ui.Row().Style(st.MaxWidth(st.Percent(60)), st.Padding(3, 8), st.Radius(6), st.Background(kit.Selected)).Children(func() {
		ui.Text(path).Tooltip(path).Style(kit.Font(11), kit.Mono, st.SingleLine(true), st.TextColor(kit.Secondary))
	})
}

// codeBar 是卡片内展示命令或路径的等宽条。
func codeBar(text string) {
	if text == "" {
		return
	}
	ui.Row().Style(st.Width(st.Fill), st.Padding(7, 11), st.Radius(8), st.Background(kit.Code)).Children(func() {
		ui.Text(text).Selectable().Style(kit.Grow, kit.Font(11.5), kit.Mono, st.LineHeight(1.45), st.SingleLine(true), st.TextColor(kit.Secondary))
	})
}

// errorLine 是带警告图标的红色错误行。
func errorLine(text string) {
	if text == "" {
		return
	}
	ui.Row().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(6), st.TextColor(kit.Red)).Children(func() {
		ui.Box().Style(st.NoShrink(true), st.MarginTop(2)).Children(func() { kit.Icon("warning", 13) })
		ui.Text(text).Selectable().Style(kit.Grow, kit.Font(12), st.LineHeight(1.45), st.TextColor(kit.Red))
	})
}

var pillTones = map[string][2]st.Color{"ok": {kit.Green, kit.GreenBg}, "warn": {kit.Amber, kit.AmberBg}, "error": {kit.Red, kit.RedBg}, "accent": {kit.Accent, kit.Fade(kit.Accent, 0.14)}, "": {kit.Secondary, kit.Soft}}

// pill 是标题旁的状态标签，tone 为 ok、warn、error、accent 或空。
func pill(text, tone string) ui.Element {
	colors := pillTones[tone]
	return ui.Row().Style(st.NoShrink(true), st.Height(18), st.Align(st.Center), st.Padding(0, 7), st.Radius(999), st.Background(colors[1])).Children(func() {
		ui.Text(text).Style(kit.Font(10), st.FontWeight(st.Semibold), st.NoWrap(true), st.TextColor(colors[0]))
	})
}

// link 在浏览器打开一个固定地址。
func (c *Center) link(label, url string) ui.Element {
	return ui.ButtonBase().Role(ui.RoleLink).Label(label).FocusRing(false).OnClick(func() { c.OpenURL(url) }).Style(
		st.Direction(st.Horizontal), st.NoShrink(true), st.Align(st.Center), st.Gap(4), st.Radius(8), st.TextColor(kit.Accent), st.Hover(st.TextColor(kit.AccentHover)), focusOutline).Children(func() {
		ui.Text(label).Style(kit.Font(12), st.NoWrap(true))
		kit.Icon("external", 12)
	})
}

// Switch 是设置以外的弹窗使用的开关，状态变化时原地过渡。
func Switch(label string, on func() bool, set func(bool), disabled func() bool) ui.Element {
	return toggle(label, on, set, disabled)
}

// Toggle 供个人助手页面共用设置里的开关样式和无障碍状态。
func Toggle(label string, on bool, run func(), busy func() bool) ui.Element {
	return toggle(label, func() bool { return on }, func(bool) { run() }, busy)
}
