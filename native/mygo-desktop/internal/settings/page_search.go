package settings

import (
	"encoding/json"
	"strconv"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

func (c *Center) webSearchPage() {
	d := c.draft
	section("搜索引擎", func() {
		rows(func() {
			row("选择搜索引擎", "", func() {
				segmented("搜索引擎", []option{{"google", "Google"}, {"xiaohongshu", "小红书"}}, func() string { return str(d.get("webSearch", "provider")) }, func(v string) { d.set(v, "webSearch", "provider") }, d.locked)
			})
			numeric := func(label, key string, values []int, unit string, scale float64) {
				current := func() string { return formatNumber(num(d.get("webSearch", key))) }
				options := func() []option {
					var choices []option
					found := false
					for _, n := range values {
						value := strconv.Itoa(n)
						found = found || value == current()
						choices = append(choices, option{value, formatNumber(float64(n)/scale) + unit})
					}
					if !found {
						choices = append(choices, option{current(), formatNumber(num(d.get("webSearch", key))/scale) + unit + "（当前）"})
					}
					return choices
				}
				row(label, "", func() {
					choose(label, options, current, func(v string) {
						n, err := strconv.ParseFloat(v, 64)
						if err == nil {
							d.set(n, "webSearch", key)
						}
					}, d.locked).Style(st.Width(160))
				})
			}
			numeric("搜索等待时间", "timeoutMs", []int{1000, 5000, 10000, 15000, 30000, 60000}, " 秒", 1000)
			numeric("最多返回结果", "maxResults", []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}, " 条", 1)
		})
	})
	section("浏览器", func() {
		rows(func() {
			switchRow("可视化 Agent 浏览", "控制 Agent 浏览偏好。共享模式下，Agent 使用独立的浏览器窗口。", func() bool { return yes(d.get("webSearch", "visibleBrowsing")) }, func(on bool) { d.set(on, "webSearch", "visibleBrowsing") }, d.locked)
		})
	})
	work := c.task()
	notice := ui.NewSignal("")
	running := func() bool { return c.hooks.running() }
	disabled := func() bool { return work.busy() || running() }
	openBrowser := func(url, purpose, message string) {
		work.run("open", func(_ json.RawMessage) {
			if message != "" {
				notice.Set(message)
			}
		}, "openBrowser", url, purpose)
	}
	ui.Show(func() bool { return running() }, func() {
		note("当前任务运行中，登录和 Cookie 操作将在任务结束后可用。")
	})
	section("Google 与小红书", func() {
		rows(func() {
			row("Google 搜索设置", "在内置浏览器里调整语言、地区等搜索偏好。", func() {
				iconButton("external", "打开", secondary, func() { openBrowser("https://www.google.com/preferences", "google", "") }).Label("打开 Google 设置").Disabled(disabled)
			})
			row("小红书账户", "登录小红书以使用账户的搜索结果。", func() {
				iconButton("external", "打开", secondary, func() { openBrowser("https://www.xiaohongshu.com/", "xiaohongshu", "") }).Label("打开小红书设置").Disabled(disabled)
			})
			row("小红书 Cookie", "通过剪贴板导入或导出 Cookie，共享登录状态。", func() {
				ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(2), headerAlign).Children(func() {
					plainButton("", "导出", quiet, func() {
						work.run("export", func(_ json.RawMessage) { notice.Set("小红书 Cookie 已复制到剪贴板") }, "exportCookies")
					}).Label("导出 Cookie").Disabled(disabled)
					plainButton("", "导入", quiet, func() {
						work.run("import", func(_ json.RawMessage) { notice.Set("已从剪贴板导入小红书 Cookie") }, "importCookies")
					}).Label("导入 Cookie").Disabled(disabled)
					plainButton("", "清除", quietDanger, func() {
						c.ask(question{
							title:  "清除小红书 Cookie？",
							text:   "清除后需要重新登录小红书才能使用账户搜索结果。",
							action: "清除",
							yes: func() {
								work.run("clear", func(_ json.RawMessage) { notice.Set("已清除小红书 Cookie") }, "clearCookies")
							},
						})
					}).Label("清除 Cookie").Disabled(disabled)
				})
			})
		})
	})
	url := ui.NewSignal("")
	openURL := func() {
		target := strings.TrimSpace(url.Peek())
		if !validURL(target) || disabled() {
			return
		}
		openBrowser(target, "webfetch", "")
	}
	sectionAbout("网站登录", "登录后，网页抓取可使用该网站的登录状态。", func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
			field := input("网站地址", "https://example.com", url)
			field.OnSubmit(openURL).Style(kit.Grow)
			button("打开浏览器", secondary, openURL).Disabled(func() bool { return disabled() || !validURL(url.Get()) })
		})
	})
	alert(func() string { return work.err.Get() })
	ui.Show(func() bool { return notice.Get() != "" }, func() {
		ui.Text(notice).Role(ui.RoleStatus).Style(caption, st.TextColor(kit.Green))
	})
}

func (c *Center) aboutPage() {
	ui.Column().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(16), st.Padding(64, 12)).Children(func() {
		ui.Image(kit.AppIcon()).Style(st.Size(64), st.Radius(16)).AccessHidden(true)
		ui.Row().Style(st.Align(st.Center), st.Gap(10)).Children(func() {
			ui.Text("Biny").Style(kit.Font(24), st.FontWeight(st.Semibold))
			version := strings.TrimPrefix(read(c.hooks.Version), "v")
			if version != "" {
				copied := ui.NewSignal(false)
				var cancel func()
				ui.OnCleanup(func() {
					if cancel != nil {
						cancel()
					}
				})
				button(func() string {
					if copied.Get() {
						return "已复制"
					}
					return "v" + version
				}, secondary, func() {
					ui.Current().WriteClipboard("Biny v" + version)
					copied.Set(true)
					if cancel != nil {
						cancel()
					}
					cancel = ui.Current().After(2*time.Second, func() { copied.Set(false) })
				}).Label("版本 v" + version + "，点击复制")
			}
		})
		ui.Text("本地优先、记忆优先的智能助手").Style(caption)
		ui.Row().Style(st.Align(st.Center), st.Gap(24), st.MarginTop(10)).Children(func() {
			c.link("biny.online", "https://biny.online")
			c.link("GitHub", "https://github.com/binyouo/Biny-Agent")
		})
	})
}
