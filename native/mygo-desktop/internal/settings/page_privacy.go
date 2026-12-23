package settings

import (
	"cmp"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type maskSummary struct {
	ID, Provider, Model, SessionID, Operation string
	Time                                      time.Time
	Count, UniqueValues                       int
	RequestBytes                              int64
	Kinds                                     map[string]int
}
type maskOverview struct{ Records []maskSummary }
type maskRecord struct {
	maskSummary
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
	page, day := ui.NewSignal(0), ui.NewSignal("")
	selected := ui.NewSignal("")
	// shown 是当前筛选出的记录，详情里按这个顺序前后翻看。
	var shown []string
	reset := func() { provider.Set(""); session.Set(""); kind.Set(""); day.Set(""); page.Set(0) }
	rows(func() {
		switchRow("启用隐私脱敏", "发送给模型前替换密钥、邮箱、手机号等敏感信息。", func() bool { return yes(d.get("redaction", "enabled")) }, func(on bool) { d.set(on, "redaction", "enabled") }, d.locked)
	})
	c.maskTrial()
	ui.Watch(c.hooks.running, func(busy, was bool) {
		if was && !busy {
			records.load()
		}
	})
	sectionWith("脱敏记录", func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(2)).Children(func() {
			refreshButton("刷新脱敏记录", records.load, func() bool { return records.loading.Get() || clear.busy() })
			squareButton("trash", "清除记录", danger, func() {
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
					ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.MinHeight(px(32))).Children(func() {
						ui.Text("时间范围").Style(kit.Grow, fieldTitle)
						ui.Show(func() bool { return provider.Get() != "" || session.Get() != "" || kind.Get() != "" || day.Get() != "" }, func() {
							textButton("清除筛选", reset).Style(st.MarginRight(8))
						})
						segmented("时间范围", []option{{"7", "7 天"}, {"30", "30 天"}}, days.Get, func(v string) { days.Set(v); day.Set(""); page.Set(0) }, never)
					})
					filters := func(label string, current *ui.Signal[string], shown func(string) string, values func(maskSummary) []string) {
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
								out = append(out, option{value, shown(value)})
							}
							return out
						}
						choose(label, opts, current.Get, func(v string) { current.Set(v); page.Set(0) }, nil).Style(kit.Grow)
					}
					ui.Row().Style(st.Width(st.Fill), st.Gap(8), st.Align(st.Center)).Children(func() {
						filters("服务商", provider, func(v string) string { return v }, func(r maskSummary) []string { return []string{r.Provider} })
						filters("会话", session, maskSession, func(r maskSummary) []string { return []string{r.SessionID} })
						filters("类型", kind, maskKind, func(r maskSummary) []string {
							var keys []string
							for k := range r.Kinds {
								keys = append(keys, k)
							}
							return keys
						})
					})
				})
				ui.Dynamic(func() {
					now := time.Now()
					n, _ := strconv.Atoi(days.Get())
					begin := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location()).AddDate(0, 0, 1-n)
					var matches []maskSummary
					total, masked := 0, 0
					counts := map[string]int{}
					for _, r := range records.get().Records {
						if r.Time.Before(begin) || r.Time.After(now) || provider.Get() != "" && r.Provider != provider.Get() || session.Get() != "" && r.SessionID != session.Get() || kind.Get() != "" && r.Kinds[kind.Get()] == 0 {
							continue
						}
						date := r.Time.Local().Format(time.DateOnly)
						counts[date] += r.Count
						if chosen := day.Get(); chosen != "" && date != chosen {
							continue
						}
						matches = append(matches, r)
						total += r.Count
						if r.Count > 0 {
							masked++
						}
					}
					form(func() {
						maskDays(begin, n, counts, day, func() { page.Set(0) })
						metrics(fixed(3), func() {
							metric("activity", "blue", "请求次数", fixed(strconv.Itoa(len(matches))), "")
							metric("shield-check", "emerald", "已脱敏请求", fixed(strconv.Itoa(masked)), "")
							metric("check", "violet", "替换次数", fixed(strconv.Itoa(total)), "")
						})
					})
					shown = nil
					for _, r := range matches {
						shown = append(shown, r.ID)
					}
					if len(matches) == 0 {
						note("没有匹配的记录")
						return
					}
					last := (len(matches) - 1) / 20
					index := min(last, page.Get())
					rows(func() {
						for _, r := range matches[index*20 : min(len(matches), (index+1)*20)] {
							row(r.Provider+" · "+r.Model, strings.Join(withoutBlank([]string{r.Time.Local().Format("01-02 15:04:05"), maskOperation(r.Operation), maskSession(r.SessionID), maskKindsText(r.Kinds)}), " · "), func() {
								button(fmt.Sprintf("替换 %d 处", r.Count), secondary, func() { selected.Set(r.ID) }).Label("查看记录 " + r.ID)
							})
						}
					})
					if last > 0 {
						ui.Row().Style(st.Width(st.Fill), st.Justify(st.Center)).Children(func() {
							pager("脱敏记录", func() (int, int) { return index, last + 1 }, never, page.Set)
						})
					}
				})
			}, func() { form(func() { labels("暂无请求记录", "发起对话后可在此查看脱敏记录。") }) })
		})
	})
	ui.Show(func() bool { return selected.Get() != "" }, func() { c.maskDetail(project, selected, shown) })
}

func maskSession(id string) string {
	if id == "" {
		return "辅助请求"
	}
	return "会话 " + id[max(0, len(id)-6):]
}

func maskOperation(name string) string {
	if name == "agent" {
		return "对话"
	}
	return name
}

// maskKindsText 列出命中的类型和次数，多的在前。
func maskKindsText(kinds map[string]int) string {
	names := slices.SortedFunc(maps.Keys(kinds), func(a, b string) int { return cmp.Or(cmp.Compare(kinds[b], kinds[a]), strings.Compare(a, b)) })
	for i, name := range names {
		names[i] = fmt.Sprintf("%s ×%d", maskKind(name), kinds[name])
	}
	return strings.Join(names, "、")
}

func (r maskSummary) about() string {
	if r.Count == 0 {
		return "未命中敏感内容，原样发送。"
	}
	return fmt.Sprintf("发现 %d 个值（%s），替换 %d 处。", r.UniqueValues, maskKindsText(r.Kinds), r.Count)
}

// 审计原文只在用户主动查看后显示，换一条记录或关闭详情即释放本次读取的状态。
func (c *Center) maskDetail(project string, selected *ui.Signal[string], shown []string) {
	close := func() { selected.Set("") }
	c.layer(detail{label: "脱敏对照", width: 720, close: close}, func() {
		detailHeader("脱敏对照", "原文可能包含敏感信息，请谨慎展示。", close)
		detailBody(func() {
			ui.DynamicOn(selected.Get, func(id string) {
				if id == "" {
					return
				}
				place := slices.Index(shown, id)
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
					ui.Text(fmt.Sprintf("第 %d 条，共 %d 条", place+1, len(shown))).Style(caption, kit.Grow)
					button("上一条", secondary, func() { selected.Set(shown[place-1]) }).Disabled(place <= 0)
					button("下一条", secondary, func() { selected.Set(shown[place+1]) }).Disabled(place < 0 || place+1 >= len(shown))
				})
				c.maskComparison(project, id)
			})
		})
	})
}

func (c *Center) maskComparison(project, id string) {
	record := fetch[*maskRecord](c, "maskingDetail", project, id)
	original := ui.NewSignal(false)
	index := ui.NewSignal(0)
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
		size := ""
		if value.RequestBytes > 0 {
			size = "请求 " + formatActivityBytes(value.RequestBytes)
		}
		ui.Column().Style(st.Width(st.Fill), st.Gap(4)).Children(func() {
			ui.Text(value.Provider + " · " + value.Model).Style(fieldTitle)
			note(strings.Join(withoutBlank([]string{value.Time.Local().Format("2006-01-02 15:04:05"), maskOperation(value.Operation), maskSession(value.SessionID), size}), " · "))
			note(value.about())
		})
		if len(value.Preview) == 0 {
			note("没有可供对照的内容。")
			return
		}
		i := index.Get()
		entry := value.Preview[i]
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
			pager("对照内容", func() (int, int) { return i, len(value.Preview) }, never, index.Set)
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
}

var maskKinds = map[string]string{
	"API_KEY": "API 密钥", "SECRET": "机密", "PASSWORD": "密码", "PRIVATE_KEY": "私钥", "TOKEN": "令牌", "EMAIL": "邮箱", "PHONE": "手机号",
	"BANK_CARD": "银行卡", "ID_CARD": "身份证", "SSN": "社会安全号", "PASSPORT": "护照", "IBAN": "银行账号", "BIRTHDAY": "生日",
	"MAC": "MAC 地址", "SERIAL": "序列号", "USERNAME": "用户名", "IP": "IP 地址", "BUCKET": "存储桶",
}

func maskKind(kind string) string { return cmp.Or(maskKinds[kind], kind) }

// maskDays 用柱高显示每天的替换次数，点按只看那一天。
func maskDays(begin time.Time, n int, counts map[string]int, day *ui.Signal[string], changed func()) {
	highest := 1
	for _, count := range counts {
		highest = max(highest, count)
	}
	ui.Row().Role(ui.RoleGroup).Label("按日期筛选").Style(st.Width(st.Fill), st.Height(px(56)), st.Align(st.End), st.Gap(px(3))).Children(func() {
		for i := range n {
			date := begin.AddDate(0, 0, i).Format(time.DateOnly)
			count := counts[date]
			label := fmt.Sprintf("%s，%d 处替换", date, count)
			chosen := func() bool { return day.Get() == date }
			ui.ButtonBase().Label(label).Tooltip(label).Role(ui.RoleToggleButton).Checked(chosen).FocusRing(false).OnClick(func() {
				if ui.Untrack(chosen) {
					day.Set("")
				} else {
					day.Set(date)
				}
				changed()
			}).Style(kit.Grow, st.MinWidth(0), st.Height(st.Fill), st.Justify(st.End), st.Radius(4), st.Hover(st.Background(kit.Hover)), kit.FocusRing).Children(func() {
				height := float32(3)
				if count > 0 {
					height = max(8, 52*float32(count)/float32(highest))
				}
				ui.Box().Style(st.Width(st.Fill), st.Height(px(height)), st.Radius(3), st.Background(kit.Fade(kit.Accent, 0.4)), st.When(chosen, st.Background(kit.Accent)))
			})
		}
	})
	ui.Row().Style(st.Width(st.Fill), st.Justify(st.SpaceBetween)).Children(func() {
		note(begin.Format("01-02"))
		note(func() string { return cmp.Or(day.Get(), "今天") })
	})
}

type maskToken struct{ Type, Text, Kind, Original, Masked string }

// maskTrial 用当前规则在本机试测一段文字，方便了解哪些内容会被替换。
func (c *Center) maskTrial() {
	type sample struct{ ID, Label, Text string }
	samples := ui.NewSignalFunc[[]sample](nil, nil)
	tokens := ui.NewSignalFunc[[]maskToken](nil, nil)
	chosen, text, problem := ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal("")
	seq := 0
	var pick func(string)
	try := func(value string) {
		seq++
		current := seq
		var result struct {
			Samples []sample
			Tokens  []maskToken
		}
		c.Client.Op("privacy.preview", doc{"text": value}, &result, func(err error) {
			if current != seq {
				return
			}
			problem.Set("")
			if err != nil {
				problem.Set(err.Error())
				return
			}
			tokens.Set(result.Tokens)
			if len(samples.Peek()) == 0 && len(result.Samples) > 0 {
				samples.Set(result.Samples)
				pick(result.Samples[0].ID)
			}
		})
	}
	pick = func(id string) {
		chosen.Set(id)
		for _, s := range samples.Peek() {
			if s.ID == id {
				text.Set(s.Text)
			}
		}
		try(text.Peek())
	}
	ui.Current().After(0, func() { try("") })
	hits := func() (n int) {
		for _, token := range tokens.Get() {
			if token.Type == "masked" {
				n++
			}
		}
		return n
	}
	sectionWith("规则试测", func() {
		ui.Text(func() string {
			if n := hits(); n > 0 {
				return fmt.Sprintf("命中 %d 处", n)
			}
			return "未命中"
		}).Role(ui.RoleStatus).Style(caption)
	}, func() {
		failure(problem.Get, func() { try(text.Peek()) })
		ui.Show(func() bool { return len(samples.Get()) > 0 }, func() {
			form(func() {
				ui.Dynamic(func() {
					var options []option
					for _, s := range samples.Get() {
						options = append(options, option{s.ID, s.Label})
					}
					segmented("试测内容", append(options, option{"custom", "自己输入"}), chosen.Get, pick, never).Style(st.AlignSelf(st.Start))
				})
				ui.Show(func() bool { return chosen.Get() == "custom" }, func() {
					textArea("试测文字", "输入或粘贴文字，只在本机试测，不会保存", text).OnChange(func() { try(text.Peek()) })
				})
				ui.Row().Style(st.Width(st.Fill), st.Gap(px(12)), st.Align(st.Stretch)).Children(func() {
					side := func(title string, shown func(maskToken) string, tone, back st.Color) {
						ui.Column().Style(kit.Grow, st.MinWidth(0), st.Basis(0), st.Gap(px(6))).Children(func() {
							ui.Text(title).Style(caption)
							ui.Spans(func() []ui.Span {
								var out []ui.Span
								for _, token := range tokens.Get() {
									if token.Type != "masked" {
										out = append(out, ui.Span{Text: token.Text})
										continue
									}
									out = append(out, ui.Span{Text: shown(token), Style: st.Of(st.TextColor(tone), st.Background(back))})
								}
								return out
							}).Selectable().PreserveSpaces().Label(title).Style(st.Width(st.Fill), kit.Grow, st.MinHeight(px(64)), st.Padding(10), st.Radius(8), st.Background(kit.Code), st.Font(kit.MonoFont), kit.Font(11.5), st.LineHeight(1.6))
						})
					}
					side("原文", func(t maskToken) string { return t.Original }, kit.Red, kit.RedBg)
					side("实际发送", func(t maskToken) string { return t.Masked }, kit.Green, kit.GreenBg)
				})
			})
		})
	})
}
