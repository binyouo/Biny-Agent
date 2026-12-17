package settings

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

func (c *Center) browserPage() {
	project := ui.Untrack(c.hooks.project)
	initial := c.Prefs.Get("browser.search")
	if initial == "" {
		initial = "google"
	}
	engine := ui.NewSignal(initial)
	private := ui.NewSignal(c.Prefs.Bool("browser.private"))
	section("项目浏览器", func() {
		rows(func() {
			row("地址栏搜索引擎", "", func() {
				segmented("地址栏搜索引擎", []option{{"google", "Google"}, {"bing", "Bing"}}, engine.Get, func(v string) { engine.Set(v); c.Prefs.Set("browser.search", v) }, never)
			})
			switchRow("默认使用无痕标签页", "普通标签页按项目保存网站数据。", private.Get, func(v bool) { private.Set(v); c.Prefs.SetBool("browser.private", v) }, never)
			if project != "" && c.hooks.OpenBrowser != nil {
				row("当前项目", "", func() {
					if c.hooks.ClearBrowser != nil {
						button("清除网站数据", quiet, func() {
							c.ask(question{title: "清除当前项目的网站数据？", text: "会关闭普通标签页并清除登录状态、缓存和本地存储。其他项目不受影响。", action: "清除", yes: func() { c.hooks.ClearBrowser(project) }})
						})
					}
					button("打开浏览器", secondary, func() {
						c.RequestClose(func(ok bool) {
							if ok {
								c.hooks.OpenBrowser()
							}
						})
					})
				})
			}
		})
	})
	if !c.hooks.Shared {
		note("共享数据模式还支持 Agent 浏览器环境、网站登录和 Chrome 扩展配对。")
		return
	}
	work := c.task()
	alert(work.err.Get)
	section("Agent 浏览器", func() {
		note("Agent 使用独立的浏览器窗口，与原版共用登录状态。项目浏览器的网站数据单独保存。")
		extensionToolbar(func() {
			for _, site := range []struct{ label, url, purpose string }{{"登录 Google", "https://www.google.com/", "google"}, {"登录小红书", "https://www.xiaohongshu.com/", "xiaohongshu"}, {"网页访问登录", "https://www.google.com/", "webfetch"}} {
				button(site.label, secondary, func() { work.run("login", func(any) {}, "openBrowser", site.url, site.purpose) }).Disabled(work.busy)
			}
		})
		c.browserEnvironments(work)
	})
	section("Chrome 扩展", func() {
		status := fetch[doc](c, "browserRelayStatus")
		failure(status.err.Get, status.load)
		refresh := func(any) { status.load() }
		rows(func() {
			row("连接状态", "", func() {
				note(func() string {
					if !status.ready.Get() {
						return "正在检查…"
					}
					if !yes(status.get(), "running") {
						return "未启动"
					}
					if !yes(status.get(), "connected") {
						return "等待连接"
					}
					var names []string
					for _, b := range list(status.get(), "browsers") {
						names = append(names, str(b, "browserName"))
					}
					return "已连接 " + strings.Join(names, "、")
				})
				iconButton("refresh", "刷新连接状态", secondary, status.load).Disabled(status.loading.Get)
			})
		})
		note("在 Chrome 扩展管理中开启开发者模式，加载扩展目录，再将配对地址粘贴到扩展。请勿分享配对地址。")
		extensionToolbar(func() {
			button("打开扩展目录", secondary, func() { work.run("install", refresh, "browserRelayInstall") }).Disabled(work.busy)
			button("打开扩展管理", secondary, func() { work.run("chrome", refresh, "browserRelayOpenChrome") }).Disabled(work.busy)
			pair := func(reset bool) {
				work.run("pair", func(any) { status.load(); c.notify("浏览器", "配对地址已复制", false) }, "browserRelaySetup", reset)
			}
			button("复制配对地址", secondary, func() { pair(false) }).Disabled(work.busy)
			button("重新配对", quiet, func() {
				c.ask(question{title: "重新生成配对地址？", text: "原配对地址将失效。", action: "重新生成", yes: func() { pair(true) }})
			}).Disabled(work.busy)
			button("断开连接", quiet, func() { work.run("disconnect", refresh, "browserRelayDisconnect") }).Disabled(work.busy)
		})
	})
}

func (c *Center) browserEnvironments(work *task) {
	profiles := fetch[[]doc](c, "browserEnvironments")
	editing := ui.NewSignalFunc[doc](nil, nil)
	changed := func(any) { editing.Set(nil); profiles.load() }
	failure(profiles.err.Get, profiles.load)
	ui.Dynamic(func() {
		data := profiles.get()
		if len(data) == 0 {
			return
		}
		rows(func() {
			for _, profile := range data {
				id, name := str(profile, "id"), str(profile, "name")
				proxy := str(profile, "proxy", "mode")
				row(name, map[string]string{"system": "系统代理", "direct": "直连", "fixed_servers": "手动代理"}[proxy], func() {
					if id == "default" {
						return
					}
					button("编辑", quiet, func() { editing.Set(profile) }).Disabled(work.busy)
					for _, op := range []struct{ label, method string }{{"清空", "browserEnvironmentClear"}, {"删除", "browserEnvironmentDelete"}} {
						button(op.label, quiet, func() {
							c.ask(question{title: op.label + "环境「" + name + "」？", text: "此操作会移除环境中的网站数据，无法撤销。", action: op.label, yes: func() { work.run("profile", changed, op.method, id) }})
						}).Disabled(work.busy)
					}
				})
			}
		})
	})
	ui.Dynamic(func() {
		v := editing.Get()
		if v == nil {
			button("新建浏览器环境", secondary, func() { editing.Set(doc{"proxy": doc{"mode": "system"}}) }).Disabled(work.busy)
			return
		}
		name, mode := ui.NewSignal(str(v, "name")), ui.NewSignal(str(v, "proxy", "mode"))
		rules, bypass := ui.NewSignal(str(v, "proxy", "proxyRules")), ui.NewSignal(str(v, "proxy", "proxyBypassRules"))
		form(func() {
			input("环境名称", "环境名称", name)
			segmented("代理模式", []option{{"system", "系统代理"}, {"direct", "直连"}, {"fixed_servers", "手动代理"}}, mode.Get, mode.Set, never)
			ui.Show(func() bool { return mode.Get() == "fixed_servers" }, func() {
				input("代理规则", "例如 http://127.0.0.1:8080", rules)
				input("不使用代理的地址", "例如 localhost,127.0.0.1", bypass)
			})
			extensionToolbar(func() {
				button("保存环境", secondary, func() {
					proxy := doc{"mode": mode.Peek()}
					if mode.Peek() == "fixed_servers" {
						proxy["proxyRules"] = rules.Peek()
						proxy["proxyBypassRules"] = bypass.Peek()
					}
					body := doc{"name": name.Peek(), "proxy": proxy}
					if id := str(v, "id"); id != "" {
						work.run("profile", changed, "browserEnvironmentUpdate", id, body)
					} else {
						work.run("profile", changed, "browserEnvironmentCreate", body)
					}
				}).Disabled(func() bool {
					return work.busy() || strings.TrimSpace(name.Get()) == "" || mode.Get() == "fixed_servers" && strings.TrimSpace(rules.Get()) == ""
				})
				button("取消", quiet, func() { editing.Set(nil) }).Disabled(work.busy)
			})
		})
	})
}
