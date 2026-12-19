package settings

import (
	"fmt"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// navWidth 随窗口变窄收缩，与内容区一起保持可用。
func navWidth(window float32) float32 {
	switch {
	case window <= 720:
		return 147
	case window <= 900:
		return 177
	}
	return 212
}

// found 是匹配当前搜索的页面。
func (c *Center) found() []page {
	query := strings.ToLower(strings.TrimSpace(c.query.Get()))
	if query == "" {
		return nil
	}
	var matches []page
	for _, p := range pages {
		if strings.Contains(strings.ToLower(p.tab+" "+p.label+" "+p.about+" "+p.keywords), query) {
			matches = append(matches, p)
		}
	}
	return matches
}

func (c *Center) searching() bool { return strings.TrimSpace(c.query.Get()) != "" }

// pick 打开一个搜索结果，焦点移到页面标题。
func (c *Center) pick(tab string) {
	c.query.Set("")
	c.chosen.Set(0)
	if tab == c.tab.Peek() {
		c.title.Focus()
		return
	}
	c.chooseThen(tab, func() { c.title.Focus() })
}

func (c *Center) nav(width func() float32) {
	ui.Column().Style(st.Width(width), st.NoShrink(true), st.Height(st.Fill), st.Background(kit.Sidebar), st.BorderWidth(0, 1, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
		ui.Text("设置").Style(st.Padding(20, 20, 12, 20), st.TextColor(kit.Secondary), kit.Font(12), st.FontWeight(st.Semibold))
		c.searchField()
		ui.Show(c.searching, c.results, c.tabs)
	})
}

func (c *Center) searchField() {
	var input *ui.TextInputElement
	ui.Row().Style(
		st.Height(kit.Scaled(28)), st.NoShrink(true), st.Align(st.Center), st.Gap(6), st.Margin(0, 10, 10, 10), st.Padding(0, 10), st.Radius(999), st.TextColor(kit.Tertiary),
		st.Background(kit.Fade(kit.Soft, 0.7)), st.Hover(st.Background(kit.Fade(kit.Soft, 0.85))), st.FocusWithin(st.Shadow(st.BoxShadow{Inset: true, Spread: 2, Color: kit.FieldFocusRing})), kit.Colors(fast),
	).Children(func() {
		kit.Icon("search", 13)
		input = ui.TextInputBase(c.query).Placeholder("搜索设置").OnChange(func() { c.chosen.Set(0) }).OnSubmit(func() {
			if matches := ui.Untrack(c.found); len(matches) > 0 {
				c.pick(matches[min(c.chosen.Peek(), len(matches)-1)].tab)
			}
		})
		input.Label("搜索设置").FocusRing(false).Style(kit.Grow, kit.Font(12), st.TextColor(kit.Text), st.PlaceholderColor(kit.Tertiary)).OnKey(func(e ui.KeyEvent) bool {
			count := len(ui.Untrack(c.found))
			switch {
			case e.Key == ui.KeyEscape && c.query.Peek() != "":
				c.query.Set("")
				c.chosen.Set(0)
			case count > 0 && e.Key == ui.KeyDown:
				c.chosen.Set((min(c.chosen.Peek(), count-1) + 1) % count)
			case count > 0 && e.Key == ui.KeyUp:
				c.chosen.Set((min(c.chosen.Peek(), count-1) - 1 + count) % count)
			default:
				return false
			}
			return true
		})
		ui.Show(func() bool { return c.query.Get() != "" }, func() {
			kit.FilledIconButton("close", 20, 14, "清除设置搜索", func() {
				c.query.Set("")
				c.chosen.Set(0)
				input.Focus()
			}).Style(st.MarginRight(-4), st.Radius(8))
		})
	})
}

func (c *Center) results() {
	ui.ScrollView().Role(ui.RoleNavigation).Label("设置搜索结果").Style(kit.Grow, st.Padding(0, 12, 20, 12)).Children(func() {
		hint := st.Of(st.Margin(0, 8, 12, 8), st.TextColor(kit.Tertiary), kit.Font(12), st.LineHeight(1.5))
		ui.Text(func() string {
			if count := len(c.found()); count > 0 {
				return fmt.Sprintf("%d 个相关页面", count)
			}
			return "没有找到相关设置"
		}).Role(ui.RoleStatus).Style(hint)
		ui.For(c.found, func(p page) string { return p.tab }, func(p page) {
			at := func() int {
				for i, match := range c.found() {
					if match.tab == p.tab {
						return i
					}
				}
				return -1
			}
			active := func() bool { return at() == min(c.chosen.Get(), len(c.found())-1) }
			ui.ButtonBase().Label(p.name()).FocusRing(false).OnClick(func() { c.pick(p.tab) }).OnHover(func(in bool) {
				if in {
					c.chosen.Set(ui.Untrack(at))
				}
			}).Style(st.Width(st.Fill), st.Padding(10, 12), st.Radius(8), st.Justify(st.Start), st.When(active, st.Background(kit.Hover)), st.Hover(st.Background(kit.Hover)), focusOutline).Children(func() {
				ui.Text(p.name()).Style(kit.Font(kit.SizeSettings), st.FontWeight(st.Medium))
			})
		})
		ui.Show(func() bool { return len(c.found()) == 0 }, func() { ui.Text("试试“字体”“模型”或“流式”。").Style(hint) })
	})
}

func (c *Center) tabs() {
	ui.ScrollView().Role(ui.RoleNavigation).Label("设置分类").Style(kit.Grow, st.Padding(2, 14, 14, 10), st.Gap(2)).Children(func() {
		for _, p := range pages {
			selected := func() bool { return c.tab.Get() == p.tab }
			// 底色在行内过渡，跨行移动的背景会盖住途经的图标和文字。
			row := ui.ButtonBase().Group().Label(p.name()).AccessSelected(selected).FocusRing(false).OnClick(func() { c.choose(p.tab) }).Style(
				st.Width(st.Fill), st.MinHeight(kit.Scaled(34)), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Start), st.Gap(9), st.Padding(6, 10), st.Radius(8),
				st.TextColor(kit.Secondary), st.Hover(st.Background(kit.Fade(kit.Text, 0.05)), st.TextColor(kit.Text)),
				st.When(selected, st.Background(actionHover), st.Hover(st.Background(actionHover)), st.TextColor(kit.Text), st.FontWeight(st.Medium)),
				st.Pressed(st.Background(actionActive)), focusOutline, kit.Colors(instant),
			).Children(func() {
				ui.Row().Style(
					st.Size(20), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center),
					st.Opacity(0.72), st.GroupHover(st.Opacity(1)), st.When(selected, st.Opacity(1)),
					st.GroupPressed(st.Scale(0.92)), kit.Interactive(instant),
				).Children(func() { kit.Icon(p.icon, 18) })
				ui.Text(p.name()).Style(kit.Grow, st.SingleLine(true), kit.Font(kit.SizeSettings))
			})
			ui.Watch(selected, func(active, _ bool) {
				if active {
					row.ScrollIntoView(ui.ScrollIntoViewOptions{NearestContainer: true})
				}
			})
		}
	})
}
