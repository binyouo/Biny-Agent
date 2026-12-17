package settings

import (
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
