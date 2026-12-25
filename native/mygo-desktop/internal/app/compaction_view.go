package app

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// compactionRow 是上下文压缩留下的分隔条，有摘要时可以点开查看。
func (v *timelineView) compactionRow(row *Row) {
	key := v.scope.key(row.Key)
	title := func() string { return row.data.Get().Title }
	expandable := func() bool { return row.text.Get() != "" }
	open := func() bool { return expandable() && v.s.expanded.Has(key) }
	ui.Column().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8), st.Padding(3, 0)).Children(func() {
		ui.ButtonBase().Label(title).Expanded(open).FocusRing(false).Disabled(func() bool { return !expandable() }).OnClick(func() { v.toggle(key) }).Style(
			st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(6), st.MaxWidth(st.Fill), st.Padding(4, 10), st.Radius(999),
			st.BorderWidth(1), st.BorderColor(kit.Fade(kit.Border, 0.5)), st.Background(kit.Fade(kit.Hover, 0.5)), st.TextColor(kit.Tertiary),
			st.When(expandable, st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text))), kit.FocusRing, kit.Colors(kit.Quick), kit.Font(12),
		).Children(func() {
			kit.Icon("fold", 12).Style(st.TextColor(kit.Accent))
			ui.Text(title).Style(kit.Tabular, st.MinWidth(0))
			ui.Show(expandable, func() { activityChevron(open) })
		})
		kit.Reveal(open, func() {
			ui.Column().Role(ui.RoleGroup).Label("压缩摘要").Selectable().CopyData(markdown.CopyData).Style(
				st.Width(st.Fill), st.Padding(12, 16), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Soft),
			).Children(func() {
				ui.Dynamic(func() { v.s.markdownView(row.text.Get(), v.s.markdownOptions(kit.FontSize.Get())) })
			})
		})
	})
}
