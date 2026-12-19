// Package parts 是多个页面共用、又依赖桌面数据的控件。
package parts

import (
	"fmt"
	"net/url"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// ModelPicker 是按供应商分组、可搜索的模型选择面板。
type ModelPicker struct {
	Models  func() []desk.Model
	Current func() string
	Select  func(alias string)
	// Unset 不为空时在最前面多一项「不指定」，选中后回调空字符串。
	Unset string
	// OpenSettings 用于一个模型都没有时的引导，可以为空。
	OpenSettings func()
	// Collapsed 记住收起的供应商，由使用方持有。
	Collapsed *ui.Set[string]
}

type modelGroup struct {
	key, label, alias, host, icon, tone string
	models                              []desk.Model
}

func host(address string) string {
	if parsed, err := url.Parse(address); err == nil {
		return parsed.Host
	}
	return ""
}

func groupModels(models []desk.Model) []modelGroup {
	var groups []modelGroup
	at := map[string]int{}
	for _, model := range models {
		if model.ShowInPicker != nil && !*model.ShowInPicker {
			continue
		}
		key := model.ProviderType + ":" + model.Provider + ":" + model.BaseURL
		index, known := at[key]
		if !known {
			info := desk.ProviderOf(model.Provider, model.ProviderType, model.BaseURL)
			index = len(groups)
			at[key] = index
			groups = append(groups, modelGroup{key: key, label: info.Label, alias: model.Provider, host: info.Host, icon: info.IconID, tone: info.Tone})
		}
		groups[index].models = append(groups[index].models, model)
	}
	// 供应商没有自己的图标时，全组同一系列就用模型系列的图标。
	for i := range groups {
		if groups[i].icon != "" {
			continue
		}
		family := desk.ModelIconID(groups[i].models[0].Model)
		for _, model := range groups[i].models {
			if desk.ModelIconID(model.Model) != family {
				family = ""
			}
		}
		groups[i].icon = family
	}
	return groups
}

func filterModels(groups []modelGroup, query string) []modelGroup {
	if query == "" {
		return groups
	}
	var found []modelGroup
	for _, group := range groups {
		if strings.Contains(strings.ToLower(group.label+" "+group.alias), query) {
			found = append(found, group)
			continue
		}
		var models []desk.Model
		for _, model := range group.models {
			if strings.Contains(strings.ToLower(model.DisplayName+" "+model.Alias+" "+model.Model), query) {
				models = append(models, model)
			}
		}
		if len(models) > 0 {
			group.models = models
			found = append(found, group)
		}
	}
	return found
}

var pickerPanel = st.Of(
	st.Padding(0), st.Gap(0), st.MaxHeight(480), st.Direction(st.Vertical), st.Shadow(st.BoxShadow{Y: 12, Blur: 36, Color: kit.ShadowHeavy}),
	ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 120 * time.Millisecond, Ease: kit.EaseEmphasized}, Opacity: true, Pose: true, Flip: true}),
	st.Enter(st.Opacity(0), st.Scale(0.99)), st.Exit(st.Opacity(0), st.Scale(0.99)),
)

// Attach 把选择面板接到按钮上。
func (p ModelPicker) Attach(anchor ui.Element, open *ui.Signal[bool]) {
	kit.Popover(anchor, open, "选择模型", 344, ui.Placement{Side: ui.SideTop}, func(panel ui.Element) {
		panel.Style(pickerPanel)
		p.view(func() { open.Set(false) })
	})
}

func (p ModelPicker) view(dismiss func()) {
	query, list := ui.NewSignal(""), &kit.PickList{}
	search := func() string { return strings.ToLower(strings.TrimSpace(query.Get())) }
	groups := ui.NewMemoFunc(func() []modelGroup { return groupModels(p.Models()) }, nil)
	choose := func(alias string) {
		dismiss()
		p.Select(alias)
	}
	ui.Row().Style(st.MinHeight(kit.Scaled(42)), st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(0, 14), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle), st.TextColor(kit.Tertiary), st.FocusWithin(st.TextColor(kit.Secondary))).Children(func() {
		kit.Icon("search", 14)
		list.Input(query, "搜索模型", "搜索模型…", func() {
			found := ui.Untrack(func() []modelGroup { return filterModels(groups.Get(), search()) })
			current := ui.Untrack(p.Current)
			switch {
			case ui.Untrack(search) == "" && (current != "" || p.Unset != ""):
				choose(current)
			case len(found) > 0:
				choose(found[0].models[0].Alias)
			}
		})
	})
	scroll := ui.ScrollView().Role(ui.RoleMenu).Label("模型列表")
	list.Keys(scroll).Style(st.Width(st.Fill), st.Shrink(1), st.MinHeight(0), st.Padding(4, 6, 6, 6)).Children(func() {
		ui.Dynamic(func() {
			list.Reset()
			current, text := p.Current(), search()
			all := groups.Get()
			if p.Unset != "" {
				p.option(list, p.Unset, current == "", func() { choose("") }, nil)
			}
			labels := map[string]int{}
			for _, group := range all {
				labels[group.label]++
			}
			found := filterModels(all, text)
			for i, group := range found {
				note := group.host
				if labels[group.label] > 1 {
					note = group.alias
				}
				p.group(list, group, note, i > 0 || p.Unset != "", text != "", current, choose)
			}
			if len(found) == 0 {
				p.empty(len(all) == 0, dismiss)
			}
		})
	})
}

func (p ModelPicker) empty(nothing bool, dismiss func()) {
	ui.Column().Style(st.Width(st.Fill), st.Align(st.Center), st.Padding(24, 9), st.TextColor(kit.Tertiary), kit.Font(12)).Children(func() {
		if !nothing {
			ui.Text("没有匹配的模型")
			return
		}
		ui.Text("没有可用模型")
		if p.OpenSettings != nil {
			ui.ButtonBase().Label("前往配置模型供应商…").OnClick(func() { dismiss(); p.OpenSettings() }).Style(st.Padding(6, 8), st.Radius(8), st.TextColor(kit.Accent), st.Hover(st.Background(kit.Hover))).Children(func() { ui.Text("前往配置模型供应商…") })
		}
	})
}

func (p ModelPicker) group(list *kit.PickList, group modelGroup, note string, divided, searching bool, current string, choose func(string)) {
	open := searching || !p.Collapsed.Has(group.key)
	box := ui.Column().Role(ui.RoleGroup).Label(group.label).Style(st.Width(st.Fill), st.NoShrink(true))
	if divided {
		box.Style(st.MarginTop(4), st.PaddingTop(4), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle))
	}
	box.Children(func() {
		ui.ButtonBase().Label(group.label).Expanded(open).FocusRing(false).OnClick(func() {
			if !searching {
				p.Collapsed.Toggle(group.key)
			}
		}).Style(
			st.Position(st.Sticky), st.Top(0), st.Direction(st.Horizontal), st.Justify(st.Start), st.Width(st.Fill), st.MinHeight(kit.Scaled(28)), st.Align(st.Center), st.Gap(8), st.Padding(4, 8), st.Radius(8),
			st.Background(kit.Raised), st.TextColor(kit.Tertiary), kit.Font(12), st.FontWeight(st.Medium), st.Hover(st.TextColor(kit.Secondary)), kit.FocusRing, kit.Colors(kit.Quick),
		).Children(func() {
			ui.Row().Style(kit.Grow, st.Align(st.Center), st.Gap(6), st.TextColor(kit.Tertiary)).Children(func() {
				kit.ProviderIcon(group.icon, group.tone, 12).Style(st.Opacity(0.85))
				ui.Text(group.label).Style(st.SingleLine(true), st.MinWidth(0))
			})
			ui.Text(note).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(11), st.FontWeight(st.Regular))
			kit.Chevron90(func() bool { return open }, 12)
		})
		if !open {
			return
		}
		for _, model := range group.models {
			name := model.DisplayName
			if name == "" {
				name = model.Model
			}
			title := group.label + " · " + model.Model
			if model.DisplayName != "" && model.DisplayName != model.Model {
				title += " · " + model.DisplayName
			}
			p.option(list, name, model.Alias == current, func() { choose(model.Alias) }, func() { modelMeta(model, name) }).Tooltip(title)
		}
	})
}

func (p ModelPicker) option(list *kit.PickList, name string, selected bool, run, meta func()) ui.Element {
	weight := st.Regular
	if selected {
		weight = st.Medium
	}
	row := ui.ButtonBase().Role(ui.RoleMenuItemRadio).Label(name).Checked(selected).FocusRing(false).OnClick(run).Style(
		st.Direction(st.Horizontal), st.Justify(st.Start), st.Align(st.Start), st.Width(st.Fill), st.NoShrink(true), st.MinHeight(kit.Scaled(32)), st.Gap(6), st.Padding(6, 8), st.Radius(8), kit.Font(13), st.TextColor(kit.Text),
		st.Hover(st.Background(kit.Hover)), st.Focused(st.Background(kit.Hover)), st.Pressed(st.Scale(0.99)), kit.FocusRing, kit.Interactive(kit.Quick),
	).Children(func() {
		ui.Row().Style(st.Width(16), st.Height(kit.Scaled(20)), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center)).Children(func() {
			if selected {
				kit.Icon("check", 14)
			}
		})
		ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
			ui.Text(name).Style(st.SingleLine(true), st.MinWidth(0), st.FontWeight(weight), st.FixedLineHeight(kit.Scaled(20)))
			if meta != nil {
				meta()
			}
		})
	})
	list.Add(row)
	if selected {
		ui.Current().After(0, func() {
			if row.Valid() {
				row.ScrollIntoView(ui.ScrollIntoViewOptions{NearestContainer: true})
			}
		})
	}
	return row
}

// Capabilities 是模型能力的一组小图标。
type Capabilities struct {
	Vision, Tools, Reasoning bool
	ContextWindow            int
}

func CapabilitiesOf(model desk.Model) Capabilities {
	c := Capabilities{
		Vision: model.Capabilities.Vision, Tools: model.UsesTools() && (model.Capabilities.Tools == nil || *model.Capabilities.Tools),
		Reasoning: model.Capabilities.Reasoning || len(model.Efforts) > 0, ContextWindow: model.ContextWindow,
	}
	if model.ContextWindowIsFallback {
		c.ContextWindow = 0
	}
	return c
}

func (c Capabilities) empty() bool {
	return !c.Vision && !c.Tools && !c.Reasoning && c.ContextWindow == 0
}

func modelMeta(model desk.Model, name string) {
	c := CapabilitiesOf(model)
	if c.empty() && model.Model == name {
		return
	}
	ui.Row().Style(st.Width(st.Fill), st.MinWidth(0), st.Align(st.Center), st.Gap(8), st.TextColor(kit.Tertiary)).Children(func() {
		if !c.empty() {
			CapabilityBadges(c, 16, 10)
		}
		if model.Model != name {
			ui.Text(model.Model).Style(kit.Grow, st.SingleLine(true), st.TextAlign(st.End), st.Font(kit.MonoFont), kit.Font(11))
		}
	})
}

// CapabilityBadges 显示能力图标和上下文窗口，悬停说明含义。
func CapabilityBadges(c Capabilities, box, font float32) {
	gap := float32(4)
	if box < 18 {
		gap = 2
	}
	hover := st.Hover(st.TextColor(kit.Secondary), st.Background(kit.Soft))
	ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(gap), st.TextColor(kit.Tertiary)).Children(func() {
		for _, trait := range []struct {
			on                  bool
			icon, label, detail string
		}{
			{c.Vision, "eye", "图片输入", "可以直接读取图片"}, {c.Tools, "wrench", "工具调用", "可以调用工具与 MCP"}, {c.Reasoning, "brain-spark", "推理", "支持深度思考，可在输入框选择推理强度"},
		} {
			if trait.on {
				ui.Row().Role(ui.RoleImage).Label(trait.label).Tooltip(trait.label+" · "+trait.detail).Style(st.Size(box), st.Align(st.Center), st.Justify(st.Center), st.Radius(4), hover, kit.Colors(120*time.Millisecond)).Children(func() { kit.Icon(trait.icon, 12) })
			}
		}
		if c.ContextWindow > 0 {
			label := fmt.Sprintf("%dK", (c.ContextWindow+500)/1000)
			if c.ContextWindow >= 1e6 {
				label = fmt.Sprintf("%dM", (c.ContextWindow+500_000)/1_000_000)
			}
			ui.Text(label).Label("上下文窗口 "+label).Tooltip("上下文窗口 · "+Grouped(c.ContextWindow)+" token").Style(st.Padding(0, 2), st.Radius(4), st.TextAlign(st.End), st.FixedLineHeight(box), st.NoWrap(true), kit.Font(font), hover, kit.Colors(120*time.Millisecond))
		}
	})
}

// Grouped 给整数加上千分位。
func Grouped(n int) string {
	text := fmt.Sprint(n)
	for i := len(text) - 3; i > 0; i -= 3 {
		text = text[:i] + "," + text[i:]
	}
	return text
}
