package settings

import (
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/parts"
)

// modelOption 是模型下拉框里的一项。
type modelOption struct {
	value, label, search, trailing string
	disabled                       bool
	traits                         *parts.Capabilities
}

type modelGroup struct {
	key, label, tone, icon string
	options                []modelOption
}

// modelGroups 按供应商连接归类可用模型。
func modelGroups(models []desk.Model, connections []any) []modelGroup {
	icons := map[string]string{}
	for _, connection := range connections {
		icons[str(connection, "providerAlias")] = str(connection, "icon")
	}
	var groups []modelGroup
	at := map[string]int{}
	for _, model := range models {
		if !model.Available || model.ShowInPicker != nil && !*model.ShowInPicker {
			continue
		}
		key := model.ProviderType + ":" + model.Provider + ":" + model.BaseURL
		index, known := at[key]
		if !known {
			info := desk.ProviderOf(model.Provider, model.ProviderType, model.BaseURL)
			index, at[key] = len(groups), len(groups)
			groups = append(groups, modelGroup{key: key, label: info.Label, tone: info.Tone, icon: info.IconFor(icons[model.Provider])})
		}
		traits := parts.CapabilitiesOf(model)
		groups[index].options = append(groups[index].options, modelOption{value: model.Alias, label: model.Model, search: model.DisplayName, traits: &traits})
	}
	return groups
}

// modelPicker 是设置里的模型下拉框。
type modelPicker struct {
	label, placeholder string
	groups             func() []modelGroup
	value              func() string
	set                func(string)
	disabled           func() bool
	// inherit 不为空时在最前面多一项「跟随默认」，选中后写出空值；detail 是此时实际生效的模型。
	inherit string
	detail  func() string
	// resolved 是没有明确选择时实际生效的取值，hint 显示在名称后面。
	resolved, hint func() string
	opened         func()
}

func providerMark(icon, tone string, box, size float32) {
	ui.Row().Style(st.Size(box), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Secondary)).Children(func() {
		if tone == "local" {
			kit.Icon("database", size-2)
			return
		}
		kit.ProviderIcon(icon, tone, size)
	})
}

var modelName = st.Of(st.SingleLine(true), st.MinWidth(0), st.Font(kit.MonoFont), kit.Font(13))

func (p modelPicker) view() ui.Element {
	if p.disabled == nil {
		p.disabled = never
	}
	if p.detail == nil {
		p.detail = fixed("")
	}
	if p.resolved == nil {
		p.resolved = fixed("")
	}
	type shown struct{ name, hint, icon, tone, title string }
	current := func() shown {
		effective := p.value()
		if effective == "" {
			effective = p.resolved()
		}
		s := shown{name: p.value(), tone: "model"}
		for _, group := range p.groups() {
			for _, item := range group.options {
				if item.value == effective && effective != "" {
					s = shown{name: item.label, icon: group.icon, tone: group.tone, title: group.label + " · " + item.label}
				}
			}
		}
		if s.name == "" {
			s.name = p.detail()
		}
		if p.hint != nil && p.hint() != "" {
			s.hint = p.hint()
		} else if p.value() == "" && p.detail() != "" {
			s.hint = p.inherit
		}
		return s
	}
	open := ui.NewSignal(false)
	trigger := ui.ButtonBase().Role(ui.RoleComboBox).Label(p.label).Value(func() string { return current().name }).Expanded(open).Disabled(p.disabled).FocusRing(false).Style(
		st.Direction(st.Horizontal), st.Width(st.Fill), st.MinHeight(func() float32 { return max(32, 32*kit.Scale()) }), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Padding(5, 10, 5, 9), st.Radius(8),
		st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Surface), st.TextColor(kit.Text), st.Hover(st.BorderColor(kit.Border)), st.When(open, st.BorderColor(kit.Border)), st.Disabled(st.Opacity(0.55)), st.FocusVisible(fieldRing), colors(fast),
	)
	show := func() {
		if p.opened != nil && !open.Peek() {
			p.opened()
		}
		open.Set(!open.Peek())
	}
	trigger.OnClick(show).OnKey(func(e ui.KeyEvent) bool {
		if open.Peek() || e.Key != ui.KeyDown && e.Key != ui.KeyUp {
			return false
		}
		show()
		return true
	}).Children(func() {
		ui.DynamicOn(current, func(s shown) {
			if s.name == "" {
				ui.Text(p.placeholder).Style(kit.Grow, st.SingleLine(true), st.TextColor(kit.Tertiary))
			} else {
				providerMark(s.icon, s.tone, 18, 16)
				ui.Row().Style(kit.Grow, st.Align(st.Center), st.Gap(6)).Children(func() {
					ui.Text(s.name).Style(modelName)
					ui.Text(s.hint).Style(st.NoShrink(true), kit.Font(11), st.TextColor(kit.Tertiary))
				})
			}
		})
		kit.Icon("chevron", 14).Style(st.TextColor(kit.Tertiary))
	})
	kit.Popover(trigger, open, p.label, 280, ui.Placement{Offset: 4, MatchWidth: true}, func(panel ui.Element) {
		panel.Style(body, st.Width(max(280, trigger.Bounds().W)), st.Padding(0), st.Radius(8), st.MaxHeight(420), st.Shadow(st.BoxShadow{Y: 12, Blur: 36, Color: kit.ShadowHeavy}))
		p.panel(func() { open.Set(false) })
	})
	return trigger
}

func (p modelPicker) panel(dismiss func()) {
	query, keys := ui.NewSignal(""), &kit.PickList{}
	choose := func(value string) func() {
		return func() {
			dismiss()
			p.set(value)
		}
	}
	found := func() []modelGroup {
		text := strings.ToLower(strings.TrimSpace(query.Get()))
		var groups []modelGroup
		for _, group := range p.groups() {
			var options []modelOption
			for _, item := range group.options {
				if strings.Contains(strings.ToLower(group.label+" "+item.label+" "+item.value+" "+item.search+" "+item.trailing), text) {
					options = append(options, item)
				}
			}
			if len(options) > 0 {
				group.options = options
				groups = append(groups, group)
			}
		}
		return groups
	}
	ui.Row().Style(st.MinHeight(px(38)), st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(0, 12), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle), st.TextColor(kit.Secondary)).Children(func() {
		kit.Icon("search", 14)
		keys.Input(query, "搜索模型或服务商", "搜索模型…", func() {
			groups, current := ui.Untrack(found), ui.Untrack(p.value)
			switch {
			case strings.TrimSpace(query.Peek()) == "" && (current != "" || p.inherit != ""):
				choose(current)()
			case len(groups) > 0 && !groups[0].options[0].disabled:
				choose(groups[0].options[0].value)()
			}
		})
	})
	row := func(selected, disabled bool, name string, run func()) ui.Element {
		item := ui.ButtonBase().Role(ui.RoleMenuItemRadio).Label(name).Checked(selected).Disabled(disabled).FocusRing(false).OnClick(run).Style(
			st.Direction(st.Horizontal), st.Width(st.Fill), st.NoShrink(true), st.MinHeight(px(36)), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Padding(6, 8), st.Radius(4), st.TextColor(kit.Text),
			st.When(selected, st.Background(kit.Selected)), st.Hover(st.Background(kit.Hover)), st.Focused(st.Background(kit.Hover)), st.Disabled(st.Opacity(0.5)),
		)
		keys.Add(item)
		return item
	}
	mark := func(icon string) {
		ui.Row().Style(st.Size(16), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center)).Children(func() {
			if icon != "" {
				kit.Icon(icon, 14)
			}
		})
	}
	keys.Keys(ui.ScrollView().Role(ui.RoleMenu).Label(p.label)).Style(st.Width(st.Fill), st.Shrink(1), st.MinHeight(0), st.Padding(4)).Children(func() {
		ui.Dynamic(func() {
			keys.Reset()
			value, groups := p.value(), found()
			if p.inherit != "" {
				icon := "close"
				if value == "" {
					icon = "check"
				}
				row(value == "", false, p.inherit, choose("")).Style(st.TextColor(kit.Secondary)).Children(func() {
					mark(icon)
					ui.Text(p.inherit)
				})
			}
			for i, group := range groups {
				box := ui.Column().Role(ui.RoleGroup).Label(group.label).Style(st.Width(st.Fill), st.NoShrink(true))
				if i > 0 || p.inherit != "" {
					box.Style(st.MarginTop(4), st.PaddingTop(2), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle))
				}
				box.Children(func() {
					ui.Row().Style(st.Width(st.Fill), st.MinHeight(px(30)), st.Align(st.Center), st.Gap(6), st.Padding(4, 8), st.TextColor(kit.Tertiary)).Children(func() {
						providerMark(group.icon, group.tone, 14, 12)
						ui.Text(group.label).Style(kit.Grow, st.SingleLine(true), kit.Font(12), st.FontWeight(st.Medium))
					})
					for _, item := range group.options {
						selected := item.value == value
						row(selected, item.disabled, item.label, choose(item.value)).Children(func() {
							if selected {
								mark("check")
							} else {
								mark("")
							}
							ui.Text(item.label).Style(kit.Grow, modelName)
							if item.traits != nil {
								parts.CapabilityBadges(*item.traits, 18, 10.5)
							}
							trailing := item.trailing
							if trailing == "" && item.disabled {
								trailing = "未配置"
							}
							if trailing != "" {
								ui.Text(trailing).Style(st.NoShrink(true), kit.Font(11), st.TextColor(kit.Tertiary))
							}
						})
					}
				})
			}
			if len(groups) == 0 {
				kit.PickEmpty("没有匹配的模型").Role(ui.RoleStatus)
			}
		})
	})
}
