package settings

import (
	"encoding/json"
	"errors"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// loginPanel 是用账号登录的服务商，也用于改用账号授权的连接。
func (p *providers) loginPanel(narrow func() bool) {
	e, login := p.peek(), p.login
	connected := func() bool { return p.current().group != nil }
	signed := func() bool {
		connection := p.current().connection()
		return yes(connection, "hasCredential") && healthOf(connection).label == ""
	}
	p.head(func() (string, string) { return "", "" }, narrow, func() {
		ui.Show(connected, func() {
			p.testButton()
			p.master()
		})
	})
	p.testResult()
	name, host := e.item.Label+" 订阅", "ChatGPT"
	if e.item.ID == "claude-code" {
		name, host = "Claude 订阅 (Pro / Max)", "Claude.ai"
	}
	cancel := func() { button("取消登录", secondary, func() { login.reset(true) }) }
	pasting := func() bool { return login.stage.Get() != "" && str(login.request.Get(), "method") == "paste-code" }
	ui.Column().Style(panelCard, st.Gap(10), st.When(signed, st.BorderColor(kit.Mix(kit.Green, kit.Border, 0.35)))).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
			ui.Column().Style(kit.Grow, st.Gap(4)).Children(func() {
				ui.Text(name).Style(kit.Font(kit.SizeBody), st.FontWeight(st.Semibold))
				ui.Text("通过官方 OAuth 登录使用订阅配额。").Style(tiny)
			})
			ui.DynamicOn(func() string {
				switch {
				case signed():
					return "已登录"
				case login.stage.Get() == "submitted":
					return "正在验证..."
				case login.stage.Get() == "opening":
					return "正在打开..."
				case login.stage.Get() == "waiting":
					return "等待登录..."
				}
				return "未登录"
			}, func(state string) {
				switch state {
				case "已登录":
					pill(state, "ok")
				case "未登录":
					ui.Text(state).Role(ui.RoleStatus).Style(st.NoShrink(true), st.Padding(4, 8), st.Radius(8), st.Background(kit.Surface), kit.Font(kit.SizeCaption), st.TextColor(kit.Tertiary))
				default:
					ui.Text(state).Role(ui.RoleStatus).Style(st.NoShrink(true), st.Padding(4, 8), st.Radius(8), st.Background(kit.AmberBg), kit.Font(kit.SizeCaption), st.TextColor(kit.Amber))
				}
			})
		})
		text := st.Of(kit.Font(10.5), st.LineHeight(1.5), st.TextColor(kit.Tertiary))
		actions := func(content func()) {
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(content)
		}
		ui.DynamicOn(func() string {
			switch {
			case signed():
				return "signed"
			case login.stage.Get() == "":
				return "idle"
			}
			return login.stage.Get()
		}, func(stage string) {
			switch stage {
			case "signed":
				ui.Text(func() string { return expiryHint(num(p.current().connection(), "oauthExpiresAt")) }).Style(text)
				actions(func() {
					button("重新登录", secondary, func() { login.again(p.peek()) }).Disabled(p.saving)
					button("退出登录", danger, p.remove).Disabled(p.saving)
				})
			case "idle":
				actions(func() {
					button("登录 "+e.item.Label, primary, func() { login.start(p.peek()) })
					ui.Show(connected, func() { button("删除连接", danger, p.remove).Disabled(p.saving) })
				})
			default:
				ui.Text(func() string {
					if pasting() {
						return "请在浏览器完成登录后粘贴授权码。"
					}
					return "请在弹出的浏览器窗口完成登录，浏览器会自动返回此应用。"
				}).Style(text)
				ui.Show(func() bool { return !pasting() }, func() { actions(cancel) })
			}
		})
		ui.Show(pasting, func() {
			ui.Column().Style(st.Width(st.Fill), st.Gap(8), st.Padding(12), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.BorderStrong)).Children(func() {
				ui.Text("在 "+host+" 完成登录后，会跳转到控制台显示一段授权码（含 # 分隔符），把它粘贴到下面：").Style(text, st.TextColor(kit.Secondary))
				ui.Text(func() string {
					return "提示：你的 state 以 " + str(login.request.Get(), "stateHint") + " 开头。"
				}).Style(tiny)
				textArea("授权码", "粘贴授权码（格式：xxx#yyy）", login.code).AutoFocus().Style(st.MinHeight(64), kit.Font(kit.SizeSmall))
				actions(func() {
					button("提交授权码", primary, func() { login.submit(p.peek()) }).Disabled(func() bool { return blank(login.code.Get()) || login.stage.Get() == "submitted" })
					button("重新开始登录", secondary, func() { login.again(p.peek()) })
					cancel()
				})
			})
		})
		ui.Show(func() bool { return login.err.Get() != "" }, func() {
			ui.Text(login.err.Get).Role(ui.RoleAlert).Selectable().Style(kit.Font(10.5), st.LineHeight(1.5), st.TextColor(kit.Red))
		})
	})
	ui.Show(connected, p.modelsSection)
}

// acpForm 是本地外部 Agent 的连接表单。
type acpForm struct {
	alias, command, args, env, auth, mcp, model, mode *ui.Signal[string]
	memory                                            *ui.Signal[bool]
}

func (f acpForm) input(e providerEntry) (doc, error) {
	var args []string
	if err := json.Unmarshal([]byte(f.args.Peek()), &args); err != nil {
		return nil, errors.New(`启动参数格式有误，请填写 JSON 数组，例如 ["--stdio"]。`)
	}
	var env map[string]string
	if err := json.Unmarshal([]byte(f.env.Peek()), &env); err != nil {
		return nil, errors.New(`环境变量格式有误，请填写 JSON 对象，例如 {"API_KEY":"MY_AGENT_KEY"}。`)
	}
	alias, model := strings.TrimSpace(f.alias.Peek()), f.model.Peek()
	if alias == "" {
		return nil, errors.New("请填写连接名称。")
	}
	name := model
	if model == "default" {
		name = e.item.Label + " · 默认"
	}
	id := modelAlias(alias, model)
	if e.group != nil && len(e.group.models) > 0 {
		// 已有连接换模型时沿用原来的标识，正在使用它的会话和设置跟着换，不会多出一个模型。
		id = str(e.group.models[0], "alias")
	}
	servers := []string{}
	for line := range strings.Lines(f.mcp.Peek()) {
		if line = strings.TrimSpace(line); line != "" {
			servers = append(servers, line)
		}
	}
	saved := fields(e.connection(), "acp")
	if args == nil {
		args = []string{}
	}
	return doc{
		"alias": id, "displayName": name, "providerAlias": alias, "providerType": "acp", "model": model, "requiresApiKey": false, "supportsTools": true,
		"acp": given(doc{"command": strings.TrimSpace(f.command.Peek()), "args": args, "env": env, "mcpServers": servers, "allowMemory": f.memory.Peek(), "promptTimeoutMs": saved["promptTimeoutMs"], "maxOutputBytes": saved["maxOutputBytes"],
			"authMethodId": strings.TrimSpace(f.auth.Peek()), "modeId": f.mode.Peek()}),
	}, nil
}

func (p *providers) acpPanel() {
	e := p.peek()
	saved := fields(e.connection(), "acp")
	text := func(key, fallback string) *ui.Signal[string] {
		if value := str(saved, key); value != "" {
			return ui.NewSignal(value)
		}
		return ui.NewSignal(fallback)
	}
	compact := func(value any, fallback string) string {
		if value == nil {
			return fallback
		}
		body, _ := json.Marshal(value)
		return string(body)
	}
	model := "default"
	if e.group != nil && len(e.group.models) > 0 {
		model = str(e.group.models[0], "model")
	}
	alias := e.alias()
	if e.item.ID == "custom" && e.group == nil {
		alias = e.item.Alias
	}
	defaultArgs := "[]"
	if len(e.item.ACPArgs) > 0 {
		defaultArgs = compact(e.item.ACPArgs, "[]")
	}
	form := acpForm{
		alias: ui.NewSignal(alias), command: text("command", e.item.ACPCommand), args: ui.NewSignal(compact(saved["args"], defaultArgs)), env: ui.NewSignal(compact(saved["env"], "{}")),
		auth: text("authMethodId", ""), mcp: ui.NewSignal(strings.Join(texts(saved, "mcpServers"), "\n")), model: ui.NewSignal(model), mode: text("modeId", ""), memory: ui.NewSignal(yes(saved, "allowMemory")),
	}
	busy, message, failed, found := ui.NewSignal(false), ui.NewSignal(""), ui.NewSignal(false), ui.NewSignalFunc[doc](nil, nil)
	closed := false
	ui.OnCleanup(func() { closed = true })
	say := func(text string, bad bool) {
		if !closed {
			message.Set(text)
			failed.Set(bad)
		}
	}
	// 启动方式变了，之前探测到的模型和模式不再可信。
	launch := func() string {
		return strings.Join([]string{form.command.Get(), form.args.Get(), form.env.Get(), form.mcp.Get(), form.auth.Get()}, "\x00")
	}
	ui.Watch(launch, func(_, _ string) { found.Set(nil) })
	ui.Watch(func() string {
		return launch() + form.alias.Get() + form.model.Get() + form.mode.Get() + compact(form.memory.Get(), "")
	}, func(_, _ string) { say("", false) })
	probe := func(save bool) {
		if busy.Peek() {
			return
		}
		input, err := form.input(e)
		if err != nil {
			say(err.Error(), true)
			return
		}
		busy.Set(true)
		if save {
			say("正在连接…", false)
		} else {
			say("正在测试连接…", false)
		}
		p.c.Client.Invoke(func(result doc, err error) {
			if closed {
				return
			}
			if err == nil && !yes(result, "ok") {
				err = errors.New(str(result, "message"))
			}
			if err != nil {
				busy.Set(false)
				say(cleaned(err.Error()), true)
				return
			}
			found.Set(fields(result, "acp"))
			if !save {
				busy.Set(false)
				ok := str(result, "message")
				if ok == "" {
					ok = "连接测试成功，可选择模型或模式后点击“连接并保存”。"
				}
				say(ok, false)
				return
			}
			alias := str(input, "providerAlias")
			if e.group == nil {
				for _, connection := range ui.Untrack(p.c.connections) {
					if str(connection, "providerAlias") == alias {
						busy.Set(false)
						say("连接名称已存在，请使用其他名称。", true)
						return
					}
				}
			}
			say("正在保存…", false)
			p.c.draft.saveModels(func(doc) doc { return doc{"upserts": []any{input}, "removeAliases": []any{}} }, func(result doc, err error) {
				if !closed {
					busy.Set(false)
				}
				if err != nil || str(result, "status") != "committed" {
					say("连接成功，但保存失败，请重试。", true)
					p.fail(e.key, err)
					return
				}
				say("已连接并保存", false)
				p.notify("provider:"+alias, "已连接并保存")
				if !closed {
					p.active.Set("provider:" + alias)
				}
			})
		}, "testModelConfiguration", p.c.draft.project, input)
	}
	ui.Text(e.item.Label).Role(ui.RoleHeading).Style(kit.Font(16), st.FontWeight(st.Semibold))
	about := st.Of(kit.Font(kit.SizeSmall), st.LineHeight(1.5), st.TextColor(kit.Secondary))
	group := func(title string, content func()) {
		ui.Column().Role(ui.RoleGroup).Label(title).Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(8)).Children(func() {
			ui.Text(title).Role(ui.RoleHeading).Style(kit.Font(kit.SizeSmall), st.FontWeight(st.Medium))
			ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(16)).Children(content)
		})
	}
	item := func(label string, control func()) {
		ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(7)).Children(func() {
			ui.Text(label).Style(kit.Font(kit.SizeSmall), st.TextColor(kit.Secondary))
			control()
		})
	}
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(16)).Children(func() {
		setup := e.item.ACPSetup
		untouched := func() bool {
			return setup != nil && form.command.Get() == e.item.ACPCommand && form.args.Get() == defaultArgs && form.env.Get() == "{}"
		}
		ui.Show(untouched, func() {
			ui.Text("已在本机登录？直接连接，无需填写 API Key。").Style(about)
			group("首次使用：安装与登录", func() {
				hint := "在终端依次执行，登录完成后回到这里连接。安装需要 Node.js 和 npm。"
				if setup.Npx {
					hint += "已经登录过可以跳过安装，连接时会自动下载并启动。"
				} else if setup.InstallCommand == "" {
					hint = "先按安装说明装好，再在终端登录，完成后回到这里连接。"
				}
				ui.Text(hint).Style(about)
				for _, step := range []option{{setup.InstallCommand, "复制安装命令"}, {setup.LoginCommand, "复制登录命令"}} {
					if step.value == "" {
						continue
					}
					commandBar(step.value, step.label, func() {
						ui.Current().WriteClipboard(step.value)
						say("已复制，请在终端粘贴并执行。", false)
					}, busy.Get)
				}
				plainButton("external", "安装说明", quiet, func() { p.c.OpenURL(setup.DocsURL) }).Disabled(busy).Style(st.AlignSelf(st.Start), headerAlign)
			})
		})
		group("启动配置", func() {
			field := func(label, placeholder string, text *ui.Signal[string]) ui.Element {
				var box ui.Element
				item(label, func() { box = input(label, placeholder, text).Disabled(busy).Style(kit.Font(kit.SizeSmall)) })
				return box
			}
			name := field("连接名称", "", form.alias)
			if e.group != nil {
				name.Disabled(true)
			}
			field("启动命令", "可执行文件或绝对路径", form.command)
			field("参数（JSON 数组）", "", form.args)
			field("环境变量引用（变量名 → 本机变量名）", `{"API_KEY":"MY_AGENT_KEY"}`, form.env)
			field("认证方式 ID（可选）", "", form.auth)
			item("MCP 服务名（每行一个，完全访问模式下授权整个服务）", func() {
				textArea("MCP 服务名（每行一个，完全访问模式下授权整个服务）", "", form.mcp).Disabled(busy).Style(st.MinHeight(px(70)), kit.Font(kit.SizeSmall))
			})
		})
		ui.Show(func() bool { return found.Get() != nil || form.model.Get() != "default" || form.mode.Get() != "" }, func() {
			offered := func(key string, state *ui.Signal[string], none option) func() []option {
				return func() []option {
					options := []option{none}
					for _, entry := range list(found.Get(), key) {
						options = append(options, option{str(entry, "id"), str(entry, "name")})
					}
					for _, current := range options {
						if current.value == state.Get() {
							return options
						}
					}
					return append(options, option{state.Get(), state.Get()})
				}
			}
			item("模型", func() {
				choose("模型", offered("models", form.model, option{"default", "Agent 默认模型"}), form.model.Get, form.model.Set, busy.Get).Style(st.Width(st.Fill), kit.Font(kit.SizeSmall))
			})
			item("运行模式", func() {
				choose("运行模式", offered("modes", form.mode, option{"", "Agent 默认模式"}), form.mode.Get, form.mode.Set, busy.Get).Style(st.Width(st.Fill), kit.Font(kit.SizeSmall))
			})
		})
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(16)).Children(func() {
			labels("允许此 Agent 接收 Biny 记忆", "还需开启聊天记忆。关闭后停止新注入，已发送的内容仍可能保留在外部历史中。")
			toggle("允许此 Agent 接收 Biny 记忆", form.memory.Get, form.memory.Set, busy.Get)
		})
		ui.Text("仅连接可信程序。外部 Agent 可访问本机文件；Biny 只能处理它主动发出的审批。").Style(about)
		blocked := func() bool { return busy.Get() || blank(form.command.Get()) }
		ui.Row().Style(st.Width(st.Fill), st.Wrap(true), st.Gap(8)).Children(func() {
			button("连接并保存", primary, func() { probe(true) }).Busy(busy).Disabled(blocked)
			button("测试连接", secondary, func() { probe(false) }).Busy(busy).Disabled(blocked)
			if e.group != nil {
				button("删除连接", secondary, p.remove).Disabled(busy)
			}
		})
	})
	ui.Show(func() bool { return message.Get() != "" }, func() {
		ui.DynamicOn(failed.Get, func(bad bool) {
			role, color := ui.RoleStatus, kit.Secondary
			if bad {
				role, color = ui.RoleAlert, kit.Red
			}
			ui.Text(message.Get).Role(role).Selectable().Style(st.Width(st.Fill), st.LineHeight(1.5), st.TextColor(color))
		})
	})
}
