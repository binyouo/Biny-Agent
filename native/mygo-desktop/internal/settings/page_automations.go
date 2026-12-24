package settings

import (
	"errors"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// checkInID 是主动问候对应的任务，由个人助手的开关维护。
const checkInID = "personal-check-in"

type automationList struct {
	Items    []automation
	Failures []struct{ ProjectID, ProjectName, Error string }
}

type automations struct {
	*Center
	list     *remote[automationList]
	work     *task
	expanded *ui.Signal[string]
	// editing、moving 是正在打开的弹窗，nil 表示没有。新建时 editing 是空任务。
	editing, moving *ui.Signal[*automation]
}

func (c *Center) automationsPage() {
	a := &automations{Center: c, list: newRemote[automationList](c, "automationOverview", nil), work: c.task(), expanded: ui.NewSignal(""), editing: ui.NewSignal[*automation](nil), moving: ui.NewSignal[*automation](nil)}
	ui.Current().After(0, a.list.load)
	// 「多久后运行」和运行状态随时间变化，打开期间每分钟刷新一次。
	poll(fixed(time.Minute), func(done func()) { a.list.load(); done() })
	ui.Row().Style(st.Width(st.Fill), st.Justify(st.End)).Children(func() {
		iconButton("add", "新建任务", secondary, func() { a.work.err.Set(""); a.editing.Set(&automation{}) }).Disabled(func() bool { return len(a.locations()) == 0 })
	})
	failure(func() string {
		if message := a.work.err.Get(); message != "" {
			return message
		}
		return a.list.err.Get()
	}, func() { a.work.err.Set(""); a.list.load() })
	ui.For(func() []struct{ ProjectID, ProjectName, Error string } { return a.list.get().Failures }, func(f struct{ ProjectID, ProjectName, Error string }) string { return f.ProjectID }, func(f struct{ ProjectID, ProjectName, Error string }) {
		ui.Text(f.ProjectName+"："+f.Error).Role(ui.RoleAlert).Selectable().Style(kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Red))
	})
	ui.Show(func() bool { return a.list.ready.Get() && len(a.list.get().Items) == 0 }, func() {
		emptyBox("没有定时任务", "让 Biny 按计划做事即可创建，例如“每天早上 9 点总结我的收件箱”。")
	})
	ui.Show(func() bool { return !a.list.ready.Get() && a.list.err.Get() == "" }, func() { loadingText("正在读取…") })
	ui.Show(func() bool { return len(a.list.get().Items) > 0 }, func() {
		ui.Column().Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
			ui.For(func() []string {
				var keys []string
				for _, item := range a.list.get().Items {
					keys = append(keys, item.key())
				}
				return keys
			}, func(key string) string { return key }, a.card)
		})
	})
	ui.DynamicOn(a.editing.Get, func(item *automation) {
		if item != nil {
			a.editDialog(*item)
		}
	})
	ui.DynamicOn(a.moving.Get, func(item *automation) {
		if item != nil {
			a.moveDialog(*item)
		}
	})
}

// locations 是新建任务可以放的位置：个人助手的主对话，或某个项目里每次新开的会话。
func (a *automations) locations() []option {
	personal := read(a.hooks.PersonalProjectID)
	var found []option
	if personal != "" {
		found = append(found, option{"personal", "个人助手 · 每次在新会话中运行"})
	}
	for _, project := range a.hooks.projects() {
		if !project.Missing && project.ID != personal {
			found = append(found, option{project.ID, project.Name + " · 每次在新会话中运行"})
		}
	}
	return found
}

// mutate 执行一次写操作，成功后刷新列表。done 在刷新前调用，失败时收到错误。
func (a *automations) mutate(name, project, operation string, input doc, done func(result doc, err error)) {
	if !a.work.start(name) {
		return
	}
	a.Client.Invoke(func(result any, err error) {
		a.work.finish(nil)
		done(fields(result), err)
		if err == nil {
			a.list.load()
		}
	}, "runtimeMutation", project, operation, input)
}

func (a *automations) failed(_ doc, err error) {
	if err != nil {
		a.work.err.Set(err.Error())
	}
}

func (a *automations) card(key string) {
	item := func() automation {
		for _, item := range a.list.get().Items {
			if item.key() == key {
				return item
			}
		}
		return automation{}
	}
	first := ui.Untrack(item)
	checkIn := first.AutomationID == checkInID
	unless := func(text, otherwise string) string {
		if checkIn {
			return text
		}
		return otherwise
	}
	id := doc{"automationId": first.AutomationID}
	active := func() bool { return item().Status == "active" }
	fixedPlace := func() bool { return a.work.busy() || checkIn }
	itemCard(first.Name, func() string { return item().Name }, func() {
		ui.Text(func() string {
			now, item := time.Now(), item()
			parts := []string{item.scheduleText(), item.nextText(now), item.lastText(now)}
			if item.ProjectID != read(a.hooks.PersonalProjectID) {
				parts = append(parts, item.ProjectName)
			}
			return strings.Join(withoutBlank(parts), " · ")
		}).Style(cardNote)
		ui.Show(func() bool { text, _ := item().notice(); return text != "" }, func() {
			text := func() string { text, _ := item().notice(); return text }
			ui.Text(text).Tooltip(text).Style(cardNote, st.TextColor(func() st.Color {
				if _, failed := item().notice(); failed {
					return kit.Red
				}
				return kit.Secondary
			}))
		})
	}, func() {
		squareButton("play", "立即运行", secondary, func() {
			a.mutate(key, first.ProjectID, "automation.run", id, func(result doc, err error) {
				if a.failed(nil, err); err == nil {
					a.notify("定时任务", runFeedback(str(result, "status")), str(result, "status") == "failed")
				}
			})
		}).Disabled(a.work.busy)
		squareButton("clock", "最近运行", secondary, func() {
			a.expanded.Update(func(open string) string {
				if open == key {
					return ""
				}
				return key
			})
		}).Expanded(func() bool { return a.expanded.Get() == key })
		squareButton("message", func() string {
			if item().SessionID == "" {
				return "每次在新会话中运行"
			}
			return "打开对话"
		}, secondary, func() { a.openSession(first.ProjectID, ui.Untrack(item).SessionID) }).Disabled(func() bool { return item().SessionID == "" || a.hooks.OpenSession == nil })
		squareButton("swap", unless("主动问候每次单独运行，有事才贴进个人助手主对话", "移到其他对话"), secondary, func() { current := ui.Untrack(item); a.moving.Set(&current) }).Disabled(fixedPlace)
		squareButton("edit", unless("主动问候在设置的「个人助手」页开关", "编辑"), secondary, func() { current := ui.Untrack(item); a.editing.Set(&current) }).Disabled(fixedPlace)
		squareButton("trash", "删除", danger, func() { a.remove(ui.Untrack(item)) }).Disabled(fixedPlace)
		toggle(func() string {
			if active() {
				return "停用"
			}
			return "启用"
		}, active, func(on bool) {
			if checkIn {
				// 主动问候由个人助手开关维护，启停也走那里，两处状态才一致。
				a.work.run(key, func(any) { a.list.load() }, "personalSetCheckIn", on)
				return
			}
			operation := "automation.pause"
			if on {
				operation = "automation.resume"
			}
			a.mutate(key, first.ProjectID, operation, id, a.failed)
		}, func() bool { return a.work.busy() || !active() && item().Status != "paused" }).Style(st.MarginLeft(4))
	}, func() {
		ui.Show(func() bool { return a.expanded.Get() == key }, func() {
			small := st.Of(kit.Font(12), st.LineHeight(1.4))
			ui.Column().Style(st.Width(st.Fill), st.Gap(6), st.PaddingTop(10), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
				ui.Text("最近运行").Style(small, st.FontWeight(st.Semibold))
				ui.Column().Style(st.Gap(4), st.TextColor(kit.Secondary)).Children(func() {
					ui.Show(func() bool { return len(item().Runs) == 0 }, func() { ui.Text("尚未运行").Style(small) })
					ui.For(func() []automationRun { return item().Runs }, func(run automationRun) string { return run.FireID }, func(run automationRun) {
						text, tone := fireState(run.Status), kit.Secondary
						if at, err := time.Parse(time.RFC3339, run.ScheduledAt); err == nil {
							text = roughly(time.Since(at)) + "前 · " + text
						}
						if run.Error != "" {
							text += " · " + run.Error
						}
						if run.Status == "failed" {
							tone = kit.Red
						}
						ui.Text(text).Selectable().Style(small, st.TextColor(tone))
					})
				})
			})
		})
	})
}

func withoutBlank(parts []string) []string {
	var kept []string
	for _, part := range parts {
		if part != "" {
			kept = append(kept, part)
		}
	}
	return kept
}

func (a *automations) remove(item automation) {
	a.ask(question{title: "删除这个定时任务？", text: "「" + item.Name + "」不会再运行。已经写出的对话会保留。", action: "删除", yes: func() {
		a.mutate(item.key(), item.ProjectID, "automation.delete", doc{"automationId": item.AutomationID}, a.failed)
	}})
}

// formField 是弹窗表单里的一项，star 表示必填，problem 是填写错误。
func formField(label string, star bool, problem func() string, control func()) {
	ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
		ui.Row().Style(kit.Font(12), st.FontWeight(st.Semibold), st.Gap(2)).Children(func() {
			ui.Text(label)
			if star {
				ui.Text("*").Style(st.TextColor(kit.Red)).AccessHidden(true)
			}
		})
		control()
		if problem != nil {
			alert(problem)
		}
	})
}

// confirmBody 是小型弹窗的内容：标题、正文和右下角的按钮。
func confirmBody(title string, content, buttons func()) {
	ui.Column().Style(st.Width(st.Fill), st.Padding(20), st.Gap(14), st.MinHeight(0), st.Shrink(1)).Children(func() {
		ui.Text(title).Role(ui.RoleHeading).Style(kit.Font(16), st.FontWeight(st.Semibold))
		content()
		ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Justify(st.End), st.Gap(8), st.MarginTop(4)).Children(buttons)
	})
}

func (a *automations) editDialog(item automation) {
	title, initial, original := "新建定时任务", newAutomationDraft(), (*automation)(nil)
	if item.AutomationID != "" {
		title, initial, original = "编辑定时任务", draftOfAutomation(item), &item
	}
	draft, failed := ui.NewSignal(initial), ui.NewSignal("")
	problem := ui.NewSignal(draftError{})
	places := ui.Untrack(a.locations)
	first := ""
	if len(places) > 0 {
		first = places[0].value
	}
	place := ui.NewSignal(first)
	close := func() { a.editing.Set(nil) }
	set := func(change func(*automationDraft)) {
		next := draft.Peek()
		change(&next)
		draft.Set(next)
		problem.Set(draftError{})
	}
	wrong := func(field string) func() string {
		return func() string {
			if current := problem.Get(); current.field == field {
				return current.message
			}
			return ""
		}
	}
	finish := func(_ doc, err error) {
		if err != nil {
			failed.Set(err.Error())
			return
		}
		close()
	}
	submit := func() {
		if a.work.name.Peek() != "" {
			return
		}
		failed.Set("")
		input, err := draft.Peek().input(original, item.SessionID, time.Now())
		var invalid *draftError
		if errors.As(err, &invalid) {
			problem.Set(*invalid)
			return
		}
		switch {
		case original != nil:
			a.mutate(item.key(), item.ProjectID, "automation.update", put(input, item.AutomationID, "automationId"), finish)
		case place.Peek() != "personal":
			a.mutate("new", place.Peek(), "automation.create", input, finish)
		default:
			a.Client.Invoke(func(main desk.SessionRef, err error) {
				if err != nil {
					failed.Set(err.Error())
					return
				}
				a.mutate("new", main.ProjectID, "automation.create", input, finish)
			}, "personalMain")
		}
	}
	text := func(label, placeholder string, width float32, value func(*automationDraft) *string) ui.Element {
		field := textField(label, placeholder, func() string { current := draft.Get(); return *value(&current) }, func(next string) {
			set(func(d *automationDraft) { *value(d) = next })
		}).OnSubmit(submit)
		if width > 0 {
			return field.Style(st.Width(px(width)), st.NoShrink(true))
		}
		return field.Style(kit.Grow)
	}
	a.layer(detail{label: title, width: 480, busy: a.work.busy, edited: func() bool { return draft.Get() != initial }, close: close}, func() {
		confirmBody(title, func() {
			formField("要做什么", true, wrong("prompt"), func() {
				prompt := ui.NewSignal(initial.prompt)
				textArea("要做什么", "总结我的未读邮件", prompt).OnChange(func() { set(func(d *automationDraft) { d.prompt = prompt.Peek() }) }).AutoFocus()
			})
			formField("时间", true, wrong("when"), func() {
				ui.Row().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
					choose("重复方式", fixed([]option{{"daily", "每天"}, {"weekdays", "工作日"}, {"interval", "每隔"}, {"once", "一次"}, {"cron", "Cron 表达式"}}), func() string { return draft.Get().when }, func(value string) {
						set(func(d *automationDraft) { d.when = value })
					}, nil).Style(st.Width(px(172)))
					ui.DynamicOn(func() string { return draft.Get().when }, func(when string) {
						switch when {
						case "daily", "weekdays":
							text("时刻", "09:00", 104, func(d *automationDraft) *string { return &d.clock })
						case "interval":
							text("间隔", "", 80, func(d *automationDraft) *string { return &d.every })
							units := []option{{"minutes", "分钟"}, {"hours", "小时"}, {"days", "天"}}
							choose("间隔单位", fixed(units), func() string { return draft.Get().unit }, func(value string) { set(func(d *automationDraft) { d.unit = value }) }, nil).Style(st.Width(px(96)))
						case "once":
							text("日期和时间", time.Now().Add(24*time.Hour).Format("2006-01-02")+" 09:00", 0, func(d *automationDraft) *string { return &d.at })
						case "cron":
							text("Cron 表达式", "分 时 日 月 周", 0, func(d *automationDraft) *string { return &d.cron })
						}
					})
				})
			})
			formField("名称", false, nil, func() {
				ui.Row().Style(st.Width(st.Fill)).Children(func() { text("名称", "", 0, func(d *automationDraft) *string { return &d.name }) })
			})
			if original == nil && len(places) > 1 {
				formField("在哪里运行", false, nil, func() {
					choose("在哪里运行", fixed(places), place.Get, place.Set, nil).Style(st.Width(st.Fill))
				})
			}
			alert(failed.Get)
		}, func() {
			button("取消", secondary, close).Disabled(a.work.busy)
			button("保存", primary, submit).Label("保存任务").Busy(a.work.busy).Disabled(func() bool { return a.work.busy() || blank(draft.Get().prompt) })
		})
	})
}

// moveDialog 在任务所属项目的对话里挑一个改绑。只读第一页最近对话，搜索在已读到的标题里过滤。
func (a *automations) moveDialog(item automation) {
	type session struct{ ID, Title string }
	pages := fetch[struct{ Sessions, PinnedSessions []session }](a.Center, "listSessionTreePage", item.ProjectID, doc{"limit": 50, "includePinnedSessions": true})
	query, failed := ui.NewSignal(""), ui.NewSignal("")
	close := func() { a.moving.Set(nil) }
	visible := func() []session {
		var found []session
		seen := map[string]bool{item.SessionID: true}
		page := pages.get()
		for _, current := range append(append([]session{}, page.PinnedSessions...), page.Sessions...) {
			if !seen[current.ID] && strings.Contains(strings.ToLower(current.Title), strings.ToLower(strings.TrimSpace(query.Get()))) {
				found = append(found, current)
			}
			seen[current.ID] = true
		}
		return found
	}
	a.layer(detail{label: "移到其他对话", width: 440, busy: a.work.busy, close: close}, func() {
		confirmBody("移到其他对话", func() {
			input("搜索对话", "搜索对话", query).AutoFocus()
			alert(func() string {
				if message := failed.Get(); message != "" {
					return message
				}
				return pages.err.Get()
			})
			ui.Show(func() bool { return !pages.ready.Get() && pages.err.Get() == "" }, func() { loadingText("正在读取…") })
			ui.Show(func() bool { return pages.ready.Get() && len(visible()) == 0 }, func() { loadingText("没有对话") })
			ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(280)).Children(func() {
				ui.For(visible, func(s session) string { return s.ID }, func(s session) {
					ui.ButtonBase().Label(s.Title).FocusRing(false).Disabled(a.work.busy).OnClick(func() {
						failed.Set("")
						input := doc{"automationId": item.AutomationID, "name": item.Name, "triggerType": item.TriggerType, "schedule": item.Schedule, "executionTemplate": doc{"prompt": item.Prompt, "sessionId": s.ID}}
						a.mutate(item.key(), item.ProjectID, "automation.update", input, func(_ doc, err error) {
							if err != nil {
								failed.Set(err.Error())
								return
							}
							close()
						})
					}).Style(st.Width(st.Fill), st.NoShrink(true), st.Justify(st.Start), st.Padding(8, 10), st.Radius(8), st.Hover(st.Background(actionHover)), focusOutline).Children(func() { ui.Text(s.Title).Style(st.SingleLine(true), kit.Font(13)) })
				})
			})
		}, func() { button("取消", secondary, close).Disabled(a.work.busy) })
	})
}
