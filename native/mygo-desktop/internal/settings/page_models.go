package settings

import (
	"cmp"
	"slices"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

var (
	rowName   = st.Of(kit.Font(kit.SizeSmall), st.FontWeight(st.Semibold))
	tiny      = st.Of(kit.Font(kit.SizeCaption), st.LineHeight(1.45), st.TextColor(kit.Tertiary))
	hint      = st.Of(kit.Font(kit.SizeCaption), st.LineHeight(1.5), st.TextColor(kit.Tertiary))
	warnHint  = st.Of(st.Align(st.Center), st.Gap(5), st.TextColor(kit.Amber), kit.Font(kit.SizeCaption))
	fieldFont = kit.Font(kit.SizeBody)
	panelCard = st.Of(st.Width(st.Fill), st.NoShrink(true), st.Padding(16), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.Border))
)

func (c *Center) modelsPage() {
	p, narrow := c.newProviders(), c.narrower(720)
	listWidth := func() float32 {
		if narrow() {
			return 180
		}
		return 224
	}
	gap := st.Of(st.Gap(20), st.When(narrow, st.Gap(12)))
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(20)).Children(func() {
		searchBox("搜索服务商", "搜索服务商", p.query).Style(st.Width(listWidth))
		iconButton("add", "添加自定义服务商", primary, func() {
			c.settle(func() { p.creating.Set(true) })
		})
	})
	ui.Row().Style(st.Width(st.Fill), kit.Grow, st.Basis(0), st.MinHeight(0), st.Align(st.Stretch), gap, st.MarginTop(-4)).Children(func() {
		ui.Column().Role(ui.RoleGroup).Label("服务商列表").Style(st.Width(listWidth), st.NoShrink(true), st.Radius(12), st.Background(kit.Raised)).Children(p.list)
		type pane struct{ key, kind string }
		ui.DynamicOn(func() pane { e := p.current(); return pane{e.key, e.panel()} }, func(now pane) {
			ui.ScrollView().Role(ui.RoleGroup).Label("服务商配置").Style(kit.Grow, st.MinWidth(0), st.Padding(0, 10, 0, 0), st.Gap(12)).Children(func() {
				p.notice(now.key)
				ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Padding(px(20)), st.When(narrow, st.Padding(16)), st.Gap(px(12)), st.Radius(12), st.Background(kit.Raised)).Children(func() {
					switch now.kind {
					case "acp":
						p.acpPanel()
					case "login":
						p.loginPanel(narrow)
					case "connected":
						p.connectedPanel(narrow)
					case "enable":
						p.enablePanel()
					}
				})
			})
		})
	})
	ui.Show(p.creating.Get, p.createDialog)
	ui.DynamicOn(p.options.Get, func(alias string) {
		if alias != "" {
			p.optionsDialog(alias)
		}
	})
}

// panel 是右侧显示的内容种类。
func (e providerEntry) panel() string {
	switch {
	case e.key == "":
		return ""
	case e.item.Mode == "acp" || str(e.connection(), "providerType") == "acp":
		return "acp"
	case e.item.Mode == "login" || e.oauth():
		return "login"
	case e.group != nil:
		return "connected"
	case e.item.BaseURL != "":
		return "enable"
	}
	return ""
}

func (p *providers) notice(key string) {
	ui.Show(func() bool { return p.notices.Get()[key] != "" }, func() {
		ui.Row().Role(ui.RoleStatus).Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Start), st.Gap(8), st.Padding(10, 12), st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.Border), st.TextColor(kit.Secondary)).Children(func() {
			ui.Text(func() string { return p.notices.Get()[key] }).Selectable().Style(kit.Grow, st.LineHeight(1.5))
			kit.FilledIconButton("close", 24, 14, "关闭提示", func() { with(p.notices, key, "") }).Style(st.Radius(999), st.Margin(-2, -4, -2, 0))
		})
	})
}

func (p *providers) list() {
	found := func() []providerEntry {
		text := strings.ToLower(strings.TrimSpace(p.query.Get()))
		var entries []providerEntry
		for _, e := range p.entries.Get() {
			if strings.Contains(strings.ToLower(e.item.Label+" "+e.item.Description), text) {
				entries = append(entries, e)
			}
		}
		return entries
	}
	type summary struct{ label, badge, icon, tone, dot, state string }
	ui.ScrollView().Role(ui.RoleTabList).Label("服务商").FocusGroup(ui.Vertical).Style(st.Width(st.Fill), kit.Grow, st.Padding(6), st.Gap(2)).Children(func() {
		ui.For(found, func(e providerEntry) string { return e.key }, func(row providerEntry) {
			info := func() summary {
				e := row
				if i := slices.IndexFunc(p.entries.Get(), func(e providerEntry) bool { return e.key == row.key }); i >= 0 {
					e = p.entries.Get()[i]
				}
				s := summary{label: e.item.Label, badge: e.item.Badge, icon: e.iconID, tone: e.item.IconTone, state: "未配置"}
				if e.group != nil {
					s.state = "已停用"
				}
				if e.group != nil && e.group.enabled {
					s.dot, s.state = "ok", "已启用"
					if state := healthOf(e.group.connection); state.label != "" {
						s.dot, s.state = state.tone, state.label
					}
				}
				return s
			}
			selected := func() bool { return p.current().key == row.key }
			ui.ButtonBase().Role(ui.RoleTab).Label(func() string { return info().label }).Selected(selected).FocusRing(false).OnClick(func() { p.selectEntry(row.key) }).Style(
				st.Direction(st.Horizontal), st.Width(st.Fill), st.NoShrink(true), st.MinHeight(40), st.Align(st.Center), st.Justify(st.Start), st.Gap(10), st.Padding(4, 10), st.Radius(8), st.TextColor(kit.Text),
				st.Hover(st.Background(kit.Fade(kit.Text, 0.05))), chosenLook(kit.Fade(kit.Text, 0.09), kit.Text), focusOutline, colors(fast),
			).Children(func() {
				ui.DynamicOn(info, func(s summary) {
					ui.Row().Style(st.Size(32), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(8), st.Background(kit.Soft), st.Shadow(st.BoxShadow{Inset: true, Spread: 1, Color: kit.ShadowSoft})).Children(func() { kit.ProviderIcon(s.icon, s.tone, 20) })
					ui.Text(s.label).Style(kit.Grow, rowName, st.SingleLine(true))
					if s.badge != "" {
						ui.Row().Style(st.NoShrink(true), st.Padding(2, 6), st.Radius(8), st.Background(kit.Hover)).Children(func() {
							ui.Text(s.badge).Style(kit.Font(kit.SizeMicro), st.LineHeight(1.5), st.TextColor(kit.Tertiary))
						})
					}
					dot := map[string]st.Color{"ok": kit.Green, "warn": kit.Amber, "error": kit.Red, "": kit.Fade(kit.Tertiary, 0.38)}[s.dot]
					ui.Box().Role(ui.RoleImage).Label(s.state).Tooltip(s.state).Style(st.Size(9), st.NoShrink(true), st.Radius(999), st.Background(dot))
				})
			})
		})
		ui.Show(func() bool { return len(found()) == 0 }, func() {
			ui.Text("没有匹配的服务商").Role(ui.RoleStatus).Style(st.Width(st.Fill), st.Padding(18, 10), st.TextAlign(st.Center), kit.Font(10.5), st.TextColor(kit.Tertiary))
		})
	})
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Start), st.Gap(6), st.Padding(9, 12), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Fade(kit.Border, 0.6)), st.TextColor(kit.Tertiary)).Children(func() {
		kit.Icon("info", 14).Style(st.MarginTop(1))
		ui.Text("找不到想要的服务商？点右上角「添加自定义服务商」接入任意 OpenAI 兼容端点。").Style(kit.Grow, tiny)
	})
}

// head 是配置面板的标题，actions 在右侧。
func (p *providers) head(status func() (label, tone string), narrow func() bool, actions func()) {
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Start), st.Gap(14), st.When(narrow, st.Wrap(true), st.Gap(10))).Children(func() {
		ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(5), st.When(narrow, st.Basis(160))).Children(func() {
			type title struct{ name, badge, label, tone string }
			ui.DynamicOn(func() title {
				e := p.current()
				label, tone := status()
				return title{e.item.Label, e.item.Badge, label, tone}
			}, func(t title) {
				ui.Row().Role(ui.RoleHeading).Label(t.name).Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(7)).Children(func() {
					ui.Text(t.name).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(16), st.FontWeight(st.Semibold))
					if t.badge != "" {
						ui.Row().Style(st.NoShrink(true), st.Height(17), st.Align(st.Center), st.Padding(0, 7), st.Radius(999), st.BorderWidth(1), st.BorderColor(kit.Border)).Children(func() {
							ui.Text(t.badge).Style(kit.Font(kit.SizeMicro), st.FontWeight(st.Semibold), st.TextColor(kit.Tertiary))
						})
					}
					if t.label != "" {
						pill(t.label, t.tone)
					}
				})
			})
			ui.Text(func() string { return p.current().item.Description }).Selectable().Style(st.Width(st.Fill), kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Tertiary))
		})
		ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(8)).Children(actions)
	})
}

// master 启用或停用整个服务商。
func (p *providers) master() {
	saving, failed := ui.NewSignal(false), ui.NewSignal(false)
	on := func() bool { e := p.current(); return e.group != nil && e.group.enabled }
	ui.Column().Style(st.NoShrink(true), st.Align(st.End), st.Gap(8)).Children(func() {
		toggle(func() string {
			if on() {
				return "停用整个服务商"
			}
			return "启用整个服务商"
		}, on, func(next bool) {
			saving.Set(true)
			failed.Set(false)
			p.patch(doc{"alias": p.peek().alias(), "enabled": next}, func(committed bool, _ error) {
				saving.Set(false)
				failed.Set(!committed)
			})
		}, saving.Get)
		ui.Show(failed.Get, func() {
			ui.Text("服务商状态未保存，请重试").Role(ui.RoleAlert).Style(st.MaxWidth(160), kit.Font(10), st.LineHeight(1.5), st.TextColor(kit.Red))
		})
	})
}

func (p *providers) state() testState {
	if state := p.tests.Get(); state.alias == p.current().alias() {
		return state
	}
	return testState{}
}

// testButton 测试连接，多个模型时先选择一个。
func (p *providers) testButton() {
	models := func() []any {
		if e := p.current(); e.group != nil {
			return e.group.models
		}
		return nil
	}
	many := func() bool { return len(models()) > 1 }
	off := func() bool { e := p.current(); return e.group == nil || !e.group.enabled }
	open := ui.NewSignal(false)
	trigger := ui.ButtonBase().Label("测试连接").FocusRing(false).Busy(func() bool { return p.state().running }).Disabled(func() bool { return off() || p.state().running || len(models()) == 0 }).Tooltip(func() string {
		switch {
		case off():
			return "请先启用服务商，再测试模型请求"
		case len(models()) == 0:
			return "先获取或添加模型，再测试模型请求"
		}
		return "测试模型请求"
	}).Style(buttonStyle(secondary)).OnClick(func() {
		if current := ui.Untrack(models); len(current) == 1 {
			p.test(current[0])
		} else {
			open.Set(!open.Peek())
		}
	})
	trigger.Children(func() {
		type look struct{ running, done, ok bool }
		ui.DynamicOn(func() look { s := p.state(); return look{s.running, s.result != nil, yes(s.result, "ok")} }, func(l look) {
			switch {
			case l.running:
				spinner(16)
			case l.ok:
				kit.Icon("circle-check", 16).Style(st.TextColor(kit.Green))
			case l.done:
				kit.Icon("circle-close", 16).Style(st.TextColor(kit.Red))
			default:
				kit.Icon("flask", 16)
			}
		})
		ui.Text("测试").Style(buttonText)
		ui.Show(many, func() { kit.Icon("chevron", 16).Style(st.TextColor(kit.Tertiary)) })
	})
	kit.Popover(trigger, open, "选择要测试的模型", 264, ui.Placement{Offset: 4, Align: st.End}, func(panel ui.Element) {
		panel.Style(body, st.Padding(0), st.BorderColor(kit.BorderStrong), st.Shadow(st.BoxShadow{Y: 10, Blur: 28, Color: kit.ShadowHeavy}))
		query, keys := ui.NewSignal(""), &kit.PickList{}
		ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(6), st.Padding(7, 10), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Fade(kit.Border, 0.6)), st.TextColor(kit.Tertiary)).Children(func() {
			kit.Icon("search", 12)
			keys.Input(query, "搜索要测试的模型", "搜索模型…", func() {}).Style(kit.Font(10.5))
		})
		keys.Keys(ui.ScrollView().Role(ui.RoleMenu).Label("模型")).Style(st.Width(st.Fill), st.MaxHeight(240), st.Padding(4)).Children(func() {
			ui.Dynamic(func() {
				keys.Reset()
				text, shown := strings.ToLower(strings.TrimSpace(query.Get())), 0
				for _, model := range models() {
					name, id := str(model, "displayName"), str(model, "model")
					if !strings.Contains(strings.ToLower(name+" "+id), text) {
						continue
					}
					shown++
					keys.Add(ui.ButtonBase().Role(ui.RoleMenuItem).Label(name).FocusRing(false).OnClick(func() { open.Set(false); p.test(model) }).Style(
						st.Width(st.Fill), st.NoShrink(true), st.Align(st.Start), st.Gap(1), st.Padding(7, 8), st.Radius(8), st.Hover(st.Background(kit.Hover)), st.Focused(st.Background(kit.Hover)),
					).Children(func() {
						ui.Text(name).Style(st.SingleLine(true), st.MaxWidth(st.Percent(100)), kit.Font(10.5))
						ui.Text(id).Style(st.SingleLine(true), st.MaxWidth(st.Percent(100)), kit.Font(kit.SizeCaption), st.TextColor(kit.Tertiary))
					}))
				}
				if shown == 0 {
					kit.PickEmpty("未找到模型").Style(kit.Font(kit.SizeCaption))
				}
			})
		})
	})
}

func (p *providers) testResult() {
	ui.Show(func() bool { return p.state().result != nil }, func() {
		ui.Text(func() string {
			result := p.state().result
			switch latency, timed := result["latencyMs"].(float64); {
			case !yes(result, "ok"):
				return "连接测试失败：" + cmp.Or(cleaned(str(result, "message")), "未知错误")
			case timed:
				return "连接成功（" + formatNumber(latency) + " ms）"
			}
			return "连接成功"
		}).Role(ui.RoleStatus).Selectable().Style(st.Width(st.Fill), kit.Font(10.5), st.LineHeight(1.4), st.TextColor(func() st.Color {
			if yes(p.state().result, "ok") {
				return kit.Green
			}
			return kit.Red
		}))
	})
}

func (p *providers) enablePanel() {
	e := p.peek()
	p.head(func() (string, string) { return "", "" }, never, func() {})
	ui.Column().Style(panelCard, st.Background(kit.Soft), st.Align(st.Start), st.Gap(8)).Children(func() {
		about := "该服务无需密钥。"
		if e.item.RequiresAPIKey {
			about = "正式使用前需要在下方粘贴 API Key。"
		}
		ui.Text("启用 "+e.item.Label).Style(kit.Font(kit.SizeBody), st.FontWeight(st.Semibold))
		ui.Text(about).Style(kit.Font(10.5), st.LineHeight(1.5), st.TextColor(kit.Tertiary))
		button("启用服务商", primary, func() { p.enable(e) }).Busy(p.saving).Disabled(p.saving).Style(st.MarginTop(2))
		if e.item.APIKeyURL != "" {
			p.c.link("获取密钥", e.item.APIKeyURL)
		}
	})
}

// labeled 是上方带名称的一项输入，extra 在名称右侧。
func labeled(label string, extra, control func()) {
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(6)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
			ui.Text(label).Style(kit.Font(13), st.FontWeight(st.Medium), st.LineHeight(1.4))
			if extra != nil {
				extra()
			}
		})
		control()
	})
}

// secretField 是密钥输入框；reveal 不为空时，首次显示会读取已保存的密钥。
func secretField(label string, text *ui.Signal[string], placeholder func() string, disabled func() bool, setup func(*ui.TextInputElement), reveal func(done func(string, error))) {
	shown := ui.NewSignal(false)
	loading := ui.NewSignal(false)
	ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6)).Children(func() {
		field := ui.TextInputBase(text).Placeholder(placeholder).Password(func() bool { return !shown.Get() })
		if setup != nil {
			setup(field)
		}
		field.Label(label).FocusRing(false).Disabled(func() bool { return disabled() || loading.Get() }).Style(fieldBase, fieldFont, kit.Grow, st.PlaceholderColor(kit.Tertiary), st.Focused(fieldRing))
		name := func() string {
			if shown.Get() {
				return "隐藏密钥"
			}
			return "显示密钥"
		}
		ui.ButtonBase().Label(name).Tooltip(name).FocusRing(false).Disabled(func() bool { return disabled() || loading.Get() }).OnClick(func() {
			if shown.Peek() {
				shown.Set(false)
				return
			}
			if reveal == nil || text.Peek() != "" {
				shown.Set(true)
				return
			}
			loading.Set(true)
			reveal(func(value string, err error) {
				loading.Set(false)
				if err != nil {
					return
				}
				text.Set(value)
				shown.Set(true)
			})
		}).Style(
			st.Size(28), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(999), st.TextColor(kit.Secondary), st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), focusOutline, colors(fast),
		).Children(func() {
			kit.IconOf(func() string {
				if shown.Get() {
					return "eye-off"
				}
				return "eye"
			}, 16)
		})
	})
}

func (p *providers) connectedPanel(narrow func() bool) {
	e := p.peek()
	edit := p.newEditor(e)
	custom := func() bool { return p.current().custom() }
	p.head(func() (string, string) {
		now := p.current()
		if now.group == nil || !now.group.enabled {
			return "已停用", ""
		}
		if state := healthOf(now.group.connection); state.label != "" {
			return state.label, state.tone
		}
		return "已启用", "ok"
	}, narrow, func() {
		ui.Show(custom, func() {
			kit.FilledIconButton("trash", 28, 16, "删除连接", p.remove).Disabled(p.saving).Style(st.Radius(999), st.Hover(st.TextColor(kit.Red), st.Background(kit.RedBg)))
		})
		p.testButton()
		p.master()
	})
	p.testResult()
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(18)).Children(func() {
		if e.item.IconID == "" {
			labeled("图标", nil, func() {
				icon := ui.NewSignal(str(e.connection(), "icon"))
				ui.Watch(func() string { return str(p.current().connection(), "icon") }, func(next, _ string) { icon.Set(next) })
				iconPicker(icon.Get, func(next string) {
					before, value := icon.Peek(), any(next)
					if next == "" {
						value = desk.Null
					}
					icon.Set(next)
					p.patch(doc{"alias": e.alias(), "icon": value}, func(committed bool, err error) {
						p.fail(e.key, err)
						if !committed && icon.Peek() == next {
							icon.Set(before)
						}
					})
				}, never)
				ui.Text("为该服务商选择品牌图标。").Style(hint)
			})
		}
		if e.item.Mode == "api" {
			ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(8)).Children(func() {
				ui.Text("API 端点").Role(ui.RoleHeading).Style(kit.Font(kit.SizeSmall), st.FontWeight(st.Medium), st.LineHeight(1.43))
				ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(16)).Children(func() {
					labeled("服务地址", nil, func() { p.addressField(edit, custom) })
					labeled("API 格式", nil, func() { p.formatField(e, custom) })
				})
			})
		}
		labeled("API Key", func() {
			if e.item.APIKeyURL != "" {
				p.c.link("获取密钥", e.item.APIKeyURL)
			}
		}, func() {
			secretField("API Key", edit.key.text, func() string {
				switch connection := p.current().connection(); {
				case yes(connection, "hasCredential"):
					return "••••••••"
				case at(connection, "requiresApiKey") == false:
					return "可选"
				}
				return "粘贴 API Key，自动保存"
			}, never, func(field *ui.TextInputElement) {
				field.OnChange(edit.typedKey).OnSubmit(func() { edit.key.commit(nil) }).OnFocus(func(in bool) {
					if !in {
						edit.leaveKey()
					}
				})
			}, func(done func(string, error)) {
				p.c.Client.Invoke(func(value string, err error) {
					if err != nil {
						p.c.Fail(err)
					}
					done(value, err)
				}, "readModelApiKey", p.c.draft.project, edit.alias)
			})
			ui.Show(func() bool { return edit.keyState.Get() != "" }, func() {
				states := map[string]struct {
					text  string
					color st.Color
				}{"saving": {"正在保存密钥…", kit.Tertiary}, "saved": {"密钥已保存", kit.Green}, "error": {"密钥保存失败，请重试", kit.Red}}
				ui.Text(func() string { return states[edit.keyState.Get()].text }).Role(ui.RoleStatus).Style(hint, st.TextColor(func() st.Color {
					if state, ok := states[edit.keyState.Get()]; ok {
						return state.color
					}
					return kit.Tertiary
				}))
			})
		})
	})
	p.modelsSection()
	ui.Show(func() bool { return !custom() }, func() {
		ui.Row().Style(panelCard, st.BorderColor(kit.Mix(kit.Red, kit.Border, 0.26)), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
			ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
				ui.Text("删除连接").Style(kit.Font(kit.SizeSmall), st.FontWeight(st.Bold))
				ui.Text("删除此连接的全部模型与本地凭据引用，无法撤销。").Style(tiny)
			})
			button("删除", danger, p.remove).Label("删除连接").Disabled(p.saving)
		})
	})
}

func (p *providers) addressField(edit *connectionEditor, custom func() bool) {
	field := input("服务地址", "https://api.example.com/v1", edit.url.text).OnChange(edit.typedURL).OnSubmit(func() { edit.url.commit(nil) })
	field.OnFocus(func(in bool) {
		if !in {
			edit.url.commit(nil)
		}
	}).Style(fieldFont)
	doubtful := func() bool {
		address := strings.TrimSpace(edit.url.text.Get())
		return versionless(address) && address != p.current().baseURL()
	}
	ui.Show(doubtful, func() {
		ui.Row().Style(warnHint).Children(func() {
			kit.Icon("info", 12)
			ui.Text("部分服务商要求地址以版本路径结尾（如 /v1），请求失败时可尝试追加。").Style(kit.Grow)
		})
	}, func() {
		ui.Show(custom, func() { ui.Text("填写网关的完整地址。").Style(hint) })
	})
}

func (p *providers) formatField(e providerEntry, custom func() bool) {
	saved := func() string {
		now := p.current()
		switch backend := str(now.connection(), "apiBackend"); {
		case backend != "":
			return formatOf(str(now.connection(), "protocol"), backend)
		case custom():
			return recommendedFormat(now.item.Type, now.protocol())
		}
		return "auto"
	}
	// 写入期间先显示新的选择，失败时回到已保存的格式。
	pending := ui.NewSignal("")
	choose("API 格式", func() []option {
		var options []option
		if !custom() {
			options = append(options, option{"auto", "自动（厂商推荐）"})
		}
		return append(options, p.current().formats()...)
	}, func() string { return cmp.Or(pending.Get(), saved()) }, func(next string) {
		if next == ui.Untrack(saved) {
			return
		}
		pending.Set(next)
		p.c.draft.saveModels(func(doc) doc {
			return doc{"upserts": []any{}, "removeAliases": []any{}, "providerApiFormats": doc{e.alias(): next}}
		}, func(_ doc, err error) {
			p.fail(e.key, err)
			if pending.Peek() == next {
				pending.Set("")
			}
		})
	}, nil).Style(st.Width(st.Fill), kit.Font(kit.SizeSmall))
	ui.Text("模型默认跟随连接，单个模型可在模型选项中覆盖。").Style(hint)
}

// versionless 表示地址看起来缺少版本路径。
func versionless(address string) bool {
	if !validURL(address) {
		return false
	}
	path := address[strings.Index(address, "//")+2:]
	if i := strings.IndexByte(path, '/'); i >= 0 {
		path = path[i:]
	} else {
		path = ""
	}
	segments := strings.FieldsFunc(path, func(r rune) bool { return r == '/' })
	return len(segments) == 0 || len(segments) == 1 && !versioned.MatchString(segments[0])
}
