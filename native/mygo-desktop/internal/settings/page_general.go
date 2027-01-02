package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

func (c *Center) general() {
	c.loadNotice()
	c.system()
	section("模型", func() {
		rows(func() {
			c.toolModel()
			c.visionModel()
			c.codingAgent()
		})
	})
	c.systemPermissions()
	c.quickChat()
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
	// after 在保存成功后运行，页面已关闭时不再运行。
	after func()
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
			if s.after != nil && result != nil && !s.gone {
				s.after()
			}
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

// modelBlock 是模型卡片里带下拉框的一项：第一行是名称和右侧控件，下面是占满整行的内容。
func modelBlock(label string, heading, content func()) {
	spot(label, ui.Column()).Role(ui.RoleGroup).Label(label+"设置").Style(st.Width(st.Fill), pad(12, 20), st.Gap(px(10))).Children(func() {
		rule()
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(px(20))).Children(heading)
		content()
	})
}

func (c *Center) toolModel() {
	d := c.draft
	choice, test := c.selecting("工具模型"), c.modelTest()
	saved := func(key string) string { return str(d.saved("models"), key) }
	retest := func() {
		if saved := ui.Untrack(func() any { return d.saved("models") }); str(saved, "resolvedToolModel") != "" {
			test.start("testToolModel", d.project)
		}
	}
	choice.after = retest
	missing := func() bool { return d.snapshot.Get() != nil && saved("resolvedToolModel") == "" }
	modelBlock("工具模型", func() {
		ui.Column().Style(kit.Grow, st.Gap(3)).Children(func() {
			ui.Text("工具模型").Style(kit.Font(kit.SizeSettings), st.FontWeight(st.Medium), st.TextColor(kit.Text))
			ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
				ui.Text("用于标题、记忆、活动总结等后台任务").Style(caption)
				c.link("了解更多", "https://github.com/binyouo/Biny-Agent/blob/main/docs/CONFIGURATION.md").Style(st.TextColor(kit.Text))
			})
		})
	}, func() {
		ui.Show(d.busy, func() { ui.Text("下回合生效。").Style(caption) })
		ui.Row().Style(st.Width(st.Fill), st.Gap(8), st.Align(st.Center)).Children(func() {
			modelPicker{
				label: "工具模型", placeholder: "自动选择", inherit: "自动选择",
				groups: func() []modelGroup { return modelGroups(c.configured(), c.connections()) },
				value:  func() string { return saved("toolModel") }, resolved: func() string { return saved("resolvedToolModel") },
				// 自动选出的型号可能不在已添加的模型里，标识去掉连接名就是型号。
				detail: func() string {
					_, model, found := strings.Cut(saved("resolvedToolModel"), "/")
					if !found {
						return saved("resolvedToolModel")
					}
					return model
				},
				hint: func() string {
					if saved("toolModel") == "" && saved("resolvedToolModel") != "" {
						return "自动"
					}
					return ""
				},
				set:      func(alias string) { test.clear(); choice.save(doc{"toolModel": chosenModel(alias)}) },
				disabled: choice.disabled,
			}.view().Style(kit.Grow)
			test.button("测试模型", func() bool { return missing() || choice.disabled() }, retest)
		})
		ui.Show(missing, func() {
			ui.Text(func() string {
				if saved("toolModel") != "" {
					return "所选工具模型不可用，请检查它的连接，或改选其他模型。"
				}
				if len(c.configured()) == 0 && len(c.agents()) > 0 {
					return "ACP Agent 不能执行后台任务，请添加一个 API 供应商来选择工具模型。"
				}
				return "暂无可用工具模型，请先在「模型供应商」中配置。"
			}).Style(caption)
		})
		test.result()
		alert(choice.err.Get)
		spot("工具模型思考强度", ui.Row()).Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(px(20))).Children(func() {
			ui.Text("工具模型思考强度").Style(kit.Grow, kit.Font(kit.SizeSettings), st.FontWeight(st.Medium), st.TextColor(kit.Text))
			segmented("工具模型思考强度", []option{{"least", "最低"}, {"medium", "中"}, {"high", "高"}, {"model", "模型默认"}}, func() string {
				if thinking := saved("toolModelThinking"); thinking != "" {
					return thinking
				}
				return "least"
			}, func(thinking string) { test.clear(); choice.save(doc{"toolModelThinking": thinking}) }, choice.disabled)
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
	seq     int
}

func (c *Center) modelTest() *modelTest {
	return &modelTest{c: c, running: ui.NewSignal(false), last: ui.NewSignalFunc[doc](nil, nil)}
}

// clear 丢弃结果。还在进行的测试属于换掉之前的模型，返回后不再显示。
func (t *modelTest) clear() {
	t.seq++
	t.running.Set(false)
	t.last.Set(nil)
}

func (t *modelTest) run(configuration doc) {
	t.start("testModelConfiguration", t.c.draft.project, configuration)
}

func (t *modelTest) start(method string, args ...any) {
	if t.running.Peek() {
		return
	}
	t.clear()
	t.running.Set(true)
	seq := t.seq
	t.c.Client.Invoke(func(result doc, err error) {
		if seq != t.seq {
			return
		}
		t.running.Set(false)
		if err != nil {
			result = doc{"ok": false, "message": err.Error()}
		}
		t.last.Set(result)
	}, method, args...)
}

func (t *modelTest) button(label string, disabled func() bool, run func()) ui.Element {
	return ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).Disabled(func() bool { return t.running.Get() || disabled() }).Busy(t.running).OnClick(run).Style(
		buttonStyle(secondary), st.Padding(0), st.Width(atLeast(27)), st.Height(atLeast(27)), st.Radius(999)).Children(func() {
		ui.Show(t.running.Get, func() { spinner(buttonIcon) }, func() { kit.Icon("flask", buttonIcon) })
	})
}

// result 显示测试结果。能用但不合适的模型给出换模型的建议，失败时附上原因。
func (t *modelTest) result() {
	verdict := func() (string, st.Color) {
		result := t.last.Get()
		if !yes(result, "ok") {
			return "测试失败", kit.Red
		}
		switch str(result, "concern") {
		case "slow":
			return "模型偏慢，会拖慢每次回复，建议选择更快的模型", kit.Amber
		case "unusable":
			return "模型太慢，不适合后台任务，请选择其他模型", kit.Red
		case "expensive":
			return "模型偏贵，后台任务会快速累积费用，建议选择更便宜的模型", kit.Amber
		}
		return "测试通过", kit.Green
	}
	detail := func() string {
		result := t.last.Get()
		var parts []string
		if latency, ok := at(result, "latencyMs").(float64); ok {
			parts = append(parts, fmt.Sprintf("耗时 %.1f 秒", latency/1000))
		}
		if tools := texts(result, "tools"); len(tools) > 0 {
			parts = append(parts, "选择的工具 "+strings.Join(tools, "、"))
		}
		in, known := at(result, "inputPerMillionTokens").(float64)
		if out, ok := at(result, "outputPerMillionTokens").(float64); ok && known {
			parts = append(parts, fmt.Sprintf("每百万 token 输入 $%s、输出 $%s", formatNumber(in), formatNumber(out)))
		}
		return strings.Join(parts, " · ")
	}
	ui.Show(func() bool { return t.last.Get() != nil }, func() {
		text := st.Of(kit.Font(11.5), st.LineHeight(1.6))
		ui.Column().Role(ui.RoleStatus).Style(st.Width(st.Fill), st.Gap(2)).Children(func() {
			ui.Text(func() string { label, _ := verdict(); return label }).Style(text, st.TextColor(func() st.Color { _, tone := verdict(); return tone }))
			ui.Show(func() bool { return detail() != "" }, func() { ui.Text(detail).Style(text, st.TextColor(kit.Tertiary)) })
			ui.Show(func() bool { return !yes(t.last.Get(), "ok") && str(t.last.Get(), "message") != "" }, func() {
				ui.Text(func() string { return str(t.last.Get(), "message") }).Selectable().Style(text, kit.Mono, st.TextColor(kit.Red))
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
			if model.Available && model.Capabilities.Vision && active[model.Provider] {
				models = append(models, model)
			}
		}
		return models
	}
	modelBlock("视觉模型", func() {
		labels("视觉模型", "为看不到图片的模型描述图片")
		toggle("启用视觉模型", on, func(next bool) { choice.save(doc{"visionModelEnabled": next}) }, choice.disabled)
	}, func() {
		ui.Show(func() bool { return on() && d.snapshot.Get() != nil }, func() {
			placeholder := "选择模型…"
			if str(ui.Untrack(func() any { return d.saved("models") }), "visionModel") != "" {
				placeholder = "所选模型不可用"
			}
			modelPicker{label: "视觉模型", placeholder: placeholder, groups: func() []modelGroup { return modelGroups(usable(), c.connections()) },
				value: func() string { return str(d.saved("models"), "visionModel") }, set: func(alias string) { choice.save(doc{"visionModel": chosenModel(alias)}) }, disabled: choice.disabled}.view()
			ui.Show(func() bool { return len(usable()) == 0 }, func() {
				ui.Text("还没有支持图片输入的模型，请先在「模型供应商」中添加。").Style(caption)
			})
		})
		alert(choice.err.Get)
	})
}

// agents 是设置里的 ACP 连接。
func (c *Center) agents() []any {
	var found []any
	for _, connection := range c.connections() {
		if str(connection, "providerType") == "acp" {
			found = append(found, connection)
		}
	}
	return found
}

func agentName(connection any) string {
	if label := str(connection, "displayName"); label != "" {
		return label
	}
	alias := str(connection, "providerAlias")
	label := desk.ProviderOf(alias, "acp", "").Label
	return label
}

// agentChoices 是内置的 Coding Agent，ACP 连接排在后面。
var agentChoices = []option{{"auto", "自动"}, {"claude-code", "Claude Code"}, {"builtin", "内置 Agent"}}

func (c *Center) codingAgent() {
	d := c.draft
	settings := func() doc { return fields(d.get("subagent")) }
	selected := func() string {
		current := settings()
		runtime := str(current, "runtime")
		if current == nil {
			return ""
		}
		if !yes(current, "enabled") {
			return "off"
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
			return "acp:" + alias
		}
		if runtime == "codex" {
			return runtime
		}
		for _, item := range agentChoices {
			if item.value == runtime {
				return runtime
			}
		}
		return "auto"
	}
	options := func() []option {
		options, current, found := append([]option{}, agentChoices...), selected(), false
		switch current {
		case "off":
			options = append([]option{{"off", "未开启"}}, options...)
		case "codex":
			options = append(options, option{"codex", "Codex CLI"})
		}
		for _, connection := range c.agents() {
			value, label := "acp:"+str(connection, "providerAlias"), agentName(connection)
			found = found || value == current
			if at(connection, "enabled") != false {
				options = append(options, option{value, label})
			} else if value == current {
				options = append(options, option{value, label + "（已停用）"})
			}
		}
		if alias, external := strings.CutPrefix(current, "acp:"); external && !found {
			options = append(options, option{current, alias + "（已删除）"})
		}
		return options
	}
	row("Coding Agent", func() string {
		switch current := selected(); current {
		case "":
			return ""
		case "off":
			return "代码任务由当前对话直接完成。选择一项后，可以交给子代理执行。"
		case "auto":
			return "使用内置 Agent，跑在当前对话的模型上。要交给 Claude Code 或 ACP Agent，请直接选择它。"
		case "claude-code":
			return d.agentNote("使用本机安装的 Claude Code 和它的默认模型。")
		case "builtin":
			return "使用 Biny 内置 Agent，沿用当前对话的模型。"
		case "codex":
			return d.agentNote("使用本机安装的 Codex CLI，模型来自配置文件。")
		}
		return d.agentNote("交给所选的 ACP Agent，模型由它自己的连接决定。")
	}, func() {
		choose("默认 Coding Agent", options, selected, func(value string) {
			next := doc{"enabled": true, "runtime": value}
			if value == "off" || value == "codex" {
				// 这两项只在已经是当前值时出现，重新选中时恢复保存过的设置。
				next = merge(doc{}, d.saved("subagent"))
			} else if alias, ok := strings.CutPrefix(value, "acp:"); ok {
				next = doc{"enabled": true, "runtime": "acp", "providerAlias": alias}
			}
			d.set(next, "subagent")
		}, func() bool { return d.edits.Get() == nil || d.busy() || d.locked() }).Style(st.Width(px(190)))
	})
	row("ACP Providers", func() string {
		if d.snapshot.Get() == nil {
			return ""
		}
		var names []string
		for _, connection := range c.agents() {
			name := agentName(connection)
			if at(connection, "enabled") == false {
				name += "（已停用）"
			}
			names = append(names, name)
		}
		if len(names) == 0 {
			return "还没有配置 ACP Provider。"
		}
		return strings.Join(names, "、")
	}, func() { button("管理 Providers", secondary, func() { c.choose("模型") }) })
}

// agentNote 在外部 Agent 的说明后补上当前设置下的限制。不满足条件时，任务会改由内置 Agent 执行。
func (d *draft) agentNote(about string) string {
	var blocked []string
	if str(d.get("permission"), "mode") != "full-access" {
		blocked = append(blocked, "需要自动批准所有工具请求。")
	}
	denied := len(list(d.get("permission"), "denyPaths")) > 0
	claude := str(d.get("subagent"), "runtime") == "claude-code"
	if denied && !claude {
		blocked = append(blocked, "外部 Agent 无法遵守拒绝路径。")
	}
	blocked = append(blocked, texts(d.saved("externalSubagentBlockers"))...)
	if len(blocked) > 0 {
		return about + strings.Join(blocked, "") + "在此之前改用内置 Agent。"
	}
	if denied {
		return about + "它不受拒绝路径限制。"
	}
	return about
}

func (c *Center) systemPermissions() {
	if !kit.Mac {
		return
	}
	app := ui.NewSignalFunc[doc](nil, nil)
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
			row("屏幕录制与辅助功能", "普通聊天无需授权。修改权限后请手动刷新。桌面控制组件的权限在「Computer Use」页管理。", func() {
				button(func() string {
					if app.Get() != nil {
						return "刷新权限"
					}
					return "检查权限"
				}, secondary, func() {
					app.Set(nil)
					work.run("check", func(value doc) {
						permissions(value)
					}, "activityPermissions")
				}).Disabled(work.busy)
			})
			ui.Show(func() bool { return app.Get() != nil }, func() {
				item("屏幕录制", "用于活动记录截图和远程查看屏幕。", func() bool { return str(app.Get(), "screenRecording") == "granted" }, "授权", grant("screen-recording"))
				item("辅助功能", "用于快速对话读取窗口文字和活动记录统计输入。", func() bool { return yes(app.Get(), "accessibility") }, "授权", grant("accessibility"))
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

// loadNotice 是快照读取失败时页面顶部的说明，用在快照没到也显示的页面上。
func (c *Center) loadNotice() {
	d := c.draft
	ui.Show(func() bool { return d.snapshot.Get() == nil && d.loadError.Get() != "" }, func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
			ui.Text(d.loadError.Get).Role(ui.RoleAlert).Selectable().Style(kit.Grow)
			button("重新加载", secondary, d.retry).Label("重新加载设置")
		})
	})
}

// system 是启动与通知，都只属于这台电脑，改了立即生效。
func (c *Center) system() {
	notifyOff := ui.NewSignal(c.Prefs.Bool(desk.PrefNotificationsOff))
	sound := ui.NewSignal(c.Prefs.Bool(desk.PrefNotificationSound))
	section("启动与通知", func() {
		rows(func() {
			c.openAtLogin()
			switchRow("系统通知", "任务完成、等你批准或出错时提醒你。Biny 在前台时不打扰。", func() bool { return !notifyOff.Get() }, func(on bool) {
				notifyOff.Set(!on)
				c.Prefs.SetBool(desk.PrefNotificationsOff, !on)
			}, nil)
			switchRow("通知提示音", "通知同时播放系统提示音。", sound.Get, func(on bool) {
				sound.Set(on)
				c.Prefs.SetBool(desk.PrefNotificationSound, on)
			}, notifyOff.Get)
		})
	})
}

// openAtLogin 读的是系统登录项的实际状态，用户在系统设置里改过也能对上。写入失败时开关回到原位并说明原因。
func (c *Center) openAtLogin() {
	get, set := c.hooks.OpenAtLogin, c.hooks.SetOpenAtLogin
	if get == nil || set == nil {
		return
	}
	on, failed := ui.NewSignal(get()), ui.NewSignal("")
	detail := func() string {
		if failed.Get() != "" {
			return failed.Get()
		}
		return "登录电脑后自动打开 Biny，后台任务和定时任务按时运行。"
	}
	switchRow("登录时打开", detail, on.Get, func(next bool) {
		failed.Set("")
		if err := set(next); err != nil {
			failed.Set("没能修改登录项：" + err.Error())
			on.Set(get())
			return
		}
		on.Set(next)
	}, nil)
}
