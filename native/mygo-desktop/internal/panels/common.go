package panels

import (
	"strconv"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// 检查器里的文字固定尺寸，不随字号设置缩放，窄栏里的布局才稳定。
var (
	text10 = st.FontSize(10)
	text11 = st.FontSize(11)
	text12 = st.FontSize(12)
	text13 = st.FontSize(13)
	text14 = st.FontSize(14)
)

var (
	fill      = st.Of(st.Width(st.Fill), st.Height(st.Fill), st.MinWidth(0), st.MinHeight(0))
	rest      = st.Of(st.Grow(1), st.Basis(0), st.MinHeight(0), st.Width(st.Fill))
	clear     = st.RGBA(0, 0, 0, 0)
	lineUnder = st.Of(st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border))
	hoverFill = st.Of(st.Hover(st.Background(kit.Hover)), kit.Colors(kit.Quick))
	mono      = st.Font(kit.MonoFont)
)

// toolbar 是面板顶部的一行操作。
func toolbar(content func()) ui.Element {
	return ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.MinHeight(36), st.Align(st.Center), st.Gap(6), st.Padding(4, 8), lineUnder, st.TextColor(kit.Secondary), text12, st.LineHeight(1.5)).Children(content)
}

// toolButton 是工具行里的图标按钮，悬停带圆形底色。
func toolButton[V ui.StringValue](icon string, size, glyph float32, label V, run func()) ui.Element {
	return ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).OnClick(run).Style(
		st.Size(size), st.NoShrink(true), st.Radius(size/2), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Secondary),
		st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Pressed(st.Scale(0.93)), st.Disabled(st.Opacity(0.4)), kit.FocusRing, kit.Interactive(kit.Quick),
	).Children(func() { kit.Icon(icon, glyph) })
}

// pressed 让开关状态的按钮保持悬停外观，并告诉辅助功能。
func pressed(button ui.Element, on func() bool) ui.Element {
	return button.Role(ui.RoleToggleButton).Checked(on).Style(st.When(on, st.TextColor(kit.Text), st.Background(kit.Hover)))
}

// textButton 是工具行里带文字的按钮。
func textButton(icon, label string, height float32, run func()) ui.Element {
	return ui.ButtonBase().Label(label).FocusRing(false).OnClick(run).Style(
		st.Direction(st.Horizontal), st.NoShrink(true), st.MinHeight(height), st.MinWidth(height), st.Padding(4, 8), st.Radius(8), st.Gap(6), st.Align(st.Center), st.Justify(st.Center), text12,
		st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Pressed(st.Scale(0.97)), st.Disabled(st.Opacity(0.4)), kit.FocusRing, kit.Interactive(kit.Quick),
	).Children(func() {
		if icon != "" {
			kit.Icon(icon, 14)
		}
		ui.Text(label).Style(st.NoWrap(true))
	})
}

// boxButton 是有边框的普通按钮。
func boxButton(icon, label string, size float32, padding st.Edges, run func()) ui.Element {
	return ui.ButtonBase().Label(label).FocusRing(false).OnClick(run).Style(
		st.Direction(st.Horizontal), st.NoShrink(true), st.Padding(padding), st.Radius(8), st.Gap(6), st.Align(st.Center), st.Justify(st.Center), st.BorderWidth(1), st.BorderColor(kit.Border),
		st.Background(kit.Raised), st.TextColor(kit.Text), st.FontSize(size), st.Hover(st.Background(kit.Hover)), st.Pressed(st.Scale(0.97)), st.Disabled(st.Opacity(0.5)), kit.FocusRing, kit.Interactive(kit.Quick),
	).Children(func() {
		if icon != "" {
			kit.Icon(icon, size+1)
		}
		ui.Text(label).Style(st.NoWrap(true))
	})
}

// plainButton 是错误说明下方的文字按钮。
func plainButton(label string, run func()) ui.Element {
	return ui.ButtonBase().Label(label).FocusRing(false).OnClick(run).Style(st.AlignSelf(st.Start), st.Radius(4), st.TextColor(kit.Text), text12, st.Hover(st.Underline(true)), kit.FocusRing).Children(func() { ui.Text(label) })
}

// emptyState 是面板没有内容时的居中说明，actions 可以为空。
func emptyState(icon, title, hint string, actions func()) ui.Element {
	return ui.Column().Style(rest, st.MinHeight(180), st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.Padding(24), st.TextColor(kit.Secondary), text13).Children(func() {
		kit.Icon(icon, 28)
		ui.Text(title).Style(st.Margin(4, 0), st.TextColor(kit.Text), text14, st.FontWeight(st.Medium), st.TextAlign(st.Center))
		if hint != "" {
			ui.Text(hint).Style(text12, st.LineHeight(1.7), st.TextAlign(st.Center))
		}
		if actions != nil {
			actions()
		}
	})
}

// errorBox 显示一条错误，retry 不为空时带一个重试按钮。
func errorBox[V ui.StringValue](message V, retry string, run func()) ui.Element {
	return ui.Column().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.NoShrink(true), st.Padding(10, 12), st.Gap(8), st.TextColor(kit.Red), text12, st.LineHeight(1.6)).Children(func() {
		ui.Text(message).Selectable().Style(st.Width(st.Fill))
		if run != nil {
			plainButton(retry, run)
		}
	})
}

// progress 是读取中的一行说明。
func progress[V ui.StringValue](message V) ui.Element {
	return ui.Row().Role(ui.RoleStatus).Style(st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(12, 0), st.TextColor(kit.Secondary), text12).Children(func() {
		kit.Orb(kit.OrbConnecting, 15)
		ui.Text(message).Style(st.MinWidth(0))
	})
}

// miniSpinner 是 10px 的转圈。
func miniSpinner() ui.Element {
	return kit.Ring(10, 1.5, kit.Accent, kit.Border, 800*time.Millisecond)
}

// scroll 是占满剩余高度的滚动区。
func scroll(content func()) ui.Element {
	return ui.ScrollView().Style(rest).Children(content)
}

// copyButton 复制后短暂显示勾。
func copyButton(size, glyph float32, label string, value func() string) ui.Element {
	copied := ui.NewSignal(false)
	c := ui.Current()
	var cancel func()
	ui.OnCleanup(func() { stop(&cancel) })
	return ui.ButtonBase().Label(func() string {
		if copied.Get() {
			return "已复制"
		}
		return label
	}).FocusRing(false).OnClick(func() {
		c.WriteClipboard(value())
		copied.Set(true)
		stop(&cancel)
		cancel = c.After(1200*time.Millisecond, func() { cancel = nil; copied.Set(false) })
	}).Style(
		st.Size(size), st.NoShrink(true), st.Radius(size/2), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Secondary), st.When(copied, st.TextColor(kit.Green)),
		st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), kit.FocusRing, kit.Colors(kit.Quick),
	).Children(func() {
		kit.IconOf(func() string {
			if copied.Get() {
				return "check"
			}
			return "copy"
		}, glyph)
	})
}

// countLabel 把数量限制在两位数。
func countLabel(count int) string {
	if count > 99 {
		return "99+"
	}
	return strconv.Itoa(count)
}

// badge 是角标。
func badge(count func() int) ui.Element {
	return ui.Text(func() string { return countLabel(count()) }).AccessHidden(true).Style(
		st.MinWidth(16), st.Height(16), st.NoShrink(true), st.Padding(0, 4), st.Radius(8), st.Background(kit.Accent), st.TextColor(kit.OnAccent), text10, st.FontWeight(st.Semibold), st.FixedLineHeight(16), st.TextAlign(st.Center), kit.Tabular,
	)
}

// diffStats 是新增和删除的行数。
func diffStats(plus, minus int) ui.Element {
	return ui.Row().Style(st.NoShrink(true), st.Gap(6), text12, mono, kit.Tabular).Children(func() {
		ui.Text("+" + strconv.Itoa(plus)).Style(st.TextColor(kit.Green))
		ui.Text("-" + strconv.Itoa(minus)).Style(st.TextColor(kit.Red))
	})
}

func itoa(n int) string { return strconv.Itoa(n) }
