package settings

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type mcpEditor struct {
	work     *task
	notice   *ui.Signal[string]
	original string
	// server 是打开编辑器时的配置，保存前用来发现别处的改动。
	server       doc
	args         []string
	persisted    map[string][]string
	field        map[string]*ui.Signal[string]
	oauth        *ui.Signal[bool]
	env, headers *ui.Signal[[]*mcpSecret]
	edited       *ui.Signal[bool]
}
type mcpSecret struct {
	key, value      *ui.Signal[string]
	saved, required bool
}

func mcpFields(names []string) *ui.Signal[[]*mcpSecret] {
	var items []*mcpSecret
	for _, key := range names {
		items = append(items, &mcpSecret{ui.NewSignal(key), ui.NewSignal(""), true, false})
	}
	return ui.NewSignalFunc(items, nil)
}

func newMCPEditor(server doc, original string) *mcpEditor {
	m := &mcpEditor{
		persisted: map[string][]string{"env": texts(server, "environmentKeys"), "headers": texts(server, "headerNames")},
		original:  original,
		server:    server,
		args:      append([]string{}, texts(server, "args")...),
		field:     map[string]*ui.Signal[string]{},
		oauth:     ui.NewSignal(fields(server, "oauth") != nil),
		env:       mcpFields(texts(server, "environmentKeys")),
		headers:   mcpFields(texts(server, "headerNames")),
		edited:    ui.NewSignal(false),
	}
	for _, key := range []string{"name", "description", "transport", "remoteProtocol", "command", "cwd", "url", "stderr", "startupTimeoutMs", "timeoutMs"} {
		value := ""
		if v := server[key]; v != nil {
			value = fmt.Sprint(v)
		}
		m.field[key] = ui.NewSignal(value)
	}
	for key, value := range map[string]string{"transport": "stdio", "remoteProtocol": "streamable-http", "stderr": "ignore"} {
		if m.field[key].Peek() == "" {
			m.field[key] = ui.NewSignal(value)
		}
	}
	if target := str(server, "commandOrUrl"); target != "" {
		key := "command"
		if str(server, "transport") == "remote" {
			key = "url"
		}
		m.field[key] = ui.NewSignal(target)
	}
	m.field["args"] = ui.NewSignal(mcpArgumentsText(m.args))
	m.field["clientId"] = ui.NewSignal(str(server, "oauth", "clientId"))
	m.field["scopes"] = ui.NewSignal(strings.Join(texts(server, "oauth", "scopes"), " "))
	port := ""
	if has(server, "oauth", "redirectPort") {
		port = formatNumber(num(server, "oauth", "redirectPort"))
	}
	m.field["redirectPort"] = ui.NewSignal(port)
	for _, param := range list(server, "parameters") {
		m.env.Set(append(m.env.Peek(), &mcpSecret{ui.NewSignal(str(param, "key")), ui.NewSignal(""), false, yes(param, "required")}))
	}
	return m
}

func (m *mcpEditor) markEdited() { m.edited.Set(true) }

func (m *mcpEditor) payload() (doc, error) {
	get := func(key string) string { return strings.TrimSpace(m.field[key].Peek()) }
	if get("name") == "" {
		return nil, fmt.Errorf("请输入服务器名称")
	}
	out := doc{"name": get("name"), "transport": get("transport"), "args": []string{}}
	optionalField := func(key string) {
		if get(key) != "" {
			out[key] = get(key)
		}
	}
	optionalField("description")
	for _, key := range []string{"startupTimeoutMs", "timeoutMs"} {
		if get(key) != "" {
			v, err := strconv.Atoi(get(key))
			if err != nil || v < 1000 || v > 600000 {
				return nil, fmt.Errorf("超时时间应为 1000 到 600000 毫秒")
			}
			out[key] = v
		}
	}
	if get("transport") == "stdio" {
		if get("command") == "" {
			return nil, fmt.Errorf("请输入可执行命令")
		}
		for _, key := range []string{"command", "cwd", "stderr"} {
			optionalField(key)
		}
		if out["args"] = m.args; m.field["args"].Peek() != mcpArgumentsText(m.args) {
			out["args"] = parseMcpArguments(get("args"))
		}
	} else {
		if get("url") == "" {
			return nil, fmt.Errorf("请输入服务器地址")
		}
		out["url"] = get("url")
		out["remoteProtocol"] = get("remoteProtocol")
		if m.oauth.Peek() {
			auth := doc{}
			if id := get("clientId"); id != "" {
				auth["clientId"] = id
			}
			if scopes := get("scopes"); scopes != "" {
				auth["scopes"] = strings.Fields(scopes)
			}
			if port := get("redirectPort"); port != "" {
				n, err := strconv.Atoi(port)
				if err != nil || n < 1024 || n > 65535 {
					return nil, fmt.Errorf("回调端口应在 1024 到 65535 之间")
				}
				auth["redirectPort"] = n
			}
			out["oauth"] = auth
		}
	}
	for name, items := range map[string][]*mcpSecret{"env": m.env.Peek(), "headers": m.headers.Peek()} {
		mutations := []doc{}
		seen, sent := map[string]bool{}, map[string]bool{}
		for _, item := range items {
			key, value := strings.TrimSpace(item.key.Peek()), item.value.Peek()
			if key == "" && value == "" && !item.required {
				continue
			}
			// 请求头不区分大小写，环境变量区分。
			unique := key
			if name == "headers" {
				unique = strings.ToLower(key)
			}
			if key == "" || seen[unique] {
				return nil, fmt.Errorf("请填写唯一的字段名")
			}
			seen[unique], sent[key] = true, true
			switch {
			case value != "":
				mutations = append(mutations, doc{"key": key, "action": "set", "value": value})
			case item.saved:
				mutations = append(mutations, doc{"key": key, "action": "keep"})
			case item.required:
				return nil, fmt.Errorf("请填写 %s", key)
			}
		}
		for _, key := range m.persisted[name] {
			if !sent[key] {
				mutations = append(mutations, doc{"key": key, "action": "clear"})
			}
		}
		out[name] = mutations
	}
	return out, nil
}

func (c *Center) mcpPage() {
	ui.DynamicOn(c.hooks.project, c.mcpProject)
}

func (c *Center) mcpProject(project string) {
	snapshot := keep(c, "mcpSnapshot", func() *remote[doc] {
		return newRemote[doc](c, "mcpSnapshot", func() []any { return []any{project} })
	})
	ui.Current().After(0, snapshot.load)
	work := c.task()
	editor := c.mcpEditor
	tab, query, detailServer, notice := ui.NewSignal("installed"), ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal("")
	catalog := newRemote[doc](c, "mcpRefreshCatalog", nil)
	category := ui.NewSignal("")
	changed := func(next doc) {
		snapshot.use(next)
		tab.Set("installed")
		notice.Set(str(next, "saved", "message"))
		c.draft.reload()
		c.hooks.capabilities("tools", project)
	}
	login, loginServer := ui.NewSignal(""), ui.NewSignal("")
	cancel := func() {
		if id := login.Peek(); id != "" {
			login.Set("")
			loginServer.Set("")
			c.Client.Run(c.Fail, "mcpLoginCancel", id)
		}
	}
	closed := false
	ui.OnCleanup(func() { closed = true; cancel() })
	startLogin := func(name string) {
		work.run("login", func(data doc) {
			id := str(data, "id")
			if closed {
				c.Client.Run(c.Fail, "mcpLoginCancel", id)
				return
			}
			login.Set(id)
			loginServer.Set(name)
			c.Client.Invoke(func(_ any, err error) {
				if login.Peek() != id {
					return
				}
				if err != nil {
					cancel()
					work.finish(err)
					return
				}
				if !work.start("auth") {
					cancel()
					return
				}
				c.Client.Invoke(func(next doc, err error) {
					if login.Peek() != id {
						return
					}
					cancel()
					work.finish(err)
					if err == nil {
						changed(next)
					}
				}, "mcpLoginFinish", project, name, id)
			}, "openExternal", str(data, "url"))
		}, "mcpLoginStart", project, name)
	}
	blocked := func() bool {
		return work.busy() || login.Get() != "" || !snapshot.ready.Get() || snapshot.loading.Get()
	}
	// write 读到最新配置后再写入。其他设置的保存也会推进配置版本，不该让这里的操作失败。check 可以拒绝写入。
	write := func(t *task, name string, check func(latest doc) error, done func(doc), method string, extra ...any) {
		t.run(name, func(latest doc) {
			if check != nil {
				if err := check(latest); err != nil {
					t.err.Set(err.Error())
					return
				}
			}
			t.run(name, done, method, append(extra, str(latest, "configRevision"))...)
		}, "mcpSnapshot", project)
	}
	open := func(server doc, original string) {
		notice.Set("")
		work.err.Set("")
		m := newMCPEditor(server, original)
		m.work, m.notice = c.task(), ui.NewSignal("")
		editor.Set(m)
	}

	extensionToolbar(func() {
		segmented("MCP 来源", []option{{"installed", "已配置"}, {"market", "服务目录"}}, tab.Get, func(v string) {
			tab.Set(v)
			if v != "market" || catalog.ready.Peek() || catalog.loading.Peek() {
				return
			}
			// 这次启动读取过的目录直接显示，第一次打开时才联网。
			if known := fields(snapshot.value.Peek(), "catalog"); len(list(known, "entries")) > 0 {
				catalog.use(known)
			} else {
				catalog.load()
			}
		}, never)
		toolbarSearch("搜索 MCP", "名称或工具", query).Style(kit.Grow)
		refreshButton("刷新 MCP", func() {
			if tab.Peek() == "market" {
				catalog.load()
			} else {
				snapshot.load()
			}
		}, func() bool {
			return work.busy() || tab.Get() == "installed" && snapshot.loading.Get() || tab.Get() == "market" && catalog.loading.Get()
		})
		button("添加服务器", primary, func() { open(nil, "") }).Disabled(blocked)
	})
	ui.Show(func() bool { return tab.Get() == "market" }, func() {
		categoryFilter(func() []string { return texts(catalog.get(), "categories") }, category)
	})
	failure(snapshot.err.Get, snapshot.load)
	alert(work.err.Get)
	note(notice.Get)

	extensionList(func() {
		ui.Dynamic(func() {
			data := snapshot.get()
			filter, chosen := query.Get(), category.Get()
			if tab.Get() == "market" {
				failure(catalog.err.Get, catalog.load)
				if !catalog.ready.Get() {
					if catalog.err.Get() == "" {
						note("正在加载服务目录…")
					}
					return
				}
				if errMsg := str(catalog.get(), "error"); errMsg != "" {
					errorLine(errMsg)
				}
				entries := list(catalog.get(), "entries")
				if len(entries) == 0 {
					stateBox(func() {
						ui.Text("暂无服务目录").Style(stateTitle)
						note("点击刷新 MCP 获取可用服务。")
					})
					return
				}
				matched := 0
				ui.Column().Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
					for _, entry := range entries {
						entry := entry
						if chosen != "" && str(entry, "category") != chosen {
							continue
						}
						if !matchesQuery(filter, str(entry, "name"), str(entry, "description"), str(entry, "author"), str(entry, "category")) {
							continue
						}
						matched++
						form(func() {
							ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Wrap(true)).Children(func() {
								ui.Text(str(entry, "name")).Style(kit.Font(kit.SizeSettings), st.FontWeight(st.Semibold), st.TextColor(kit.Text))
								if cat := str(entry, "category"); cat != "" {
									pill(cat, "")
								}
								if author := str(entry, "author"); author != "" {
									pill(author, "")
								}
								if yes(entry, "verified") {
									pill("已验证", "ok")
								}
								if yes(entry, "featured") {
									pill("精选", "accent")
								}
							})
							note(str(entry, "description"))
							extensionToolbar(func() {
								for _, method := range list(entry, "installations") {
									method := method
									button("配置 "+str(method, "name"), secondary, func() {
										item := put(fields(method), str(entry, "name"), "name")
										open(put(item, str(entry, "description"), "description"), "")
									}).Disabled(blocked)
								}
								if page := cmp.Or(str(entry, "repositoryUrl"), str(entry, "websiteUrl")); page != "" {
									squareButton("external", "打开 "+str(entry, "name")+" 的项目页面", quiet, func() { c.OpenURL(page) })
								}
							})
						})
					}
				})
				if matched == 0 {
					stateBox(func() {
						ui.Text("没有匹配的服务").Style(stateTitle)
						note("换一个搜索词试试。")
					})
				}
				return
			}

			if !snapshot.ready.Get() {
				if snapshot.err.Get() == "" {
					note("正在读取 MCP 服务器…")
				}
				return
			}
			authorizing := loginServer.Get()
			count := 0
			ui.Column().Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
				for _, raw := range list(data, "servers") {
					server := fields(raw)
					name := str(server, "name")
					if !matchesQuery(filter, name, str(server, "description"), strings.Join(texts(server, "toolNames"), " ")) {
						continue
					}
					count++
					state := str(server, "state")
					enabled := yes(server, "enabled")
					builtin := yes(server, "builtin")
					authRequired := yes(server, "authRequired")
					hasOAuth := has(server, "oauth")
					form(func() {
						ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
							ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(4)).Children(func() {
								ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Wrap(true)).Children(func() {
									ui.Text(name).Style(kit.Font(kit.SizeSettings), st.FontWeight(st.Semibold), st.TextColor(kit.Text))
									pill(mcpStatus(server))
									if tr := mcpTransportLabel(server); tr != "" {
										pill(tr, "")
									}
								})
								if desc := str(server, "description"); desc != "" {
									ui.Text(desc).Style(caption, st.MaxLines(2))
								}
							})
							if !builtin {
								ui.Box().Style(st.NoShrink(true), st.MarginTop(px(1))).Children(func() {
									toggle("启用 "+name, fixed(enabled), func(on bool) { write(work, "enable", nil, changed, "mcpSetEnabled", project, name, on) }, blocked)
								})
							}
						})
						if cmdLine := mcpCommandText(server); cmdLine != "" {
							codeBar(cmdLine)
						}
						if lastErr := str(server, "lastError"); lastErr != "" {
							errorLine(lastErr)
						}
						ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(8)).Children(func() {
							ui.Row().Style(st.Align(st.Center), st.Gap(8), st.Wrap(true)).Children(func() {
								button(fmt.Sprintf("%d 个工具", len(list(server, "toolNames"))), quiet, func() {
									detailServer.Set(name)
								})
								if enabled && !builtin && state != "connected" && state != "connecting" {
									button("连接", quiet, func() {
										work.run("connect", func(any) { snapshot.load(); c.hooks.capabilities("tools", project) }, "mcpReconnect", project, name)
									}).Disabled(blocked)
								}
								if enabled && (hasOAuth || authRequired) {
									if authorizing == name {
										button("取消登录", secondary, func() { cancel(); work.finish(nil) })
									} else {
										button("登录授权", quiet, func() { startLogin(name) }).Disabled(blocked)
										if hasOAuth {
											button("清除登录", quiet, func() { work.run("logout", changed, "mcpLogout", project, name) }).Disabled(blocked)
										}
									}
								}
							})
							if !builtin && str(server, "transport") != "in-process" {
								ui.Row().Style(st.Align(st.Center), st.Gap(4)).Children(func() {
									squareButton("edit", "编辑 "+name, quiet, func() { open(server, name) }).Disabled(blocked)
									squareButton("trash", "删除 "+name, quietDanger, func() {
										c.ask(question{title: "删除 " + name + "？", text: "将移除服务器配置和已保存的连接参数。", action: "删除", yes: func() { write(work, "delete", nil, changed, "mcpDeleteServer", project, name) }})
									}).Disabled(blocked)
								})
							}
						})
					})
				}
			})
			if count == 0 {
				stateBox(func() {
					ui.Row().Style(st.Align(st.Center), st.Gap(8), st.TextColor(kit.Secondary)).Children(func() {
						kit.Icon("server", 18)
						ui.Text("没有匹配的服务器").Style(stateTitle)
					})
					note("点击右上角「添加服务器」或切换服务目录配置新的 MCP 服务。")
				})
			}
		})
	})

	// MCP 服务器详情二级弹窗（工具 / 提示 / 资源）
	ui.DynamicOn(detailServer.Get, func(name string) {
		if name == "" {
			return
		}
		var server doc
		for _, raw := range list(snapshot.value.Peek(), "servers") {
			if s := fields(raw); str(s, "name") == name {
				server = s
				break
			}
		}
		if server == nil {
			return
		}
		closeDetail := func() { detailServer.Set("") }
		c.layer(detail{label: name + " 详情", width: 560, close: closeDetail}, func() {
			detailHeader(name, str(server, "description"), closeDetail)
			detailBody(func() {
				if cmdLine := mcpCommandText(server); cmdLine != "" {
					codeBar(cmdLine)
				}
				tools := texts(server, "toolNames")
				section(fmt.Sprintf("工具 (%d)", len(tools)), func() {
					if len(tools) == 0 {
						note("暂无可用工具")
						return
					}
					ui.Row().Style(st.Width(st.Fill), st.Gap(6), st.Wrap(true)).Children(func() {
						for _, tool := range tools {
							pill(tool, "")
						}
					})
				})
				prompts := texts(server, "promptNames")
				section(fmt.Sprintf("提示 (%d)", len(prompts)), func() {
					if len(prompts) == 0 {
						note("暂无可用提示")
						return
					}
					ui.Row().Style(st.Width(st.Fill), st.Gap(6), st.Wrap(true)).Children(func() {
						for _, p := range prompts {
							pill(p, "")
						}
					})
				})
				if yes(server, "hasResources") {
					extra := fetch[doc](c, "mcpDetails", project, name)
					failure(extra.err.Get, extra.load)
					ui.Dynamic(func() {
						resources := list(extra.get(), "resources")
						ready, failed := extra.ready.Get(), extra.err.Get() != ""
						section(fmt.Sprintf("资源 (%d)", len(resources)), func() {
							if len(resources) == 0 {
								if ready {
									note("暂无可用资源")
								} else if !failed {
									note("正在读取资源…")
								}
								return
							}
							ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
								for _, r := range resources {
									ui.Text(str(r, "name") + "  " + str(r, "uri")).Selectable().Style(caption)
								}
							})
						})
					})
				}
			})
			detailFooter(func() {
				button("关闭", secondary, closeDetail)
			})
		})
	})

	// MCP 编辑器作为独立二级弹窗，填完点自己的「保存」才写入，半填的配置不会被自动保存。
	ui.DynamicOn(editor.Get, func(m *mcpEditor) {
		if m == nil {
			return
		}
		title := "添加服务器"
		if m.original != "" {
			title = "编辑 " + m.original
		}
		closeEditor := func() {
			if m.work.busy() {
				return
			}
			if m.edited.Peek() {
				c.ask(question{
					title:  "放弃未保存的服务器配置？",
					text:   "当前表单中填写的内容将会丢失。",
					action: "放弃",
					yes: func() {
						if editor.Peek() == m {
							editor.Set(nil)
						}
					},
				})
				return
			}
			if editor.Peek() == m {
				editor.Set(nil)
			}
		}
		submit := func(test bool) {
			body, err := m.payload()
			m.notice.Set("")
			if err != nil {
				m.work.err.Set(err.Error())
				return
			}
			if test {
				m.work.run("test", func(result doc) {
					if yes(result, "success") {
						m.notice.Set(fmt.Sprintf("连接成功 · %d 个工具", len(list(result, "toolNames"))))
					} else {
						m.work.err.Set(strings.TrimSpace("连接失败 " + str(result, "error") + " " + str(result, "message")))
					}
				}, "mcpTestServer", project, body, optional(m.original))
			} else {
				write(m.work, "save", m.conflict, func(next doc) {
					changed(next)
					if editor.Peek() == m {
						editor.Set(nil)
					}
				}, "mcpUpsertServer", project, optional(m.original), body)
			}
		}
		c.layer(detail{label: title, width: 640, busy: m.work.busy, edited: m.edited.Get, close: closeEditor}, func() {
			detailHeader(title, "配置本地命令行或远程 MCP 服务器连接参数", closeEditor)
			detailBody(func() {
				if m.original == "" {
					ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
						note("剪贴板里有 mcpServers 配置时，可以直接填入。")
						iconButton("copy", "从剪贴板导入", secondary, func() {
							imported, more, err := mcpFromClipboard(ui.Current().Clipboard().Text())
							if err != nil {
								m.notice.Set("")
								m.work.err.Set(err.Error())
								return
							}
							imported.work, imported.notice = c.task(), ui.NewSignal("已填入剪贴板里的配置，请检查后保存。")
							if more {
								imported.notice.Set("剪贴板里有多个服务器，已填入第一个，请检查后保存。")
							}
							editor.Set(imported)
						}).Disabled(m.work.busy)
					})
				}
				m.form()
			}).Disabled(func() bool { return m.work.doing("save") })
			ui.Show(func() bool { return m.work.err.Get() != "" || m.notice.Get() != "" }, func() {
				ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Padding(10, 20), st.Gap(6), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
					ui.Show(func() bool { return m.work.err.Get() != "" }, func() {
						ui.Row().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(6), st.TextColor(kit.Red)).Children(func() {
							ui.Box().Style(st.NoShrink(true), st.MarginTop(2)).Children(func() { kit.Icon("warning", 13) })
							ui.Text(m.work.err.Get).Selectable().Style(kit.Grow, kit.Font(12), st.LineHeight(1.45), st.TextColor(kit.Red))
						})
					})
					ui.Show(func() bool { return m.notice.Get() != "" }, func() {
						ui.Text(m.notice.Get).Role(ui.RoleStatus).Style(kit.Font(12), st.LineHeight(1.45), st.TextColor(kit.Green))
					})
				})
			})
			detailFooter(func() {
				button("取消", quiet, closeEditor).Disabled(m.work.busy)
				button("测试连接", secondary, func() { submit(true) }).Disabled(m.work.busy)
				button("保存服务器", primary, func() { submit(false) }).Disabled(m.work.busy).Busy(func() bool { return m.work.doing("save") })
			})
		})
	})
}

func mcpStatus(server doc) (string, string) {
	state := str(server, "state")
	enabled := yes(server, "enabled")
	if !enabled || state == "disabled" {
		return "已停用", ""
	}
	if yes(server, "authRequired") {
		return "需要登录", "warn"
	}
	switch state {
	case "connected":
		return "已连接", "ok"
	case "connecting":
		return "连接中", "accent"
	case "failed", "error", "disconnected":
		return "连接失败", "error"
	case "not-started":
		return "待连接", ""
	default:
		return "未连接", "warn"
	}
}

func mcpTransportLabel(server doc) string {
	transport := str(server, "transport")
	if yes(server, "builtin") || transport == "in-process" {
		return "内置"
	}
	switch transport {
	case "stdio":
		return "Stdio"
	case "remote":
		if strings.EqualFold(str(server, "remoteProtocol"), "sse") {
			return "SSE"
		}
		return "HTTP"
	default:
		return ""
	}
}

func mcpCommandText(server doc) string {
	target := strings.TrimSpace(str(server, "commandOrUrl"))
	if target == "" {
		return ""
	}
	if str(server, "transport") == "stdio" {
		if args := texts(server, "args"); len(args) > 0 {
			return target + " " + strings.Join(args, " ")
		}
	}
	return target
}

func (m *mcpEditor) form() {
	f, work := m.field, m.work
	fieldGroup := func(label string, body func()) {
		ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
			ui.Text(label).Style(kit.Font(12), st.FontWeight(st.Medium), st.TextColor(kit.Secondary))
			body()
		})
	}
	textInput := func(key, label, hint string) {
		fieldGroup(label, func() {
			input(label, hint, f[key]).OnChange(m.markEdited)
		})
	}
	ui.Column().Style(st.Width(st.Fill), st.Gap(14)).Children(func() {
		textInput("name", "服务器名称", "例如 docs")
		textInput("description", "说明", "选填")
		fieldGroup("连接方式", func() {
			segmented("连接方式", []option{{"stdio", "本地命令"}, {"remote", "远程服务"}}, f["transport"].Get, func(v string) {
				f["transport"].Set(v)
				m.markEdited()
			}, work.busy).Style(st.AlignSelf(st.Start))
		})
		ui.Show(func() bool { return f["transport"].Get() == "stdio" }, func() {
			ui.Column().Style(st.Width(st.Fill), st.Gap(14)).Children(func() {
				textInput("command", "命令", "可执行文件路径或命令名")
				fieldGroup("参数", func() {
					textArea("参数", "每行一个参数。只写一行时按空格拆分，含空格的路径用引号括起来", f["args"]).OnChange(m.markEdited)
				})
				textInput("cwd", "工作目录", "默认使用项目目录")
				fieldGroup("标准错误", func() {
					segmented("标准错误", []option{{"ignore", "忽略"}, {"inherit", "继承"}, {"pipe", "捕获"}}, f["stderr"].Get, func(v string) {
						f["stderr"].Set(v)
						m.markEdited()
					}, work.busy).Style(st.AlignSelf(st.Start))
				})
			})
		}, func() {
			ui.Column().Style(st.Width(st.Fill), st.Gap(14)).Children(func() {
				textInput("url", "服务器地址", "https://example.com/mcp")
				fieldGroup("传输协议", func() {
					segmented("传输协议", []option{{"streamable-http", "Streamable HTTP"}, {"sse", "SSE"}}, f["remoteProtocol"].Get, func(v string) {
						f["remoteProtocol"].Set(v)
						m.markEdited()
					}, work.busy).Style(st.AlignSelf(st.Start))
				})
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(16)).Children(func() {
					labels("使用 OAuth 登录", "保存后在服务器列表中授权")
					toggle("使用 OAuth 登录", m.oauth.Get, func(on bool) {
						m.oauth.Set(on)
						m.markEdited()
					}, work.busy)
				})
				ui.Show(m.oauth, func() {
					ui.Column().Style(st.Width(st.Fill), st.Gap(14)).Children(func() {
						textInput("clientId", "Client ID", "可留空")
						textInput("scopes", "Scopes", "多个权限用空格分隔")
						textInput("redirectPort", "回调端口", "默认自动分配")
					})
				})
			})
		})
		for _, group := range []struct {
			label string
			items *ui.Signal[[]*mcpSecret]
		}{{"环境变量", m.env}, {"请求头", m.headers}} {
			group := group
			ui.Column().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(8)).Children(func() {
					ui.Text(group.label).Style(kit.Font(12), st.FontWeight(st.Medium), st.TextColor(kit.Secondary))
					button("添加"+group.label, quiet, func() {
						group.items.Set(append(group.items.Peek(), &mcpSecret{ui.NewSignal(""), ui.NewSignal(""), false, false}))
						m.markEdited()
					})
				})
				ui.Dynamic(func() {
					for _, s := range group.items.Get() {
						s := s
						extensionToolbar(func() {
							input(group.label+"名称", "名称", s.key).OnChange(m.markEdited).Style(kit.Grow).Disabled(s.saved)
							hint := "值"
							if s.saved {
								hint = "留空保留原值"
							}
							if s.required {
								hint = "必填"
							}
							input(group.label+"值", hint, s.value).OnChange(m.markEdited).Password(true).Style(kit.Grow)
							if !s.required {
								squareButton("close", "移除这个"+group.label, quietDanger, func() {
									group.items.Set(slices.DeleteFunc(slices.Clone(group.items.Peek()), func(item *mcpSecret) bool { return item == s }))
									m.markEdited()
								})
							}
						})
					}
				})
			})
		}
		textInput("startupTimeoutMs", "启动超时（毫秒）", "30000")
		textInput("timeoutMs", "请求超时（毫秒）", "默认")
	})
}

var (
	mcpArgument = regexp.MustCompile(`(?:[^\s"']+|"[^"]*"|'[^']*'|["'])+`)
	mcpQuoted   = regexp.MustCompile(`"([^"]*)"|'([^']*)'`)
)

// parseMcpArguments 解析参数框，忽略空行：多行时一行一个参数，只有一行时按空格拆分，引号里的空格保留。
func parseMcpArguments(value string) []string {
	lines := []string{}
	for line := range strings.Lines(value) {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			lines = append(lines, trimmed)
		}
	}
	if len(lines) == 1 {
		lines = mcpArgument.FindAllString(lines[0], -1)
		for i, part := range lines {
			lines[i] = mcpQuoted.ReplaceAllString(part, "$1$2")
		}
		return lines
	}
	for i, line := range lines {
		if last := len(line) - 1; last > 0 && line[0] == line[last] && (line[0] == '"' || line[0] == '\'') {
			lines[i] = line[1:last]
		}
	}
	return lines
}

// mcpArgumentsText 是参数在编辑框里的写法。唯一的参数含空格时加引号，避免再次读取时被拆开。
func mcpArgumentsText(args []string) string {
	if len(args) != 1 || !strings.ContainsAny(args[0], " \t\n\"'") {
		return strings.Join(args, "\n")
	}
	if strings.Contains(args[0], `"`) {
		return "'" + args[0] + "'"
	}
	return `"` + args[0] + `"`
}

// conflict 检查编辑期间这台服务器有没有在别处改动过。连接状态的变化不算。
func (m *mcpEditor) conflict(latest doc) error {
	if m.original == "" {
		return nil
	}
	config := func(server any) doc {
		out := doc{}
		for _, key := range []string{"description", "transport", "remoteProtocol", "commandOrUrl", "args", "cwd", "stderr", "startupTimeoutMs", "timeoutMs", "environmentKeys", "headerNames", "oauth"} {
			if value := at(server, key); value != nil {
				out[key] = value
			}
		}
		return out
	}
	for _, server := range list(latest, "servers") {
		if str(server, "name") == m.original && same(config(server), config(m.server)) {
			return nil
		}
	}
	return fmt.Errorf("「%s」刚在别处改动过。请记下这里的修改，关闭后重新打开再编辑", m.original)
}

// mcpFromClipboard 读取其他客户端常用的 mcpServers 配置，取第一个服务器。more 表示后面还有。
func mcpFromClipboard(text string) (editor *mcpEditor, more bool, err error) {
	unknown := fmt.Errorf("剪贴板里没有可识别的 MCP 配置")
	var root map[string]json.RawMessage
	if json.Unmarshal([]byte(text), &root) != nil {
		return nil, false, unknown
	}
	servers := json.RawMessage(text)
	if nested, ok := root["mcpServers"]; ok {
		servers = nested
	}
	// 按书写顺序取，map 的顺序不固定。
	decoder := json.NewDecoder(bytes.NewReader(servers))
	if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
		return nil, false, unknown
	}
	for decoder.More() {
		key, err := decoder.Token()
		if err != nil {
			return nil, false, unknown
		}
		var value any
		if decoder.Decode(&value) != nil {
			return nil, false, unknown
		}
		config, ok := value.(map[string]any)
		if !ok {
			continue
		}
		if editor != nil {
			return editor, true, nil
		}
		server := doc{"name": key, "transport": "stdio", "commandOrUrl": str(config, "command")}
		if url := str(config, "url"); url != "" {
			server["transport"], server["commandOrUrl"] = "remote", url
		}
		if str(config, "transportProtocol") == "sse" || str(config, "type") == "sse" {
			server["remoteProtocol"] = "sse"
		}
		for _, key := range []string{"description", "args", "cwd", "stderr", "oauth", "startupTimeoutMs", "timeoutMs"} {
			if v := config[key]; v != nil {
				server[key] = v
			}
		}
		editor = newMCPEditor(server, "")
		for name, items := range map[string]*ui.Signal[[]*mcpSecret]{"env": editor.env, "headers": editor.headers} {
			values := fields(config, name)
			for _, key := range slices.Sorted(maps.Keys(values)) {
				if v, ok := values[key].(string); ok {
					items.Set(append(items.Peek(), &mcpSecret{ui.NewSignal(key), ui.NewSignal(v), false, false}))
				}
			}
		}
		editor.edited.Set(true)
	}
	if editor == nil {
		return nil, false, unknown
	}
	return editor, false, nil
}

// categoryFilter 在分类不止一个时显示筛选。
func categoryFilter(categories func() []string, chosen *ui.Signal[string]) {
	ui.Show(func() bool { return len(categories()) > 1 }, func() {
		choose("筛选分类", func() []option {
			out := []option{{"", "所有分类"}}
			for _, name := range categories() {
				out = append(out, option{name, name})
			}
			return out
		}, chosen.Get, chosen.Set, nil).Style(st.Width(px(180)))
	})
}
