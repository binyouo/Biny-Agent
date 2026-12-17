package settings

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo/ui"
)

type mcpEditor struct {
	original, revision string
	persisted          map[string][]string
	field              map[string]*ui.Signal[string]
	oauth              *ui.Signal[bool]
	env, headers       *ui.Signal[[]*mcpSecret]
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
func newMCPEditor(server doc, original, revision string) *mcpEditor {
	m := &mcpEditor{persisted: map[string][]string{"env": texts(server, "environmentKeys"), "headers": texts(server, "headerNames")}, original: original, revision: revision, field: map[string]*ui.Signal[string]{}, oauth: ui.NewSignal(fields(server, "oauth") != nil), env: mcpFields(texts(server, "environmentKeys")), headers: mcpFields(texts(server, "headerNames"))}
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
	m.field["args"] = ui.NewSignal(strings.Join(texts(server, "args"), "\n"))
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
		if args := get("args"); args != "" {
			out["args"] = parseMcpArguments(args)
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
		seen := map[string]bool{}
		for _, item := range items {
			key, value := strings.TrimSpace(item.key.Peek()), item.value.Peek()
			if key == "" && value == "" && !item.required {
				continue
			}
			if key == "" || seen[strings.ToLower(key)] {
				return nil, fmt.Errorf("请填写唯一的字段名")
			}
			seen[strings.ToLower(key)] = true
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
			if !seen[strings.ToLower(key)] {
				mutations = append(mutations, doc{"key": key, "action": "clear"})
			}
		}
		out[name] = mutations
	}
	return out, nil
}

func (c *Center) mcpPage() {
	project := ui.Untrack(c.hooks.project)
	snapshot := fetch[doc](c, "mcpSnapshot", project)
	work := c.task()
	editor := ui.NewSignal[*mcpEditor](nil)
	tab, query, detail, notice := ui.NewSignal("installed"), ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal("")
	catalog := newRemote[doc](c, "mcpCatalog", nil)
	changed := func(next doc) {
		snapshot.use(next)
		editor.Set(nil)
		tab.Set("installed")
		notice.Set(str(next, "saved", "message"))
		c.hooks.capabilities("tools", project)
	}
	login := ui.NewSignal("")
	cancel := func() {
		if id := login.Peek(); id != "" {
			login.Set("")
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
	open := func(server doc, original string) {
		notice.Set("")
		work.err.Set("")
		editor.Set(newMCPEditor(server, original, str(snapshot.value.Peek(), "configRevision")))
	}
	failure(snapshot.err.Get, snapshot.load)
	alert(work.err.Get)
	note(notice.Get)
	ui.Show(func() bool { return login.Get() != "" }, func() { button("取消登录", secondary, func() { cancel(); work.finish(nil) }) })
	ui.DynamicOn(editor.Get, func(m *mcpEditor) {
		if m != nil {
			extensionList(func() {
				m.form(work, func(test bool) {
					body, err := m.payload()
					if err != nil {
						work.err.Set(err.Error())
						return
					}
					notice.Set("")
					if test {
						work.run("test", func(result doc) {
							if yes(result, "success") {
								notice.Set(fmt.Sprintf("连接成功 · %d 个工具", len(list(result, "toolNames"))))
							} else {
								work.err.Set("连接失败 " + str(result, "error") + " " + str(result, "message"))
							}
						}, "mcpTestServer", project, body)
					} else {
						work.run("save", changed, "mcpUpsertServer", project, optional(m.original), body, m.revision)
					}
				}, func() { editor.Set(nil); work.err.Set(""); notice.Set("") })
			})
			return
		}
		extensionToolbar(func() {
			segmented("MCP 来源", []option{{"installed", "已配置"}, {"market", "服务目录"}}, tab.Get, func(v string) {
				tab.Set(v)
				if v == "market" && !catalog.ready.Peek() {
					catalog.load()
				}
			}, never)
			searchBox("搜索 MCP", "名称或工具", query).Style(kit.Grow)
			iconButton("refresh", "刷新 MCP", secondary, func() {
				if tab.Peek() == "market" {
					work.run("market", catalog.use, "mcpRefreshCatalog")
				} else {
					snapshot.load()
				}
			}).Disabled(work.busy)
			button("添加服务器", primary, func() { open(nil, "") }).Disabled(blocked)
		})
		extensionList(func() {
			ui.Dynamic(func() {
				data := snapshot.get()
				revision := str(data, "configRevision")
				if tab.Get() == "market" {
					failure(catalog.err.Get, catalog.load)
					note(str(catalog.get(), "error"))
					for _, entry := range list(catalog.get(), "entries") {
						if !matchesQuery(query.Get(), str(entry, "name"), str(entry, "description")) {
							continue
						}
						form(func() {
							ui.Text(str(entry, "name"))
							note(str(entry, "description"))
							for _, method := range list(entry, "installations") {
								button("配置 "+str(method, "name"), secondary, func() {
									item := put(fields(method), str(entry, "name"), "name")
									open(put(item, str(entry, "description"), "description"), "")
								}).Disabled(blocked)
							}
						})
					}
					if len(list(catalog.get(), "entries")) == 0 {
						note("暂无服务，点击刷新 MCP 获取目录。")
					}
					return
				}
				count := 0
				for _, raw := range list(data, "servers") {
					server := fields(raw)
					name := str(server, "name")
					if !matchesQuery(query.Get(), name, str(server, "description"), strings.Join(texts(server, "toolNames"), " ")) {
						continue
					}
					count++
					form(func() {
						extensionToolbar(func() {
							labels(name, str(server, "description"))
							state := str(server, "state")
							status := map[string]string{"connected": "已连接", "connecting": "连接中", "not-started": "未启动", "disabled": "已停用", "disconnected": "已断开"}[state]
							pill(status, "")
							if !yes(server, "builtin") {
								toggle("启用 "+name, fixed(yes(server, "enabled")), func(on bool) { work.run("enable", changed, "mcpSetEnabled", project, name, on, revision) }, blocked)
							}
						})
						note(str(server, "lastError"))
						extensionToolbar(func() {
							button(fmt.Sprintf("详情 · %d 个工具", len(list(server, "toolNames"))), secondary, func() {
								if detail.Peek() == name {
									detail.Set("")
								} else {
									detail.Set(name)
								}
							})
							if yes(server, "enabled") {
								button("重新连接", quiet, func() {
									work.run("connect", func(any) { snapshot.load(); c.hooks.capabilities("tools", project) }, "mcpReconnect", project, name)
								}).Disabled(blocked)
							}
							if has(server, "oauth") || yes(server, "authRequired") {
								button("登录授权", secondary, func() { startLogin(name) }).Disabled(blocked)
								button("退出授权", quiet, func() { work.run("logout", changed, "mcpLogout", project, name) }).Disabled(blocked)
							}
							if !yes(server, "builtin") && str(server, "transport") != "in-process" {
								button("编辑", quiet, func() { open(server, name) }).Disabled(blocked)
								button("删除", quietDanger, func() {
									c.ask(question{title: "删除 " + name + "？", text: "将移除服务器配置和已保存的连接参数。", action: "删除", yes: func() { work.run("delete", changed, "mcpDeleteServer", project, name, revision) }})
								}).Disabled(blocked)
							}
						})
						ui.Show(func() bool { return detail.Get() == name }, func() {
							note(str(server, "commandOrUrl"))
							note(strings.Join(texts(server, "toolNames"), " · "))
							note(strings.Join(texts(server, "promptNames"), " · "))
							if yes(server, "hasResources") {
								extra := fetch[doc](c, "mcpDetails", project, name)
								failure(extra.err.Get, extra.load)
								ui.Dynamic(func() {
									for _, r := range list(extra.get(), "resources") {
										note(str(r, "name") + "  " + str(r, "uri"))
									}
								})
							}
						})
					})
				}
				if count == 0 {
					note("没有匹配的服务器")
				}
			})
		})
	})
}

func (m *mcpEditor) form(work *task, submit func(bool), cancel func()) {
	f := m.field
	field := func(key, label, hint string) { note(label); input(label, hint, f[key]) }
	form(func() {
		field("name", "服务器名称", "例如 docs")
		field("description", "说明", "选填")
		segmented("连接方式", []option{{"stdio", "本地命令"}, {"remote", "远程服务"}}, f["transport"].Get, f["transport"].Set, work.busy)
		ui.Show(func() bool { return f["transport"].Get() == "stdio" }, func() {
			field("command", "命令", "可执行文件路径或命令名")
			note("参数")
			textArea("参数", "每行一个参数，含空格的路径写在同一行", f["args"])
			field("cwd", "工作目录", "默认使用项目目录")
			segmented("标准错误", []option{{"ignore", "忽略"}, {"inherit", "继承"}, {"pipe", "捕获"}}, f["stderr"].Get, f["stderr"].Set, work.busy)
		}, func() {
			field("url", "服务器地址", "https://example.com/mcp")
			segmented("传输协议", []option{{"streamable-http", "Streamable HTTP"}, {"sse", "SSE"}}, f["remoteProtocol"].Get, f["remoteProtocol"].Set, work.busy)
			switchRow("使用 OAuth 登录", "保存后在服务器列表中授权", m.oauth.Get, m.oauth.Set, work.busy)
			ui.Show(m.oauth, func() {
				field("clientId", "Client ID", "可留空")
				field("scopes", "Scopes", "多个权限用空格分隔")
				field("redirectPort", "回调端口", "默认自动分配")
			})
		})
		for _, group := range []struct {
			label string
			items *ui.Signal[[]*mcpSecret]
		}{{"环境变量", m.env}, {"请求头", m.headers}} {
			button("添加"+group.label, secondary, func() {
				group.items.Set(append(group.items.Peek(), &mcpSecret{ui.NewSignal(""), ui.NewSignal(""), false, false}))
			})
			ui.Dynamic(func() {
				for _, s := range group.items.Get() {
					extensionToolbar(func() {
						input(group.label+"名称", "名称", s.key).Style(kit.Grow).Disabled(s.saved)
						hint := "值"
						if s.saved {
							hint = "留空保留原值"
						}
						if s.required {
							hint = "必填"
						}
						input(group.label+"值", hint, s.value).Password(true).Style(kit.Grow)
						if !s.required {
							button("移除", quietDanger, func() {
								group.items.Set(slices.DeleteFunc(slices.Clone(group.items.Peek()), func(item *mcpSecret) bool { return item == s }))
							})
						}
					})
				}
			})
		}
		field("startupTimeoutMs", "启动超时（毫秒）", "30000")
		field("timeoutMs", "请求超时（毫秒）", "默认")
		extensionToolbar(func() {
			button("取消", quiet, cancel).Disabled(work.busy)
			button("测试连接", secondary, func() { submit(true) }).Disabled(work.busy)
			button("保存服务器", primary, func() { submit(false) }).Disabled(work.busy)
		})
	})
}

// parseMcpArguments 与 Electron 版一致：多行按行拆，单行按空白拆，忽略空行。
func parseMcpArguments(value string) []string {
	var lines []string
	for _, line := range strings.Split(strings.ReplaceAll(value, "\r\n", "\n"), "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			lines = append(lines, trimmed)
		}
	}
	if len(lines) <= 1 {
		if len(lines) == 0 {
			return []string{}
		}
		return strings.Fields(lines[0])
	}
	return lines
}
