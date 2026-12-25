package settings

import (
	"fmt"
	"slices"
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

// hit 是一条搜索结果，item 为空时指整个页面。
type hit struct {
	page page
	item setting
}

func (h hit) key() string { return h.page.tab + "/" + h.item.label }

func (h hit) name() string {
	if h.item.label != "" {
		return h.item.label
	}
	return h.page.name()
}

// where 说明这条结果在哪里，页面自身用它的简介。
func (h hit) where() string {
	if h.item.label != "" {
		return h.page.name()
	}
	return h.page.about
}

// found 是匹配当前搜索的页面和单项设置。各个词都要匹配，名称匹配的页面在前，只有简介或关键词匹配、又没有具体设置可列的页面在最后。
func (c *Center) found() []hit {
	words := strings.Fields(strings.ToLower(c.query.Get()))
	if len(words) == 0 {
		return nil
	}
	matches := func(text string) bool {
		text = strings.ToLower(text)
		return !slices.ContainsFunc(words, func(word string) bool { return !strings.Contains(text, word) })
	}
	touches := func(text string) bool {
		text = strings.ToLower(text)
		return slices.ContainsFunc(words, func(word string) bool { return strings.Contains(text, word) })
	}
	var named, items, related []hit
	for _, p := range pages {
		count := len(items)
		for _, item := range p.items {
			// 页面名称可以和设置一起输入，但至少有一个词要落在这项设置上。
			if own := item.label + " " + item.keywords; touches(own) && matches(own+" "+p.tab+" "+p.label) {
				items = append(items, hit{p, item})
			}
		}
		switch {
		case matches(p.tab + " " + p.label):
			named = append(named, hit{page: p})
		case len(items) == count && matches(p.tab+" "+p.label+" "+p.about+" "+p.keywords):
			related = append(related, hit{page: p})
		}
	}
	// 名称以输入开头的排在前面，其次是名称里含有输入的，只靠关键词匹配的放最后；同一档保持导航顺序。
	query := strings.Join(words, " ")
	rank := func(h hit) int {
		name := strings.ToLower(h.name())
		switch {
		case strings.HasPrefix(name, query):
			return 0
		case strings.Contains(name, query):
			return 1
		case touches(name):
			return 2
		}
		return 3
	}
	byRank := func(a, b hit) int { return rank(a) - rank(b) }
	slices.SortStableFunc(named, byRank)
	slices.SortStableFunc(items, byRank)
	return slices.Concat(named, items, related)
}

func (c *Center) searching() bool { return strings.TrimSpace(c.query.Get()) != "" }

// pick 打开一个搜索结果。单项设置滚动到眼前并短暂标出，页面则把焦点移到标题。
// 结果列表留着，可以接着看下一个；清空搜索框或按 Esc 回到分类。
func (c *Center) pick(to hit) {
	if i := slices.IndexFunc(ui.Untrack(c.found), func(h hit) bool { return h.key() == to.key() }); i >= 0 {
		c.chosen.Set(i)
	}
	c.picked.Set(to.key())
	arrive := func() {
		c.title.Focus()
		if to.item.label != "" {
			lit.Set(to.item.place())
		}
	}
	if to.page.tab == c.tab.Peek() {
		lit.Set("")
		arrive()
		return
	}
	c.chooseThen(to.page.tab, arrive)
}

func (c *Center) nav(width func() float32) {
	ui.Column().Style(st.Width(width), st.NoShrink(true), st.Height(st.Fill), st.Background(kit.Sidebar), st.BorderWidth(0, 1, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
		// macOS 的窗口按钮在这一行。
		ui.Row().DragWindow().Style(st.Width(st.Fill), st.Height(headerHeight), st.NoShrink(true), st.Align(st.Center), st.Padding(0, 20)).Children(func() {
			if !kit.Mac {
				ui.Text("设置").Style(st.TextColor(kit.Secondary), kit.Font(12), st.FontWeight(st.Semibold))
			}
		})
		c.searchField()
		ui.Show(c.searching, c.results, c.tabs)
	})
}

func (c *Center) searchField() {
	// 改了搜索词，原来打开的结果就不再标出。
	ui.Watch(c.query.Get, func(_, _ string) { c.picked.Set("") })
	ui.Row().Style(
		st.Height(kit.Scaled(28)), st.NoShrink(true), st.Align(st.Center), st.Gap(6), st.Margin(0, 10, 10, 10), st.Padding(0, 10), st.Radius(999), st.TextColor(kit.Tertiary),
		st.Background(kit.Fade(kit.Soft, 0.7)), st.Hover(st.Background(kit.Fade(kit.Soft, 0.85))), st.FocusWithin(st.Shadow(st.BoxShadow{Inset: true, Spread: 2, Color: kit.FieldFocusRing})), kit.Colors(fast),
	).Children(func() {
		kit.Icon("search", 13)
		c.search = ui.TextInputBase(c.query).Placeholder("搜索设置").OnChange(func() { c.chosen.Set(0) }).OnSubmit(func() {
			if matches := ui.Untrack(c.found); len(matches) > 0 {
				c.pick(matches[min(c.chosen.Peek(), len(matches)-1)])
			}
		})
		c.search.Label("搜索设置").FocusRing(false).Style(kit.Grow, kit.Font(12), st.TextColor(kit.Text), st.PlaceholderColor(kit.Tertiary)).OnKey(func(e ui.KeyEvent) bool {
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
				c.search.Focus()
			}).Style(st.MarginRight(-4), st.Radius(8))
		})
	})
}

func (c *Center) results() {
	ui.ScrollView().Role(ui.RoleNavigation).Label("设置搜索结果").Style(kit.Grow, st.Padding(0, 12, 20, 12)).Children(func() {
		hint := st.Of(st.Margin(0, 8, 12, 8), st.TextColor(kit.Tertiary), kit.Font(12), st.LineHeight(1.5))
		ui.Text(func() string {
			if count := len(c.found()); count > 0 {
				return fmt.Sprintf("%d 个结果", count)
			}
			return "没有找到相关设置"
		}).Role(ui.RoleStatus).Style(hint)
		ui.For(c.found, hit.key, func(h hit) {
			at := func() int { return slices.IndexFunc(c.found(), func(other hit) bool { return other.key() == h.key() }) }
			active := func() bool { return at() == min(c.chosen.Get(), len(c.found())-1) }
			opened := func() bool { return c.picked.Get() == h.key() }
			row := ui.ButtonBase().Label(h.name()).AccessSelected(opened).FocusRing(false).OnClick(func() { c.pick(h) }).OnHover(func(in bool) {
				if in {
					c.chosen.Set(ui.Untrack(at))
				}
			}).Style(st.Width(st.Fill), st.NoShrink(true), st.Padding(8, 12), st.Radius(8), st.Direction(st.Vertical), st.Gap(2), st.Align(st.Start), st.When(active, st.Background(kit.Hover)), st.Hover(st.Background(kit.Hover)),
				st.When(opened, st.Background(kit.SelectedTint), st.Hover(st.Background(kit.SelectedTint))), focusOutline).Children(func() {
				ui.Text(h.name()).Style(kit.Font(kit.SizeSettings), st.FontWeight(st.Medium))
				ui.Text(h.where()).Style(kit.Font(kit.SizeLabel), st.LineHeight(1.4), st.TextColor(kit.Tertiary), st.MaxLines(2))
			})
			ui.Watch(active, func(on, _ bool) {
				if on {
					row.ScrollIntoView(ui.ScrollIntoViewOptions{NearestContainer: true})
				}
			})
		})
		ui.Show(func() bool { return len(c.found()) == 0 }, func() { ui.Text("试试“字体”“模型”或“流式”。").Style(hint) })
	})
}

func (c *Center) tabs() {
	ui.ScrollView().Role(ui.RoleNavigation).Label("设置分类").Style(kit.Grow, st.Padding(2, 14, 14, 10), st.Gap(2)).Children(func() {
		for i, p := range pages {
			if p.group != "" {
				ui.Text(p.group).Role(ui.RoleHeading).Style(st.Padding(10, 10, 4, 10), st.When(i == 0, st.PaddingTop(0)), kit.Font(11), st.FontWeight(st.Semibold), st.TextColor(kit.Tertiary))
			}
			// 随改随存，只有没能保存的更改才标出来，免得每次保存时闪一下。
			edited := func() bool {
				return c.draft.stuck() && slices.ContainsFunc(c.draft.changes(), func(field string) bool { return slices.Contains(p.fields, field) })
			}
			selected := func() bool { return c.tab.Get() == p.tab }
			// 底色在行内过渡，跨行移动的背景会盖住途经的图标和文字。
			row := ui.ButtonBase().Group().Label(p.name()).AccessSelected(selected).FocusRing(false).OnClick(func() { c.choose(p.tab) }).Style(
				st.Width(st.Fill), st.MinHeight(kit.Scaled(34)), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Start), st.Gap(9), st.Padding(6, 10), st.Radius(8),
				st.TextColor(kit.Secondary), st.Hover(st.Background(kit.Fade(kit.Text, 0.05)), st.TextColor(kit.Text)),
				st.When(selected, st.Background(kit.SelectedTint), st.Hover(st.Background(kit.SelectedTint)), st.TextColor(kit.Text), st.FontWeight(st.Medium)),
				st.Pressed(st.Background(actionActive)), focusOutline, kit.Colors(instant),
			).Children(func() {
				ui.Row().Style(
					st.Size(20), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center),
					st.Opacity(0.72), st.GroupHover(st.Opacity(1)), st.When(selected, st.Opacity(1)),
					st.GroupPressed(st.Scale(0.92)), kit.Interactive(instant),
				).Children(func() { kit.Icon(p.icon, 18) })
				ui.Text(p.name()).Style(kit.Grow, st.SingleLine(true), kit.Font(kit.SizeSettings))
				ui.Show(edited, func() {
					ui.Box().Role(ui.RoleStatus).Label(p.name()+"有未保存的更改").Style(st.Size(6), st.NoShrink(true), st.Radius(999), st.Background(kit.Accent))
				})
			})
			ui.Watch(selected, func(active, _ bool) {
				if active {
					row.ScrollIntoView(ui.ScrollIntoViewOptions{NearestContainer: true})
				}
			})
		}
	})
}
