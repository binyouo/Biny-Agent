package kit

import (
	"slices"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Popover 在锚点旁打开一块可交互的面板，外观对应 .biny-composer-popover。优先显示在上方，放不下时换到下方。
func Popover(anchor ui.Element, open *ui.Signal[bool], label string, width float32, place ui.Placement, content func(panel ui.Element)) {
	if place.Offset == 0 {
		place.Offset = 8
	}
	place.EdgeMargin = 8
	anchor.Expanded(open).HasPopup(ui.PopupDialog)
	ui.PopoverBase(anchor, open, func(panel ui.Element) {
		panel.Label(label).Style(
			st.Background(Raised), st.BorderWidth(1), st.BorderColor(Border), st.Radius(12), st.Padding(6), st.TextColor(Text), st.Width(width), st.Overflow(st.Clip),
			st.Shadow(st.BoxShadow{Y: 16, Blur: 40, Color: ShadowHeavy}),
			ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: Base, Ease: EaseEmphasized}, Opacity: true, Pose: true, ExitDuration: Quick, Flip: true}),
			st.Enter(st.Opacity(0), st.Y(4), st.Scale(0.98)), st.Exit(st.Opacity(0), st.Y(4), st.Scale(0.98)),
		)
		content(panel)
	}, place)
}

// PickList 让方向键在搜索框和下方选项之间移动焦点。
type PickList struct {
	search ui.Element
	items  []ui.Element
}

// Reset 在选项重建前清空，Add 按显示顺序登记可选的一项。
func (l *PickList) Reset() { l.items = l.items[:0] }

func (l *PickList) Add(item ui.Element) { l.items = append(l.items, item) }

func (l *PickList) key(e ui.KeyEvent) bool {
	items := slices.DeleteFunc(slices.Clone(l.items), func(item ui.Element) bool { return !item.Valid() })
	at := slices.IndexFunc(items, ui.Element.Focused)
	jump := at >= 0 && (e.Key == ui.KeyHome || e.Key == ui.KeyEnd)
	if len(items) == 0 || e.Key != ui.KeyDown && e.Key != ui.KeyUp && !jump {
		return false
	}
	switch {
	case e.Key == ui.KeyHome:
		items[0].Focus()
	case e.Key == ui.KeyEnd:
		items[len(items)-1].Focus()
	case e.Key == ui.KeyDown:
		items[min(at+1, len(items)-1)].Focus()
	case at <= 0:
		l.search.Focus()
	default:
		items[at-1].Focus()
	}
	return true
}

// Search 是面板顶部的搜索框，submit 在按下回车时执行。
func (l *PickList) Search(query *ui.Signal[string], label string, submit func()) ui.Element {
	var input *ui.TextInputElement
	ui.Row().Style(st.Height(32), st.NoShrink(true), st.Align(st.Center), st.Gap(7), st.Margin(0, 0, 6, 0), st.Padding(0, 10), st.Radius(8), st.TextColor(Tertiary), st.Background(fade(Text, 0.05, 0.05)), st.FocusWithin(st.TextColor(Secondary))).Children(func() {
		Icon("search", 14)
		input = l.Input(query, label, label, submit)
	})
	return input.Element
}

// Input 是没有外框的搜索输入框，与选项共用方向键。
func (l *PickList) Input(query *ui.Signal[string], label, placeholder string, submit func()) *ui.TextInputElement {
	input := ui.TextInputBase(query).Placeholder(placeholder).OnSubmit(submit)
	input.Label(label).FocusRing(false).AutoFocus().OnKey(l.key).Style(Grow, Font(13), st.TextColor(Text), st.PlaceholderColor(Tertiary))
	l.search = input.Element
	return input
}

// Keys 让自行布局的选项区也响应方向键。
func (l *PickList) Keys(list ui.Element) ui.Element { return list.OnKey(l.key) }

// Options 是可滚动的选项区。
func (l *PickList) Options(label string, height float32, content func()) ui.Element {
	return ui.ScrollView().Role(ui.RoleList).Label(label).OnKey(l.key).Style(st.Width(st.Fill), st.MaxHeight(height), st.Gap(1)).Children(func() {
		ui.Dynamic(func() {
			l.Reset()
			content()
		})
	})
}

var pickRow = st.Of(
	st.Direction(st.Horizontal), st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Start), st.Gap(10), st.Padding(5, 8), st.Radius(8), Font(13),
	st.Hover(st.Background(Hover)), st.Focused(st.Background(Hover)), st.Disabled(st.Opacity(0.45)), Colors(Quick),
)

// Option 是一行选项，height 为最小高度。
func (l *PickList) Option(label string, height float32, run func(), content func()) ui.Element {
	row := ui.ButtonBase().Label(label).FocusRing(false).OnClick(run).Style(pickRow, st.MinHeight(height)).Children(content)
	l.Add(row)
	return row
}

// PickEmpty 是没有选项时的说明。
func PickEmpty[V ui.StringValue](text V) ui.Element {
	return ui.Text(text).Style(st.Width(st.Fill), st.Padding(14, 8), st.TextAlign(st.Center), st.TextColor(Tertiary), Font(12))
}

// PickFooter 把操作放在选项下方，用细线隔开。
func PickFooter(content func()) {
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Margin(6, 0, 0, 0), st.Padding(6, 0, 0, 0), st.BorderWidth(1, 0, 0, 0), st.BorderColor(BorderSubtle)).Children(content)
}
