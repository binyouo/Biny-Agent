package settings

import (
	"fmt"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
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
	notice := ui.NewSignal("")
	extensionPath := ui.NewSignal("")
	alert(func() string { return work.err.Get() })
	ui.Show(func() bool { return notice.Get() != "" }, func() {
		ui.Text(notice).Role(ui.RoleStatus).Style(caption, st.TextColor(kit.Green))
	})
	section("Agent 浏览器", func() {
		note("Agent 使用独立的浏览器窗口，与原版共用登录状态。项目浏览器的网站数据单独保存。")
		extensionToolbar(func() {
			for _, site := range []struct{ label, url, purpose string }{{"登录 Google", "https://www.google.com/", "google"}, {"登录小红书", "https://www.xiaohongshu.com/", "xiaohongshu"}, {"网页访问登录", "https://www.google.com/", "webfetch"}} {
				button(site.label, secondary, func() { work.run("login", func(any) {}, "openBrowser", site.url, site.purpose) }).Disabled(work.busy)
			}
		})
		c.browserEnvironments(work, notice)
	})
	section("Chrome 扩展", func() {
		status := fetch[doc](c, "browserRelayStatus")
		// 在 Chrome 里装好或停用扩展后，这里自己更新。
		poll(fixed(3*time.Second), func(done func()) {
			c.Client.Invoke(func(next doc, err error) {
				if err == nil {
					status.use(next)
				}
				done()
			}, "browserRelayStatus")
		})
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
				refreshButton("刷新连接状态", status.load, status.loading.Get)
			})
		})
		note("在 Chrome 扩展管理中开启开发者模式，加载扩展目录，再将配对地址粘贴到扩展。请勿分享配对地址。")
		ui.Show(func() bool { return extensionPath.Get() != "" }, func() {
			ui.Column().Style(st.Gap(4)).Children(func() {
				ui.Text("扩展目录").Style(faint)
				ui.Text(extensionPath).Selectable().Style(caption, st.SingleLine(true), st.TextColor(kit.Secondary))
			})
		})
		rows(func() {
			row("安装扩展", "开启开发者模式后加载扩展目录。", func() {
				ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(6)).Children(func() {
					button("打开扩展目录", secondary, func() {
						work.run("install", func(result doc) {
							if path := str(result, "extensionPath"); path != "" {
								extensionPath.Set(path)
							}
							notice.Set("扩展目录已打开。在 Chrome 中开启开发者模式，选择「加载已解压的扩展程序」并加载此目录。")
							refresh(result)
						}, "browserRelayInstall")
					}).Disabled(work.busy)
					button("打开扩展管理", secondary, func() {
						work.run("chrome", func(result any) {
							notice.Set("Chrome 扩展管理已打开。加载扩展后，继续复制配对地址。")
							refresh(result)
						}, "browserRelayOpenChrome")
					}).Disabled(work.busy)
				})
			})
			pair := func(reset bool) {
				work.run("pair", func(result doc) {
					if path := str(result, "extensionPath"); path != "" {
						extensionPath.Set(path)
					}
					status.load()
					if reset {
						notice.Set("新配对地址已复制，旧配对地址已失效。请在各 Chrome 配置的扩展设置中重新连接。")
					} else {
						notice.Set("配对地址已复制。在扩展设置中粘贴地址，选择「保存并连接」。")
					}
				}, "browserRelaySetup", reset)
			}
			row("配对", "复制地址后粘贴到扩展设置，然后保存并连接。", func() {
				ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(4)).Children(func() {
					button("复制配对地址", secondary, func() { pair(false) }).Disabled(work.busy)
					squareButton("refresh", "重新配对", quiet, func() {
						c.ask(question{title: "重新生成配对地址？", text: "重新生成会断开全部 Chrome 配置，旧配对地址立即失效。继续并复制新地址？", action: "确认并复制新地址", yes: func() { pair(true) }})
					}).Disabled(work.busy)
					plainButton("", "断开连接", quietDanger, func() {
						c.ask(question{title: "撤销全部连接？", text: "撤销会断开全部 Chrome 配置，旧配对地址立即失效。确认撤销？", action: "确认撤销", yes: func() {
							work.run("disconnect", func(result any) {
								notice.Set("连接已撤销，旧配对地址已失效。")
								refresh(result)
							}, "browserRelayDisconnect")
						}})
					}).Disabled(work.busy)
				})
			})
		})
	})
}

func (c *Center) browserEnvironments(work *task, notice *ui.Signal[string]) {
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
					squareButton("edit", "编辑环境 "+name, quiet, func() { editing.Set(profile) }).Disabled(work.busy)
					remove := func(action, method, done string) func() {
						return func() {
							c.ask(question{title: action + "环境「" + name + "」？", text: "此操作会移除环境中的网站数据，无法撤销。", action: action, yes: func() {
								work.run("profile", func(result any) { notice.Set(done); changed(result) }, method, id)
							}})
						}
					}
					button("复制登录状态", quiet, func() {
						c.ask(question{title: "替换「" + name + "」的登录状态？", text: "会用默认环境的 Cookie 替换「" + name + "」现有的 Cookie。", action: "替换", yes: func() {
							work.run("profile", func(result doc) {
								text := fmt.Sprintf("已复制 %d 个 Cookie 到「%s」", int(num(result, "imported")), name)
								if failed := int(num(result, "failed")); failed > 0 {
									text += fmt.Sprintf("，%d 个未能写入", failed)
								}
								notice.Set(text + "。")
							}, "browserEnvironmentImportCookies", "default", id)
						}})
					}).Label("把默认环境的登录状态复制到 " + name).Disabled(work.busy)
					button("清空数据", quiet, remove("清空", "browserEnvironmentClear", "已清空「"+name+"」的网站数据。")).Label("清空环境 " + name).Disabled(work.busy)
					squareButton("trash", "删除环境 "+name, quietDanger, remove("删除", "browserEnvironmentDelete", "已删除「"+name+"」。")).Disabled(work.busy)
				})
			}
		})
	})
	ui.Dynamic(func() {
		v := editing.Get()
		if v == nil {
			iconButton("add", "新建浏览器环境", secondary, func() { editing.Set(doc{"proxy": doc{"mode": "system"}}) }).Disabled(work.busy).Style(st.AlignSelf(st.Start))
			return
		}
		name, mode := ui.NewSignal(str(v, "name")), ui.NewSignal(str(v, "proxy", "mode"))
		rules, bypass := ui.NewSignal(str(v, "proxy", "proxyRules")), ui.NewSignal(str(v, "proxy", "proxyBypassRules"))
		form(func() {
			input("环境名称", "环境名称", name)
			segmented("代理模式", []option{{"system", "系统代理"}, {"direct", "直连"}, {"fixed_servers", "手动代理"}}, mode.Get, mode.Set, never).Style(st.AlignSelf(st.Start))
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
