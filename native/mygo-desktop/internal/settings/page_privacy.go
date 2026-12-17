package settings

import (
	"fmt"
	"slices"
	"strconv"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type maskSummary struct {
	ID, Provider, Model, SessionID, Operation string
	Time                                      time.Time
	Count, UniqueValues                       int
	Kinds                                     map[string]int
}
type maskOverview struct{ Records []maskSummary }
type maskRecord struct {
	Preview []struct {
		Path, Role, Original, Masked string
		Truncated                    bool
	}
	Truncated bool
}

func (c *Center) privacyPage() {
	d := c.draft
	project := d.project
	records := fetch[maskOverview](c, "maskingOverview", project)
	clear := c.task()
	days := ui.NewSignal("7")
	provider, session, kind := ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal("")
	page := ui.NewSignal(0)
	selected := ui.NewSignal("")
	reset := func() { provider.Set(""); session.Set(""); kind.Set(""); page.Set(0) }
	rows(func() {
		switchRow("启用隐私脱敏", "发送给模型前替换密钥、邮箱、手机号等敏感信息。", func() bool { return yes(d.get("redaction", "enabled")) }, func(on bool) { d.set(on, "redaction", "enabled") }, d.locked)
	})
	ui.Watch(c.hooks.running, func(busy, was bool) {
		if was && !busy {
			records.load()
		}
	})
	sectionWith("脱敏记录", func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
			textButton("刷新", records.load).Disabled(func() bool { return records.loading.Get() || clear.busy() })
			textButton("清除记录", func() {
				c.ask(question{title: "清除全部审计记录？", text: "会删除这个项目全部隐私脱敏审计记录，此操作无法撤销。", action: "清除", yes: func() {
					clear.run("clear", func(any) { records.use(maskOverview{}); reset() }, "maskingClear", project)
				}})
			}).Disabled(func() bool { return records.loading.Get() || clear.busy() || len(records.get().Records) == 0 })
		})
	}, func() {
		failure(records.err.Get, records.load)
		alert(clear.err.Get)
		ui.Show(func() bool { return records.loading.Get() && !records.ready.Get() }, func() { note("正在读取记录…") })
		ui.Show(records.ready.Get, func() {
			ui.Show(func() bool { return len(records.get().Records) > 0 }, func() {
				form(func() {
					segmented("时间范围", []option{{"7", "7 天"}, {"30", "30 天"}}, days.Get, func(v string) { days.Set(v); page.Set(0) }, never)
					filters := func(label string, current *ui.Signal[string], values func(maskSummary) []string) {
						opts := func() []option {
							keys := map[string]bool{}
							var list []string
							for _, record := range records.get().Records {
								for _, value := range values(record) {
									if value != "" && !keys[value] {
										keys[value] = true
										list = append(list, value)
									}
								}
							}
							if v := current.Get(); v != "" && !keys[v] {
								list = append(list, v)
							}
							slices.Sort(list)
							out := []option{{"", "全部" + label}}
							for _, value := range list {
								out = append(out, option{value, value})
							}
							return out
						}
						choose(label, opts, current.Get, func(v string) { current.Set(v); page.Set(0) }, nil).Style(kit.Grow)
					}
					ui.Row().Style(st.Width(st.Fill), st.Gap(8), st.Align(st.Center)).Children(func() {
						filters("服务商", provider, func(r maskSummary) []string { return []string{r.Provider} })
						filters("会话", session, func(r maskSummary) []string { return []string{r.SessionID} })
						filters("类型", kind, func(r maskSummary) []string {
							var keys []string
							for k := range r.Kinds {
								keys = append(keys, k)
							}
							return keys
						})
						textButton("重置", reset)
					})
				})
				ui.Dynamic(func() {
					now := time.Now()
					n, _ := strconv.Atoi(days.Get())
					begin := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location()).AddDate(0, 0, 1-n)
					var matches []maskSummary
					total, masked := 0, 0
					for _, r := range records.get().Records {
						if r.Time.Before(begin) || r.Time.After(now) || provider.Get() != "" && r.Provider != provider.Get() || session.Get() != "" && r.SessionID != session.Get() || kind.Get() != "" && r.Kinds[kind.Get()] == 0 {
							continue
						}
						matches = append(matches, r)
						total += r.Count
						if r.Count > 0 {
							masked++
						}
					}
					metrics(fixed(3), func() {
						metric("activity", "blue", "请求次数", fixed(strconv.Itoa(len(matches))), "")
						metric("shield-check", "emerald", "已脱敏请求", fixed(strconv.Itoa(masked)), "")
						metric("check", "violet", "替换次数", fixed(strconv.Itoa(total)), "")
					})
					if len(matches) == 0 {
						note("没有匹配的记录")
						return
					}
					last := (len(matches) - 1) / 20
					index := min(last, page.Get())
					rows(func() {
						for _, r := range matches[index*20 : min(len(matches), (index+1)*20)] {
							row(r.Provider+" · "+r.Model, r.Time.Local().Format("01-02 15:04:05")+" · "+r.Operation, func() {
								button(fmt.Sprintf("替换 %d 处", r.Count), secondary, func() { selected.Set(r.ID) }).Label("查看记录 " + r.ID)
							})
						}
					})
					if last > 0 {
						ui.Row().Style(st.Align(st.Center), st.Gap(10)).Children(func() {
							textButton("上一页", func() { page.Set(index - 1) }).Disabled(index == 0)
							ui.Text(fmt.Sprintf("%d / %d", index+1, last+1)).Style(caption)
							textButton("下一页", func() { page.Set(index + 1) }).Disabled(index == last)
						})
					}
				})
			}, func() { form(func() { labels("暂无请求记录", "发起对话后可在此查看脱敏记录。") }) })
		})
	})
	ui.DynamicOn(selected.Get, func(id string) {
		if id != "" {
			c.maskDetail(project, id, func() { selected.Set("") })
		}
	})
}

// 审计原文只在用户主动查看后显示，关闭详情即释放本次读取的状态。
func (c *Center) maskDetail(project, id string, close func()) {
	record := fetch[*maskRecord](c, "maskingDetail", project, id)
	original := ui.NewSignal(false)
	index := ui.NewSignal(0)
	c.layer(detail{label: "脱敏对照", width: 720, close: close}, func() {
		detailHeader("脱敏对照", "原文可能包含敏感信息，请谨慎展示。", close)
		detailBody(func() {
			failure(record.err.Get, record.load)
			ui.Dynamic(func() {
				value := record.get()
				if !record.ready.Get() {
					if record.err.Get() == "" {
						note("正在读取记录…")
					}
					return
				}
				if value == nil {
					note("记录已清除或过期。")
					return
				}
				if len(value.Preview) == 0 {
					note("没有可供对照的内容。")
					return
				}
				i := index.Get()
				entry := value.Preview[i]
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
					textButton("上一段", func() { index.Set(i - 1) }).Disabled(i == 0)
					ui.Text(fmt.Sprintf("%d / %d", i+1, len(value.Preview)))
					textButton("下一段", func() { index.Set(i + 1) }).Disabled(i == len(value.Preview)-1)
					ui.Spacer()
					toggle("显示原文", original.Get, func(on bool) { original.Set(on) }, nil)
					ui.Text("显示原文")
				})
				note(entry.Role + " · " + entry.Path)
				if entry.Truncated || value.Truncated {
					note("记录较长，仅展示保留的部分。")
				}
				ui.Show(original, func() {
					section("原文", func() { ui.Text(entry.Original).Selectable().PreserveSpaces().Style(st.Width(st.Fill)) })
				})
				section("发送内容", func() { ui.Text(entry.Masked).Selectable().PreserveSpaces().Style(st.Width(st.Fill)) })
			})
		})
	})
}
