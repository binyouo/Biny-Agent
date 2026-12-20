package settings

import (
	"fmt"
	"math"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

var personalCategories = []option{{"web", "搜索和阅读网页"}, {"browser", "使用浏览器和电脑上的应用"}, {"files", "修改这台电脑上的文件"}, {"send", "以你的名义发消息或邮件"}, {"spend", "购买、付款或预订"}}

// itemCard 是列表里的一项：左侧标题和说明，右侧动作，下方可以展开更多内容。
func itemCard(label string, title func() string, about func(), actions, more func()) ui.Element {
	return ui.Column().Role(ui.RoleGroup).Label(label).Style(card, st.Padding(12, 14, 12, 20), st.Gap(10), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
			ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
				ui.Text(title).Style(kit.Font(14), st.LineHeight(1.4), st.FontWeight(st.Semibold), st.SingleLine(true))
				about()
			})
			ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(6)).Children(actions)
		})
		if more != nil {
			more()
		}
	})
}

// squareButton 是列表项右侧只有图标的动作。
func squareButton[L ui.StringValue](icon string, label L, k kind, run func()) ui.Element {
	return ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).OnClick(run).Style(buttonStyle(k), st.Padding(0), st.Width(px(32)), st.Height(px(32))).Children(func() { kit.Icon(icon, 16) })
}

var cardNote = st.Of(kit.Font(12), st.LineHeight(1.667), st.SingleLine(true), st.TextColor(kit.Secondary))

// emptyBox 是列表为空时的说明。
func emptyBox(title, about string) {
	ui.Column().Style(card, pad(28, 20), st.Align(st.Center), st.Gap(4)).Children(func() {
		ui.Text(title).Style(kit.Font(14), st.LineHeight(1.4), st.FontWeight(st.Semibold), st.TextAlign(st.Center))
		ui.Text(about).Style(caption, st.TextAlign(st.Center))
	})
}

func loadingText(text string) {
	ui.Text(text).Role(ui.RoleStatus).Style(kit.Font(12), st.TextColor(kit.Secondary))
}

// paragraph 是卡片里单独一行的说明。
func paragraph(text string) {
	line(func() { ui.Text(text).Style(caption, kit.Grow) })
}

type pastMain struct{ ProjectID, ProjectName, SessionID, Title, EndedAt string }

func (c *Center) personalPage() {
	settings := fetch[doc](c, "personalSettings")
	past := fetch[[]pastMain](c, "personalPastMains")
	work, failed := c.task(), ui.NewSignal("")
	report := func(err error) {
		if failed.Set(""); err != nil {
			failed.Set(err.Error())
		}
	}
	disabled := func() bool { return work.busy() || !settings.ready.Get() }
	// save 每次只写一项，接口返回写入后的完整设置。
	save := func(method string, value any) {
		if !work.start("save") {
			return
		}
		c.Client.Invoke(func(next any, err error) {
			work.finish(nil)
			report(err)
			if err != nil {
				return
			}
			if on, ok := next.(bool); ok {
				settings.use(put(settings.value.Peek(), on, "checkIn"))
			} else {
				settings.use(fields(next))
			}
		}, method, value)
	}
	update := func(value any, key string) { save("personalUpdateSettings", doc{key: value}) }
	changeMain := func(method string, args ...any) {
		if !work.start("main") {
			return
		}
		c.Client.Invoke(func(main desk.SessionRef, err error) {
			work.finish(nil)
			report(err)
			if err != nil {
				return
			}
			if c.hooks.PersonalMainChanged != nil {
				c.hooks.PersonalMainChanged(main)
			}
			if !c.openSession(main.ProjectID, main.SessionID) {
				past.load()
			}
		}, method, args...)
	}

	section("主对话", func() {
		ui.Column().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
			rows(func() {
				row("新对话", "换一条空的主对话，现在这条进「过去的主对话」。也可以在侧栏任意会话上右键「设为主对话」。", func() {
					iconButton("add", "新对话", secondary, func() { changeMain("personalNewMain") }).Disabled(work.busy)
				})
			})
			ui.Show(func() bool { return len(past.get()) > 0 }, func() {
				ui.Column().Role(ui.RoleGroup).Label("过去的主对话").Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
					ui.For(past.get, func(item pastMain) string { return item.ProjectID + ":" + item.SessionID }, func(item pastMain) {
						itemCard(item.Title, fixed(item.Title), func() {
							note := dateOnly(item.EndedAt) + " 换下"
							if item.ProjectName != "" {
								note = item.ProjectName + " · " + note
							}
							ui.Text(note).Style(cardNote)
						}, func() {
							button("切回", secondary, func() { changeMain("personalSetMain", item.ProjectID, item.SessionID) }).Disabled(work.busy)
							squareButton("message", "打开对话", secondary, func() { c.openSession(item.ProjectID, item.SessionID) })
						}, nil)
					})
				})
			})
		})
	})
	quiet := func() doc { return fields(settings.get(), "quietHours") }
	section("主动联系", func() {
		rows(func() {
			switchRow("主动问候", "每天 9:30、13:30、17:30、21:30 看看有没有该提醒你的事，有才在个人助手里说，没事不打扰。Biny 需要保持打开。", func() bool { return yes(settings.get(), "checkIn") }, func(on bool) { save("personalSetCheckIn", on) }, disabled)
			switchRow("后台做完告诉我", "派到后台的任务做完后，在主对话里告诉你结果。关闭后等你下次说话时再一起说。", func() bool { return at(settings.get(), "reportResults") != false }, func(on bool) { update(on, "reportResults") }, disabled)
			switchRow("安静时段", "这段时间里后台结果照常记下、贴进主对话，但电脑和手机都不弹通知。", func() bool { return quiet() != nil }, func(on bool) {
				if on {
					update(doc{"start": "22:00", "end": "08:00"}, "quietHours")
				} else {
					update(nil, "quietHours")
				}
			}, disabled)
			ui.Show(func() bool { return quiet() != nil }, func() {
				line(func() {
					for _, side := range []struct{ key, word, label string }{{"start", "从", "安静时段开始"}, {"end", "到", "安静时段结束"}} {
						ui.Text(side.word).Style(kit.Grow)
						timeField(side.label, func() string { return str(quiet(), side.key) }, func(value string) {
							if current := fields(settings.value.Peek(), "quietHours"); current != nil {
								update(put(current, value, side.key), "quietHours")
							}
						}, disabled)
					}
				})
			})
			row("回执表情", "主对话里 Biny 开始动手做你交代的事时，在你那条消息上挂一个表情。消息上已经有表情时不加。", func() {
				segmented("回执表情", []option{{"👀", "👀"}, {"👍", "👍"}, {"💪", "💪"}, {"off", "不加"}}, func() string {
					if emoji := str(settings.get(), "receiptEmoji"); emoji != "" {
						return emoji
					}
					return "off"
				}, func(value string) {
					if value == "off" {
						update(nil, "receiptEmoji")
					} else {
						update(value, "receiptEmoji")
					}
				}, disabled)
			})
		})
	})
	c.personalPreferences(report)
	section("你不在时", func() {
		rows(func() {
			paragraph("主动问候、定时任务和派到后台的任务按这里执行。你在对话里直接让它做的事，照常按工具审批确认。")
			for _, item := range personalCategories {
				row(item.label, "", func() {
					segmented(item.label, []option{{"allow", "可以"}, {"ask", "先问我"}, {"never", "不可以"}}, func() string {
						if level := str(settings.get(), "permissions", item.value); level != "" {
							return level
						}
						return "ask"
					}, func(level string) { update(doc{item.value: level}, "permissions") }, disabled)
				})
			}
		})
	})
	ui.Show(func() bool { return read(c.hooks.PersonalProjectID) != "" }, c.personalRuns)
	failure(func() string {
		for _, message := range []string{failed.Get(), settings.err.Get(), past.err.Get()} {
			if message != "" {
				return message
			}
		}
		return ""
	}, func() { failed.Set(""); settings.load(); past.load() })
}

// openSession 关闭设置并打开一个会话，主窗口不支持时返回 false。
func (c *Center) openSession(project, session string) bool {
	if c.hooks.OpenSession == nil || project == "" || session == "" {
		return false
	}
	c.RequestClose(func(closed bool) {
		if closed {
			c.hooks.OpenSession(desk.SessionRef{ProjectID: project, SessionID: session})
		}
	})
	return true
}

func (c *Center) personalPreferences(report func(error)) {
	preferences := fetch[[]struct{ ID, Text string }](c, "personalPreferences")
	text := ui.NewSignal("")
	change := func(method, value string) {
		c.Client.Invoke(func(next []struct{ ID, Text string }, err error) {
			if report(err); err == nil {
				preferences.use(next)
			} else if method == "personalAddPreference" && text.Peek() == "" {
				text.Set(value)
			}
		}, method, value)
	}
	section("主动偏好", func() {
		rows(func() {
			paragraph("Biny 主动联系你和做例行任务时按这些来。在对话里说「以后别提醒我…」也会记到这里。")
			ui.For(preferences.get, func(item struct{ ID, Text string }) string { return item.ID }, func(item struct{ ID, Text string }) {
				row(item.Text, "", func() {
					squareButton("trash", "删除「"+item.Text+"」", secondary, func() { change("personalRemovePreference", item.ID) })
				})
			})
			line(func() {
				add := func() {
					if value := strings.TrimSpace(text.Peek()); value != "" {
						text.Set("")
						change("personalAddPreference", value)
					}
				}
				input("新的偏好", "例如：周末不要提醒工作上的事", text).MaxLength(200).OnSubmit(add).Style(kit.Grow)
				iconButton("add", "添加", secondary, add).Disabled(func() bool { return blank(text.Get()) })
			})
		})
	})
}

type backgroundRun struct {
	ID, Kind, Title, Status, StartedAt, EndedAt, ProjectID, SessionID string
	CostUsd                                                           *float64
}

func (r backgroundRun) active() bool { return r.Status == "running" || r.Status == "waiting" }

var runStates = map[string]string{"running": "运行中", "waiting": "等你确认", "completed": "完成", "failed": "失败", "cancelled": "已停止"}

func (r backgroundRun) note(now time.Time) string {
	since := r.StartedAt
	if !r.active() && r.EndedAt != "" {
		since = r.EndedAt
	}
	parts := []string{runStates[r.Status]}
	if from, err := time.Parse(time.RFC3339, since); err == nil {
		minutes := math.Round(max(0, now.Sub(from).Minutes()))
		text := "不到 1 分钟"
		switch {
		case minutes >= 1440:
			text = fmt.Sprintf("%.0f 天", math.Round(minutes/1440))
		case minutes >= 60:
			text = fmt.Sprintf("%.0f 小时", math.Round(minutes/60))
		case minutes >= 1:
			text = fmt.Sprintf("%.0f 分钟", minutes)
		}
		if !r.active() {
			text += "前"
		}
		parts = append(parts, text)
	}
	if r.CostUsd != nil {
		digits := 2
		if *r.CostUsd < 0.1 {
			digits = 3
		}
		parts = append(parts, fmt.Sprintf("$%.*f", digits, *r.CostUsd))
	}
	return strings.Join(parts, " · ")
}

func (c *Center) personalRuns() {
	overview := newRemote[struct{ Runs []backgroundRun }](c, "personalOverview", nil)
	stopping := c.task()
	runs := func() []backgroundRun {
		var found []backgroundRun
		for _, run := range overview.get().Runs {
			if run.Kind == "dispatch" {
				found = append(found, run)
			}
		}
		return found
	}
	// 有任务在运行时刷新得更勤，状态和时长能跟上。
	poll(func() time.Duration {
		for _, run := range overview.value.Peek().Runs {
			if run.active() {
				return 5 * time.Second
			}
		}
		return 30 * time.Second
	}, func(done func()) { overview.load(); done() })
	ui.Current().After(0, overview.load)
	section("后台运行", func() {
		ui.Column().Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
			failure(func() string {
				if message := stopping.err.Get(); message != "" {
					return message
				}
				return overview.err.Get()
			}, func() { stopping.err.Set(""); overview.load() })
			ui.Show(func() bool { return !overview.ready.Get() && overview.err.Get() == "" }, func() { loadingText("正在读取…") })
			ui.Show(func() bool { return overview.ready.Get() && len(runs()) == 0 }, func() {
				emptyBox("还没有后台运行", "在个人助手里交代要花点时间的事，它会派到后台去做，做完在主对话里告诉你。")
			})
			ui.For(runs, func(run backgroundRun) string { return run.ID }, func(run backgroundRun) {
				itemCard(run.Title, fixed(run.Title), func() {
					tone := kit.Secondary
					if run.Status == "failed" {
						tone = kit.Red
					}
					ui.Text(run.note(time.Now())).Style(cardNote, st.TextColor(tone))
				}, func() {
					if run.active() {
						iconButton("stop", "停止", secondary, func() {
							stopping.run[any](run.ID, nil, "personalAction", doc{"kind": "stop-run", "runId": run.ID})
						}).Disabled(stopping.busy)
					}
					squareButton("message", "打开对话", secondary, func() { c.openSession(run.ProjectID, run.SessionID) }).Disabled(run.ProjectID == "" || run.SessionID == "")
				}, nil)
			})
		})
	})
	ui.Watch(stopping.name.Get, func(name, previous string) {
		if name == "" && previous != "" {
			overview.load()
		}
	})
}

func dateOnly(value string) string {
	at, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return value
	}
	return at.Local().Format("2006/1/2")
}
