package app

import (
	"fmt"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/settings"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var personalBox = st.Of(st.Width(st.Fill), st.NoShrink(true), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Radius(14), st.Background(kit.Raised), st.Overflow(st.Clip))
var personalDivider = st.Of(st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle))

func personalGroup(title string, extra, body func()) {
	ui.Column().Role(ui.RoleGroup).Label(title).Style(personalBox).Children(func() {
		ui.Row().Style(personalLine, st.MinHeight(40), st.Padding(0, 14), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
			ui.Text(title).Style(kit.Grow, personalTitle)
			if extra != nil {
				extra()
			}
		})
		body()
	})
}

func (p *personalUI) routineAction(r personalRoutine, action string, done func()) {
	p.act(params{"kind": "routine", "projectId": r.ProjectID, "automationId": r.AutomationID, "action": action}, done)
}

func (p *personalUI) routineSwitch(r personalRoutine) {
	if r.Status != "active" && r.Status != "paused" {
		return
	}
	active := r.Status == "active"
	label, action := "恢复", "resume"
	if active {
		label, action = "暂停", "pause"
	}
	settings.Toggle(label+"「"+r.Name+"」", active, func() { p.routineAction(r, action, nil) }, p.busy.Get)
}

func (p *personalUI) routines() {
	detail := ui.NewSignal(routineKey{})
	if data := p.data.Peek(); data != nil && p.routine != "" {
		for _, r := range data.Routines {
			if r.AutomationID == p.routine {
				detail = ui.NewSignal(routineKey{r.ProjectID, r.AutomationID})
			}
		}
	}
	p.routine = ""
	sessions, all := ui.NewSignal(false), ui.NewSignal(false)
	confirm := ui.NewSignal(false)
	back := func() { detail.Set(routineKey{}); sessions.Set(false); confirm.Set(false) }
	ui.Dynamic(func() {
		o := p.data.Get()
		if o == nil {
			return
		}
		now := time.Now()
		if sessions.Get() {
			personalBack(back)
			ui.Text("后台会话").Style(kit.Font(20), st.FontWeight(st.Semibold))
			for _, item := range o.Sessions {
				p.historyRow(item.ProjectID, item.SessionID, personalWhen(item.StartedAt, now), item.Title, "")
			}
			return
		}
		if key := detail.Get(); key.id != "" {
			for _, r := range o.Routines {
				if key == (routineKey{r.ProjectID, r.AutomationID}) {
					p.routineDetail(r, now, func() {
						if detail.Peek() == key {
							back()
						}
					}, confirm)
					return
				}
			}
		}
		running := 0
		for _, r := range o.Runs {
			if r.Status == "running" {
				running++
			}
		}
		ui.Row().Style(st.Width(st.Fill), st.Wrap(true), st.Margin(4, 2), kit.Font(20), st.FontWeight(st.Semibold)).Children(func() {
			ui.Text(fmt.Sprintf("%d 项例行任务。", len(o.Routines)))
			ui.Text("做完会在对话里告诉你。").Style(st.TextColor(kit.Tertiary))
		})
		ui.Row().Style(personalBox, st.Align(st.Center), st.Gap(12), st.Padding(12, 14)).Children(func() {
			ui.Text("今天").Style(personalMuted)
			ui.Text(firstOf(personalCost(o.CostToday), "$0")).Style(kit.Font(18), st.FontWeight(st.Semibold), kit.Tabular)
			ui.Text(fmt.Sprintf("%d 个在运行 · %d 件等你确认", running, len(o.Approvals))).Style(kit.Grow, personalMuted)
			personalButton("shield", "规则", func() { p.s.OpenSettings("个人助手") })
		})
		if len(o.Approvals) > 0 {
			personalGroup("等你确认", nil, func() { p.approvals(o.Approvals) })
		}
		if len(o.Runs) > 0 {
			expanded := all.Get()
			personalGroup("后台运行", func() {
				if len(o.Runs) > 5 {
					label := "全部"
					if expanded {
						label = "收起"
					}
					kit.GhostButton(label, func() { all.Set(!all.Peek()) }).Style(personalMuted)
				}
			}, func() {
				for i, r := range o.Runs {
					if i >= 5 && !expanded {
						break
					}
					p.runRow(r, now, nil)
				}
			})
		}
		personalGroup("例行任务", nil, func() {
			for _, r := range o.Routines {
				ui.Row().Style(personalLine, personalDivider, st.Padding(10, 14)).Children(func() {
					ui.ButtonBase().Label(r.Name).OnClick(func() { confirm.Set(false); detail.Set(routineKey{r.ProjectID, r.AutomationID}) }).Style(kit.Grow, personalClick, st.Direction(st.Vertical), st.Align(st.Start), st.Gap(2)).Children(func() {
						kit.Ellipsis(r.Name).Style(personalTitle, st.MaxWidth(st.Fill))
						tail := r.next(now)
						if r.Status == "active" && len(r.Runs) == 0 && r.LastFireAt.IsZero() {
							tail = "尚未运行"
						}
						kit.Ellipsis(personalJoin(r.ScheduleText, r.EndText, tail)).Style(personalMuted, st.MaxWidth(st.Fill))
					})
					p.routineSwitch(r)
				})
			}
			ui.Row().Style(personalLine, personalDivider, st.Padding(10, 14)).Children(func() {
				personalButton("add", "新建", func() { p.chat(); p.s.currentComposer().AppendText("帮我建一个例行任务：每天") })
				ui.Text("或者直接在对话里说「每天…帮我…」").Style(kit.Grow, personalMuted, st.MaxLines(2))
				kit.GhostButton(fmt.Sprintf("后台会话 %d", len(o.Sessions)), func() { sessions.Set(true) }).Disabled(len(o.Sessions) == 0).Style(personalMuted)
			})
		})
		kit.GhostButton("回到对话", p.chat).Style(st.AlignSelf(st.Start), personalMuted)
	})
}

func personalButton(icon, label string, run func()) ui.Element {
	return ui.ButtonBase().Label(label).OnClick(run).Style(personalClick, st.Background(kit.Soft), st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(6), st.NoShrink(true), st.Padding(6, 10), kit.Font(12.5), st.Disabled(st.Opacity(0.45))).Children(func() { kit.Icon(icon, 14); ui.Text(label) })
}

func personalBack(back func()) {
	personalButton("arrow-left", "例行任务", back).Style(st.AlignSelf(st.Start), st.Background(st.RGBA(0, 0, 0, 0)), personalMuted)
}

func (p *personalUI) historyRow(project, session, at, summary, cost string) {
	ui.ButtonBase().Label(summary).Disabled(project == "" || session == "").OnClick(func() { p.open(project, session) }).Style(personalLine, personalClick, st.Direction(st.Horizontal), st.Padding(8, 2), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
		ui.Text(at).Style(personalMuted, st.Width(kit.Scaled(88)))
		kit.Ellipsis(summary).Style(kit.Grow)
		if cost != "" {
			ui.Text(cost).Style(personalMuted, kit.Tabular)
		}
	})
}

func (p *personalUI) routineDetail(r personalRoutine, now time.Time, back func(), confirm *ui.Signal[bool]) {
	personalBack(back)
	ui.Row().Style(personalLine).Children(func() {
		ui.Text(r.Name).Style(kit.Grow, kit.Font(20), st.FontWeight(st.Semibold))
		p.routineSwitch(r)
	})
	source := ""
	if r.CheckIn {
		source = "设置里打开「主动问候」时建的"
	} else if r.Source != nil {
		where := ""
		if r.Source.SessionID == p.ref.SessionID {
			where = "在主对话里"
		} else if r.Source.SessionID != "" {
			where = "在一条对话里"
		}
		source = r.Source.CreatedAt.Local().Format("1 月 2 日你") + where + "让 Biny 建的"
	}
	if source != "" {
		if r.Source != nil && r.Source.Text != "" {
			source += "：「" + r.Source.Text + "」"
		}
		ui.Text(source).Selectable().Style(personalMuted, st.Width(st.Fill))
	}
	line := func(k, v string) {
		ui.Row().Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
			ui.Text(k).Style(st.Width(kit.Scaled(48)), st.TextColor(kit.Tertiary))
			ui.Text(v).Selectable().Style(kit.Grow)
		})
	}
	line("时间", personalJoin(r.ScheduleText, r.next(now)))
	line("结束", firstOf(r.EndText, "不会自己结束，做到了 Biny 会告诉你并删掉它"))
	line("运行", "在所属文件夹里单独运行，结果贴回主对话")
	ui.Column().Style(personalBox, st.Padding(10, 12), st.Gap(6), st.Radius(10)).Children(func() {
		ui.Text("每次做什么").Style(personalMuted)
		ui.Text(r.Prompt).Selectable().PreserveSpaces().Style(st.Width(st.Fill), st.LineHeight(1.6))
	})
	ui.Row().Style(personalLine, st.Wrap(true)).Children(func() {
		personalButton("play", "立即运行", func() { p.routineAction(r, "run", nil) }).Disabled(func() bool { return p.busy.Get() || r.Status != "active" })
		if r.Status == "active" {
			kit.Button("暂停", func() { p.routineAction(r, "pause", nil) }).Disabled(p.busy)
		} else if r.Status == "paused" {
			kit.Button("恢复", func() { p.routineAction(r, "resume", nil) }).Disabled(p.busy)
		}
		ui.Box().Style(kit.Grow)
		ui.Show(confirm, func() {
			kit.Button("取消", func() { confirm.Set(false) }).Disabled(p.busy)
			kit.Button("确认删除", func() { p.routineAction(r, "delete", back) }).Disabled(p.busy).Style(st.TextColor(kit.Red))
		}, func() {
			personalButton("trash", "删除例行任务", func() { confirm.Set(true) }).Disabled(p.busy).Style(st.TextColor(kit.Red))
		})
	})
	personalSection("最近运行")
	if len(r.Runs) == 0 {
		personalEmpty("还没有运行过。")
	}
	for _, run := range r.Runs {
		label, _ := run.statusLabel()
		text := personalJoin(label, run.Summary)
		if run.Status == "completed" {
			text = firstOf(run.Summary, label)
			if run.Told {
				text += " · 告诉了你"
			}
		}
		p.historyRow(run.ProjectID, run.SessionID, personalWhen(run.StartedAt, now), text, personalCost(run.CostUSD))
	}
}

func (r personalRun) statusLabel() (string, st.Color) {
	switch r.Status {
	case "running":
		return "运行中", kit.Amber
	case "waiting":
		return "等你确认", kit.Amber
	case "failed":
		return "失败", kit.Red
	case "completed":
		return "完成", kit.Green
	case "cancelled":
		return "已停止", kit.Tertiary
	}
	return r.Status, kit.Tertiary
}

func (p *personalUI) runRow(r personalRun, now time.Time, popup *ui.Signal[bool]) {
	ui.Row().Style(personalLine, personalDivider, st.Padding(10, 14), st.When(r.Quiet, st.Opacity(.7))).Children(func() {
		ui.ButtonBase().Label(r.Title).Disabled(r.ProjectID == "" || r.SessionID == "").OnClick(func() {
			if popup != nil {
				popup.Set(false)
			}
			p.open(r.ProjectID, r.SessionID)
		}).Style(personalClick, kit.Grow, st.Direction(st.Vertical), st.Gap(2), st.Align(st.Start)).Children(func() {
			status, tone := r.statusLabel()
			personalHead(r.Title, status, tone)
			kind := "例行任务"
			if r.Kind == "dispatch" {
				kind = "派发"
				if popup != nil {
					kind = "后台运行"
				}
			}
			meta := personalJoin(kind, r.ago(now))
			if popup != nil {
				if r.Summary != "" {
					meta += " — " + r.Summary
				}
			} else {
				personalSummary(r.Summary, 1)
			}
			kit.Ellipsis(meta).Style(personalMuted, st.MaxWidth(st.Fill))
		})
		if popup != nil {
			kit.Icon("chevron", 14).Style(st.Rotate(-90), st.TextColor(kit.Tertiary))
			return
		}
		if r.Kind == "dispatch" && r.active() {
			kit.Button("停止", func() { p.act(params{"kind": "stop-run", "runId": r.ID}, nil) }).Disabled(p.busy)
		}
		if r.CostUSD != nil {
			ui.Text(personalCost(r.CostUSD)).Style(personalMuted, kit.Tabular)
		}
	})
}

func (p *personalUI) runningButton() {
	open := ui.NewSignal(false)
	count := func() int {
		n := 0
		if o := p.data.Get(); o != nil {
			for _, r := range o.Runs {
				if r.active() {
					n++
				}
			}
		}
		return n
	}
	ui.Show(func() bool { return p.tab.Get() == "对话" && (count() > 0 || open.Get()) }, func() {
		label := func() string { return fmt.Sprintf("%d 个在运行", count()) }
		anchor := ui.ButtonBase().Label(label).Expanded(open).OnClick(func() { open.Set(!open.Peek()) }).Style(personalClick, st.NoShrink(true), st.Direction(st.Horizontal), st.Height(kit.Scaled(26)), st.Padding(0, 9), st.Align(st.Center), st.Gap(6), kit.Font(12), st.TextColor(kit.Secondary), st.Radius(999), st.When(open, st.Background(kit.Hover))).Children(func() { personalDot("后台运行"); ui.Text(label) })
		kit.Popover(anchor, open, "运行中的任务", 400, ui.Placement{Side: ui.SideTop}, func(panel ui.Element) {
			ui.Row().Style(personalLine, st.Height(40), st.Padding(0, 8)).Children(func() {
				ui.Text("运行中的任务").Style(personalTitle, kit.Grow)
				kit.FilledIconButton("close", 26, 14, "关闭", func() { open.Set(false) })
			})
			size := ui.Current().Size()
			ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(func() float32 { return size.Get().Height * 0.52 })).Children(func() {
				ui.Dynamic(func() {
					o := p.data.Get()
					if o == nil {
						return
					}
					now := time.Now()
					for _, run := range o.Runs {
						if run.active() {
							p.runRow(run, now, open)
						}
					}
					n := 0
					for _, run := range o.Runs {
						if !run.active() {
							if n == 0 {
								personalSection("最近")
							}
							p.runRow(run, now, open)
							n++
							if n == 3 {
								break
							}
						}
					}
				})
			})
			kit.GhostButton("全部后台运行和例行任务", func() { open.Set(false); p.tab.Set("例行任务") }).Style(st.Width(st.Fill), st.Justify(st.Start), personalMuted)
		})
	})
}
