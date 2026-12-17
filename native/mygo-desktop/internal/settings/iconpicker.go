package settings

import (
	"slices"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// iconPicker 挑选品牌图标，空值为默认图标。
func iconPicker(value func() string, set func(string), disabled func() bool) {
	title := func(id string) string {
		icons := kit.BrandIcons()
		if i := slices.IndexFunc(icons, func(icon kit.BrandIcon) bool { return icon.ID == id }); i >= 0 {
			return icons[i].Title
		}
		return id
	}
	label := func() string {
		if id := value(); id != "" {
			return title(id)
		}
		return "默认图标"
	}
	open := ui.NewSignal(false)
	trigger := ui.ButtonBase().Label("图标").Value(label).FocusRing(false).Disabled(disabled).OnClick(func() { open.Set(!open.Peek()) }).Style(
		fieldBase, fieldFont, st.Direction(st.Horizontal), st.Width(st.Fill), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), focusOutline).Children(func() {
		ui.DynamicOn(value, func(id string) {
			if id == "" {
				kit.Icon("layout-grid", 20).Style(st.TextColor(kit.Fade(kit.Text, 0.4)))
			} else {
				ui.Row().Style(st.NoShrink(true), st.TextColor(kit.Fade(kit.Text, 0.7))).Children(func() { kit.ProviderIcon(id, "", 20) })
			}
		})
		ui.Text(label).Style(kit.Grow, st.SingleLine(true))
		kit.Icon("chevron", 16).Style(st.Opacity(0.5))
	})
	kit.Popover(trigger, open, "选择图标", 300, ui.Placement{Offset: 4}, func(panel ui.Element) {
		panel.Style(body, st.Width(max(300, trigger.Bounds().W)), st.Padding(0), st.Shadow(st.BoxShadow{Y: 12, Blur: 32, Color: kit.ShadowSoft}))
		query := ui.NewSignal("")
		pick := func(id string) func() { return func() { open.Set(false); set(id) } }
		ui.Row().Style(st.Width(st.Fill), st.Height(40), st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(0, 12), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border)).Children(func() {
			kit.Icon("search", 16).Style(st.Opacity(0.5))
			ui.TextInputBase(query).Placeholder("搜索图标…").Label("搜索图标").FocusRing(false).AutoFocus().Style(kit.Grow, kit.Font(13), st.PlaceholderColor(kit.Secondary))
		})
		ui.ScrollView().Style(st.Width(st.Fill), st.Height(280), st.Padding(8)).Children(func() {
			ui.Dynamic(func() {
				text, current := strings.ToLower(strings.TrimSpace(query.Get())), value()
				cell := func(id, name string, tint st.Color, icon func()) {
					ui.ButtonBase().Label(name).Tooltip(name).Selected(id == current).FocusRing(false).OnClick(pick(id)).Style(
						st.Height(38), st.Align(st.Center), st.Justify(st.Center), st.Radius(999), st.TextColor(tint), st.Hover(st.Background(kit.Soft)), chosenLook(kit.AccentSoft, tint), focusOutline).Children(icon)
				}
				found := 0
				ui.Box().Role(ui.RoleGroup).Label("图标").Style(st.Width(st.Fill), st.Columns(st.Repeat(7, st.Fr(1))), st.Gap(4)).Children(func() {
					cell("", "默认图标", kit.Fade(kit.Text, 0.4), func() { kit.Icon("layout-grid", 20) })
					for _, icon := range kit.BrandIcons() {
						if strings.Contains(strings.ToLower(icon.Title+" "+icon.ID), text) {
							found++
							cell(icon.ID, icon.Title, kit.Fade(kit.Text, 0.7), func() { kit.ProviderIcon(icon.ID, "", 20) })
						}
					}
				})
				if found == 0 {
					ui.Text("未找到图标").Role(ui.RoleStatus).Style(st.Width(st.Fill), st.Padding(40, 0), st.TextAlign(st.Center), st.TextColor(kit.Secondary))
				}
			})
		})
	})
}
