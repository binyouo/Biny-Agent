package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

var fontFamilies = []option{{"system", "系统默认"}, {"PingFang SC", "苹方"}, {"Hiragino Sans GB", "冬青黑体"}, {"Noto Sans SC", "思源黑体"}, {"Songti SC", "宋体"}, {"Kaiti SC", "楷体"}, {"Yuanti SC", "圆体"}}

func (c *Center) general() {
	d := c.draft
	ui.Show(func() bool { return d.snapshot.Get() == nil && d.loadError.Get() != "" }, func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
			ui.Text(d.loadError.Get).Role(ui.RoleAlert).Selectable().Style(kit.Grow)
			button("重新加载", secondary, d.retry).Label("重新加载设置")
		})
	})
	c.appearance()
	c.toolModel()
	c.visionModel()
	c.codingAgent()
	c.systemPermissions()
	c.quickChat()
}

func (c *Center) appearance() {
	d := c.draft
	locked := func() bool { return d.locked() }
	font := func() desk.FontPreference { return d.appearance().Font }
	section("外观", func() {
		rows(func() {
			row("主题", "", func() {
				segmented("外观", []option{{"system", "跟随系统"}, {"light", "浅色"}, {"dark", "深色"}}, func() string { return d.appearance().Theme }, func(value string) {
					d.setAppearance(func(a *desk.Appearance) { a.Theme = value })
				}, locked)
			})
		})
	})
	section("字体与阅读", func() {
		rows(func() {
			row("界面字体", "", func() {
				choose("界面字体", func() []option {
					for _, item := range fontFamilies {
						if item.value == font().Family {
							return fontFamilies
						}
					}
					return append(append([]option{}, fontFamilies...), option{font().Family, font().Family})
				}, func() string { return font().Family }, func(value string) {
					d.setAppearance(func(a *desk.Appearance) { a.Font.Family = value })
				}, locked).Style(st.Width(220))
			})
			row("字体大小", "同时缩放控件。", func() {
				size := func(value float32) { d.setAppearance(func(a *desk.Appearance) { a.Font.Size = value }) }
				ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(8)).Children(func() {
					field, text := numberText("字体大小", "", func() (float64, bool) { return float64(font().Size), true }, func(value float64, ok bool) {
						if ok && whole(value) && within(value, kit.MinFontSize, kit.MaxFontSize) {
							size(float32(value))
						}
					}, kit.MinFontSize, kit.MaxFontSize, 1)
					commit := func() {
						typed, err := strconv.ParseFloat(strings.TrimSpace(text.Peek()), 32)
						if err != nil {
							typed = float64(ui.Untrack(font).Size)
						}
						next := kit.ClampFont(float32(typed))
						text.Set(formatNumber(float64(next)))
						size(next)
					}
					field.OnSubmit(commit).OnFocus(func(in bool) {
						if !in {
							commit()
						}
					}).Disabled(locked).Style(st.Width(72), st.TextAlign(st.Center))
					ui.Text("px").Style(faint)
				})
			})
			ui.Row().Label("字体预览").Role(ui.RoleGroup).Style(st.Width(st.Fill), st.Align(st.Start), st.Justify(st.SpaceBetween), st.Gap(px(20)), pad(12, 20)).Children(func() {
				rule()
				sample := st.Of(st.LineHeight(1.8), st.FontSize(func() float32 { return font().Size }), st.Font(func() string {
					if family := font().Family; family != "system" {
						return family
					}
					return ""
				}))
				ui.Column().Style(kit.Grow).Children(func() {
					ui.Text("这是一段文字预览，用于检查字号和阅读效果。").Style(sample)
					ui.Text("The quick brown fox jumps over the lazy dog. 0123456789").Style(sample, st.TextColor(kit.Secondary))
				})
				button("恢复默认", quiet, func() {
					d.setAppearance(func(a *desk.Appearance) { a.Font = desk.FontPreference{Family: "system", Size: kit.DefaultFontSize} })
				}).Label("恢复默认字体").Disabled(func() bool {
					return locked() || font() == desk.FontPreference{Family: "system", Size: kit.DefaultFontSize}
				})
			})
		})
	})
}

// configured 是快照里的模型，不含通过 ACP 连接的外部代理。
func (c *Center) configured() []desk.Model {
	var models []desk.Model
	for _, model := range as[[]desk.Model](c.draft.saved("models", "configured")) {
		if model.ProviderType != "acp" {
			models = append(models, model)
		}
	}
	return models
}

func (c *Center) connections() []any { return list(c.draft.saved("models", "connections")) }

// selecting 保存工具模型、视觉模型这类立即生效的选择，失败显示在所在的卡片里。
type selecting struct {
	c      *Center
	saving *ui.Signal[bool]
	err    *ui.Signal[string]
	gone   bool
	what   string
}

func (c *Center) selecting(what string) *selecting {
	s := &selecting{c: c, saving: ui.NewSignal(false), err: ui.NewSignal(""), what: what}
	ui.OnCleanup(func() { s.gone = true })
	return s
}

func (s *selecting) save(models doc) {
	if s.saving.Peek() {
		return
	}
	s.saving.Set(true)
	s.err.Set("")
	models["upserts"], models["removeAliases"] = []any{}, []any{}
	s.c.draft.saveModels(func(doc) doc { return models }, func(result doc, err error) {
		s.saving.Set(false)
		if err == nil && result != nil && str(result, "status") != "committed" && (!s.gone || str(result, "status") != "recovery_required") {
			err = errors.New(reason(result, s.what+"保存失败，请重试。", s.what+"保存失败，请重试。"))
		}
		switch {
		case err == nil:
		case s.gone:
			s.c.Fail(err)
		default:
			s.err.Set(err.Error())
		}
	})
}

func (s *selecting) disabled() bool {
	d := s.c.draft
	return d.snapshot.Get() == nil || s.saving.Get() || d.locked()
}

func chosenModel(alias string) doc {
	if alias == "" {
		return doc{}
	}
	return doc{"alias": alias}
}

func (c *Center) toolModel() {
	d := c.draft
	choice, test := c.selecting("工具模型"), c.modelTest()
	active := func() *desk.Model {
		for _, model := range as[[]desk.Model](d.saved("models", "configured")) {
			if alias := str(d.saved("models"), "resolvedToolModel"); alias != "" && model.Alias == alias {
				return &model
			}
		}
		return nil
	}
	section("工具模型", func() {
		form(func() {
			ui.Text("在保证生成质量的前提下尽可能快的模型，用于对话标题生成、记忆相关操作等自动化任务。").Style(caption)
			ui.Show(func() bool { return yes(d.saved("hasRunningTasks")) }, func() { ui.Text("下回合生效。").Style(caption) })
			ui.Row().Style(st.Width(st.Fill), st.Gap(8), st.Align(st.Center)).Children(func() {
				modelPicker{
					label: "工具模型", placeholder: "自动选择", inherit: "自动选择",
					groups: func() []modelGroup { return modelGroups(c.configured(), c.connections()) },
					value:  func() string { return str(d.saved("models"), "toolModel") }, resolved: func() string { return str(d.saved("models"), "resolvedToolModel") },
					detail: func() string {
						if model := active(); model != nil {
							return model.Model
						}
						return ""
					},
					hint: func() string {
						if str(d.saved("models"), "toolModel") == "" && active() != nil {
							return "自动"
						}
						return ""
					},
					set:      func(alias string) { test.clear(); choice.save(doc{"toolModel": chosenModel(alias)}) },
					disabled: func() bool { return choice.disabled() || test.running.Get() },
				}.view().Style(kit.Grow)
				test.button("测试模型", func() bool { return active() == nil || choice.saving.Get() }, func() {
					if model := ui.Untrack(active); model != nil {
						test.run(testInput(*model))
					}
				})
			})
			ui.Show(func() bool { return d.snapshot.Get() != nil && active() == nil }, func() {
				ui.Text("暂无可用工具模型，请先在「模型供应商」中配置。").Style(caption)
			})
			test.result()
			alert(choice.err.Get)
		})
	})
}

func testInput(model desk.Model) doc {
	input := doc{"alias": model.Alias, "displayName": model.DisplayName, "providerAlias": model.Provider, "providerType": model.ProviderType, "model": model.Model,
		"supportsTools": model.SupportsTools != nil && *model.SupportsTools, "supportsThinking": len(model.Efforts) > 0}
	if model.BaseURL != "" {
		input["baseUrl"] = model.BaseURL
	}
	return input
}

// modelTest 是一次模型连接测试和它的结果。
type modelTest struct {
	c       *Center
	running *ui.Signal[bool]
	last    *ui.Signal[doc]
}

func (c *Center) modelTest() *modelTest {
	return &modelTest{c: c, running: ui.NewSignal(false), last: ui.NewSignalFunc[doc](nil, nil)}
}

func (t *modelTest) clear() { t.last.Set(nil) }

func (t *modelTest) run(configuration doc) {
	if t.running.Peek() {
		return
	}
	t.running.Set(true)
	t.last.Set(nil)
	t.c.Client.Invoke(func(result doc, err error) {
		t.running.Set(false)
		if err != nil {
			result = doc{"ok": false, "message": err.Error()}
		}
		t.last.Set(result)
	}, "testModelConfiguration", t.c.draft.project, configuration)
}

func (t *modelTest) button(label string, disabled func() bool, run func()) ui.Element {
	return ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).Disabled(func() bool { return t.running.Get() || disabled() }).Busy(t.running).OnClick(run).Style(
		buttonStyle(secondary), st.Padding(0), st.Width(px(32)), st.Height(px(32)), st.Radius(999)).Children(func() {
		ui.Show(t.running.Get, func() { spinner(16) }, func() { kit.Icon("flask", 16) })
	})
}

// result 显示测试结果，失败时附上接口给出的原因。
func (t *modelTest) result() {
	ui.Show(func() bool { return t.last.Get() != nil }, func() {
		text := st.Of(kit.Font(10.5), st.LineHeight(1.6))
		ui.Column().Role(ui.RoleStatus).Style(st.Width(st.Fill), st.Gap(4)).Children(func() {
			ui.Text(func() string {
				if result := t.last.Get(); !yes(result, "ok") {
					return "测试失败"
				} else if latency, ok := result["latencyMs"].(float64); ok {
					return fmt.Sprintf("测试通过 · %.1f 秒", latency/1000)
				}
				return "测试通过"
			}).Style(text, st.TextColor(func() st.Color {
				if yes(t.last.Get(), "ok") {
					return kit.Green
				}
				return kit.Red
			}))
			ui.Show(func() bool { return !yes(t.last.Get(), "ok") && str(t.last.Get(), "message") != "" }, func() {
				ui.Text(func() string { return str(t.last.Get(), "message") }).Selectable().Style(text, st.Font(kit.MonoFont), st.TextColor(kit.Red))
			})
		})
	})
}

// spinner 是进行中的旋转图标。
func spinner(size float32) ui.Element {
	turn := ui.Loop(1e9, ui.Linear)
	return kit.Icon("loader", size).Style(ui.LivePose(func() st.Transform { return st.Transform{Rotate: turn.Get() * 360} }))
}

func (c *Center) visionModel() {
	d := c.draft
	choice := c.selecting("视觉模型")
	on := func() bool {
		if enabled, ok := at(d.saved("models"), "visionModelEnabled").(bool); ok {
			return enabled
		}
		return str(d.saved("models"), "visionModel") != ""
	}
	usable := func() []desk.Model {
		active := map[string]bool{}
		for _, connection := range c.connections() {
			active[str(connection, "providerAlias")] = at(connection, "enabled") != false
		}
		var models []desk.Model
		for _, model := range c.configured() {
			if model.Capabilities.Vision && active[model.Provider] {
				models = append(models, model)
			}
		}
		return models
	}
	sectionWith("视觉模型", func() {
		toggle("启用视觉模型", on, func(next bool) { choice.save(doc{"visionModelEnabled": next}) }, choice.disabled)
	}, func() {
		form(func() {
			ui.Text("开启后，主模型不支持图片输入时，由视觉模型识别图片并转成文字。主模型支持图片时直接处理。").Style(caption)
			ui.Show(func() bool { return on() && d.snapshot.Get() != nil }, func() {
				placeholder := "选择模型…"
				if str(ui.Untrack(func() any { return d.saved("models") }), "visionModel") != "" {
					placeholder = "所选模型不可用"
				}
				modelPicker{label: "视觉模型", placeholder: placeholder, groups: func() []modelGroup { return modelGroups(usable(), c.connections()) },
					value: func() string { return str(d.saved("models"), "visionModel") }, set: func(alias string) { choice.save(doc{"visionModel": chosenModel(alias)}) }, disabled: choice.disabled}.view()
			})
			alert(choice.err.Get)
		})
	})
}

// agentChoices 是内置的 Coding Agent，ACP 连接排在后面。
var agentChoices = []option{{"auto", "自动"}, {"claude-code", "Claude Code"}, {"builtin", "内置 Agent"}}

func (c *Center) codingAgent() {
	d := c.draft
	external := func() []any {
		var found []any
		for _, connection := range c.connections() {
			if str(connection, "providerType") == "acp" {
				found = append(found, connection)
			}
		}
		return found
	}
	settings := func() doc { return fields(d.get("subagent")) }
	selected := func() string {
		current := settings()
		runtime := str(current, "runtime")
		if current == nil {
			return ""
		}
		if runtime == "acp" {
			alias := str(current, "providerAlias")
			if model := str(current, "model"); alias == "" && model != "" {
				for _, item := range as[[]desk.Model](d.saved("models", "configured")) {
					if item.Alias == model {
						alias = item.Provider
					}
				}
			}
			for _, connection := range external() {
				if str(connection, "providerAlias") == alias {
					return "acp:" + alias
				}
			}
			return "auto"
		}
		for _, item := range agentChoices {
			if item.value == runtime {
				return runtime
			}
		}
		return "auto"
	}
	section("Coding Agent", func() {
		form(func() {
			ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
				ui.Text("默认 Coding Agent").Style(kit.Font(13), st.FontWeight(st.Medium))
				choose("默认 Coding Agent", func() []option {
					options := append([]option{}, agentChoices...)
					for _, connection := range external() {
						alias, label := str(connection, "providerAlias"), str(connection, "displayName")
						if label == "" {
							label = desk.ProviderOf(alias, "acp", "").Label
						}
						if at(connection, "enabled") != false {
							options = append(options, option{"acp:" + alias, label})
						}
					}
					return options
				}, selected, func(value string) {
					next := doc{"enabled": true, "runtime": value}
					if alias, ok := strings.CutPrefix(value, "acp:"); ok {
						next = doc{"enabled": true, "runtime": "acp", "providerAlias": alias}
					}
					d.set(next, "subagent")
				}, func() bool { return d.edits.Get() == nil || d.busy() || d.locked() }).Style(st.Width(st.Fill))
			})
			ui.Show(func() bool { return settings() != nil }, func() {
				ui.Text(func() string {
					switch selected() {
					case "auto":
						return "优先使用本机 Claude Code 及其 CLI 默认模型，不可用时使用内置 Agent。"
					case "claude-code":
						return "使用本机 Claude Code 及其 CLI 默认模型。"
					case "builtin":
						return "使用 Biny 内置子代理，沿用当前聊天模型。"
					}
					return "通过所选 ACP 连接执行代码任务，模型由该连接配置。"
				}).Style(caption, st.MarginTop(-4))
			})
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12), st.MarginTop(4), st.PaddingTop(12), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
				ui.Text(func() string {
					switch count := len(external()); {
					case d.snapshot.Get() == nil:
						return ""
					case count > 0:
						return fmt.Sprintf("已配置 %d 个 ACP 连接", count)
					}
					return "尚未配置 ACP 连接"
				}).Style(caption)
				button("管理连接", secondary, func() { c.choose("模型") })
			})
			ui.Show(func() bool { return d.restrictions() != "" }, func() { ui.Text(d.restrictions).Role(ui.RoleStatus).Style(caption) })
		})
	})
}

// restrictions 说明当前权限设置下外部子代理的限制。
func (d *draft) restrictions() string {
	agent := d.get("subagent")
	runtime := str(agent, "runtime")
	if !yes(agent, "enabled") || runtime == "builtin" {
		return ""
	}
	var found []string
	if str(d.get("permission"), "mode") != "full-access" {
		found = append(found, "外部子代理需要自动批准工具请求。")
	}
	if len(list(d.get("permission"), "denyPaths")) > 0 {
		if runtime == "auto" || runtime == "claude-code" {
			found = append(found, "使用 Claude Code 时不受拒绝路径限制。")
		} else {
			found = append(found, "外部子代理无法执行拒绝路径限制。")
		}
	}
	return strings.Join(append(found, texts(d.saved("externalSubagentBlockers"))...), " ")
}

func (c *Center) systemPermissions() {
	app, helper := ui.NewSignalFunc[doc](nil, nil), ui.NewSignalFunc[doc](nil, nil)
	work := c.task()
	permissions := func(value doc) { app.Set(value) }
	grant := func(pane string) func() {
		return func() {
			if !work.start(pane) {
				return
			}
			c.Client.Invoke(func(_ json.RawMessage, err error) {
				if err != nil {
					work.finish(err)
					return
				}
				c.Client.Invoke(func(_ json.RawMessage, err error) {
					work.finish(err)
					if err == nil {
						work.run("refresh", permissions, "activityPermissions")
					}
				}, "openSystemSettings", pane)
			}, "activityRequestPermission", pane)
		}
	}
	item := func(title, detail string, granted func() bool, label string, run func()) {
		row(title, detail, func() {
			ui.Show(granted, func() { ui.Text("已授权").Style(st.NoShrink(true)) }, func() {
				button(label, secondary, run).Label(title + " · " + label).Disabled(work.busy)
			})
		})
	}
	section("系统权限", func() {
		rows(func() {
			row("屏幕录制与辅助功能", "普通聊天无需授权。检查时会启动 Biny Computer Use，修改权限后请手动刷新。", func() {
				button(func() string {
					if app.Get() != nil {
						return "刷新权限"
					}
					return "检查权限"
				}, secondary, func() {
					app.Set(nil)
					helper.Set(nil)
					work.run("check", func(value doc) {
						permissions(value)
						work.run("helper", func(result doc) {
							if !yes(result, "runtimeReady") {
								work.err.Set("无法读取 Biny Computer Use 的权限，请在 Computer Use 设置中检查组件。")
								return
							}
							helper.Set(fields(result, "permissions"))
						}, computerDiagnostics)
					}, "activityPermissions")
				}).Disabled(work.busy)
			})
			ui.Show(func() bool { return app.Get() != nil }, func() {
				item("屏幕录制", "用于活动记录截图和远程查看屏幕。", func() bool { return str(app.Get(), "screenRecording") == "granted" }, "授权", grant("screen-recording"))
				item("辅助功能", "用于快速对话读取窗口文字和活动记录统计输入。", func() bool { return yes(app.Get(), "accessibility") }, "授权", grant("accessibility"))
			})
			ui.Show(func() bool { return helper.Get() != nil }, func() {
				item("Biny Computer Use · 辅助功能", "用于操作应用和监听 Appshots 快捷键。", func() bool { return str(helper.Get(), "accessibility") == "granted" }, "授权", func() {
					work.run("helper", func(result doc) {
						if yes(result, "runtimeReady") {
							helper.Set(fields(result, "permissions"))
						} else {
							work.err.Set("无法确认辅助功能权限，请刷新后重试。")
						}
					}, computerAccessibility)
				})
				item("Biny Computer Use · 屏幕录制", "用于桌面操作和 Appshots 截图。", func() bool { return str(helper.Get(), "screenRecording") == "granted" }, "打开设置", func() {
					work.run[json.RawMessage]("settings", nil, "openSystemSettings", "screen-recording")
				})
			})
			ui.Show(func() bool { return work.err.Get() != "" }, func() {
				line(func() { ui.Text(work.err.Get).Role(ui.RoleAlert).Selectable().Style(kit.Grow, st.TextColor(kit.Red)) })
			})
		})
	})
}

func (c *Center) quickChat() {
	settings := fetch[doc](c, "quickChatSettings")
	if initial := read(c.hooks.QuickChat); len(initial) > 0 {
		ui.Current().After(0, func() {
			if !settings.ready.Peek() {
				settings.value.Set(as[doc](initial))
			}
		})
	}
	changed := func(value doc) {
		if c.hooks.QuickChatChanged != nil {
			body, _ := json.Marshal(value)
			c.hooks.QuickChatChanged(body)
		}
	}
	ui.Watch(settings.ready.Get, func(ready, _ bool) {
		if ready {
			changed(settings.value.Peek())
		}
	})
	work := c.task()
	save := func() {
		work.run("save", func(value doc) {
			settings.use(value)
			changed(value)
		}, "setQuickChatSettings", settings.value.Peek())
	}
	locked := func() bool { return work.busy() || settings.get() == nil }
	item := func(label, detail, key string) {
		switchRow(label, detail, func() bool { return yes(settings.get(), key) }, func(next bool) {
			settings.use(put(settings.value.Peek(), next, key))
			save()
		}, locked)
	}
	section("悬浮窗口", func() {
		rows(func() {
			item("失焦时自动隐藏", "", "autoHideOnBlur")
			item("注入前台应用上下文", "发送时附带前台应用、窗口标题和浏览器地址。", "injectScreenContext")
			item("以环境（点击穿透）模式启动", "悬浮显示但不响应鼠标，用快捷键唤起。", "clickThrough")
		})
	})
	failure(settings.err.Get, settings.load)
	ui.Show(func() bool { return work.err.Get() != "" }, func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
			ui.Text(func() string { return work.err.Get() + "。保存尚未确认，待保存的选择已保留。" }).Role(ui.RoleAlert).Style(kit.Grow, kit.Font(12), st.TextColor(kit.Red))
			button("重试保存", secondary, save).Label("重试保存快速对话设置")
		})
	})
	ui.Show(work.busy, func() { ui.Text("正在保存…").Role(ui.RoleStatus).Style(caption) })
}
