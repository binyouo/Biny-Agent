package app

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

var (
	memoryCreated = st.LightDark(st.Hex("#648c79"), st.Hex("#8fbca5"))
	memoryDeleted = st.LightDark(st.Hex("#a16e67"), st.Hex("#c2918e"))
)

// memoryButton 在回复用到或改动过长期记忆时出现，悬停或点击后列出具体内容。
func (v *timelineView) memoryButton(row *Row, menu *hoverMenu) {
	changed := func() MessageMemories { return v.s.state.Get().Memories[row.data.Get().MessageID] }
	any := func() bool {
		c := changed()
		return len(row.data.Get().UsedMemories)+len(c.Created)+len(c.Deleted) > 0
	}
	ui.Show(any, func() {
		ui.OnCleanup(menu.close)
		// 悬停时显示的就是内容本身，不再另外出现名称提示。
		button := ui.ButtonBase().Label("记忆").FocusRing(false).OnClick(menu.click).Style(msgTool, msgToolOpen(menu.open.Get)).Children(func() { kit.Icon("brain", msgToolIcon) })
		menu.hover(button)
		place := ui.Placement{Side: ui.SideRight, Align: st.Center, Offset: 8, EdgeMargin: 12}
		kit.Popover(button, menu.open, "这条回复的记忆", 260, place, func(panel ui.Element) {
			menu.hoverPanel(panel).Style(st.Padding(0), st.Radius(14))
			ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(280)).Children(func() {
				ui.Dynamic(func() {
					used, c, first := row.data.Get().UsedMemories, changed(), true
					section := func(icon, title string, tone st.Color, items []string, struck bool) {
						if len(items) == 0 {
							return
						}
						memorySection(icon, title, tone, items, struck, !first)
						first = false
					}
					ui.Column().Style(st.Width(st.Fill)).Children(func() {
						section("brain", "使用的记忆", kit.Tertiary, used, false)
						section("wand", "创建的记忆", memoryCreated, c.Created, false)
						section("trash", "删除的记忆", memoryDeleted, c.Deleted, true)
					})
				})
			})
		})
	})
}

func memorySection(icon, title string, tone st.Color, items []string, struck, divided bool) {
	ui.Column().Role(ui.RoleGroup).Label(title).Style(st.Width(st.Fill), st.Padding(11, 13), st.Gap(7)).Children(func() {
		if divided {
			ui.Box().Style(st.Position(st.Absolute), st.Top(0), st.Left(0), st.Right(0), st.Height(1), st.Background(kit.BorderSubtle)).IgnoreInput(true)
		}
		ui.Row().Style(st.Align(st.Center), st.Gap(6), st.TextColor(tone)).Children(func() {
			kit.Icon(icon, 12)
			ui.Text(title).Role(ui.RoleHeading).Style(kit.Font(11), st.FontWeight(st.Semibold))
		})
		for _, item := range items {
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(8)).Children(func() {
				ui.Box().Style(st.Size(3), st.NoShrink(true), st.MarginTop(7.5), st.Radius(999), st.Background(kit.Fade(tone, 0.6)))
				text := ui.Text(item).Selectable().Style(st.Grow(1), st.Basis(0), st.MinWidth(0), kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Secondary))
				if struck {
					text.Style(st.Strikethrough(true), st.TextColor(kit.Tertiary))
				}
			})
		}
	})
}
