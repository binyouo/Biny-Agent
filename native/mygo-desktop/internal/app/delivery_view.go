package app

import (
	"fmt"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/settings"
)

// above 让信息条的弹层都在它上方展开，不盖住输入框。
var above = ui.Placement{Side: ui.SideTop, Offset: 6, EdgeMargin: 8}

func pullLook(pull pullRequest) (icon, state string, tone st.Color) {
	switch {
	case pull.State == "merged":
		return "merge", "已合入", kit.AgentPurple
	case pull.State == "closed":
		return "pull-closed", "已关闭", kit.Red
	case pull.Draft:
		return "pull-draft", "草稿", kit.Tertiary
	}
	return "pull-request", "打开", kit.Green
}

func checkLook(state string) (icon, label string, tone st.Color) {
	switch state {
	case "failed":
		return "circle-close", "未通过", kit.Red
	case "running":
		return "circle-dot", "运行中", kit.Amber
	case "skipped":
		return "circle-slash", "已跳过", kit.Tertiary
	}
	return "circle-check", "已通过", kit.Green
}

func stripDivider() {
	ui.Box().Style(st.Width(1), st.Height(14), st.Margin(0, 3), st.NoShrink(true), st.Background(kit.Border))
}

// pullChips 是当前分支的 PR 和它的 CI 结论。
func (d *deliveryView) pullChips() {
	pull := func() pullRequest { return d.pull.Get().Pull }
	found := func() bool { return d.pull.Get().Status == "found" }
	ui.Show(found, func() {
		d.pullChip(pull)
		ui.Show(func() bool { return found() && pull().CI != "none" }, func() { d.checksChip(pull) })
		stripDivider()
	})
}

func (d *deliveryView) pullChip(pull func() pullRequest) {
	open := ui.NewSignal(false)
	trigger := ui.ButtonBase().Label(func() string {
		_, state, _ := pullLook(pull())
		return fmt.Sprintf("PR #%d，%s", pull().Number, state)
	}).Tooltip(func() string {
		if open.Get() {
			return ""
		}
		return pull().Title
	}).FocusRing(false).OnClick(func() { open.Set(!open.Peek()) }).Style(contextTrigger, st.NoShrink(true), litWhen(open)).Children(func() {
		ui.Dynamic(func() {
			icon, _, tone := pullLook(pull())
			kit.Icon(icon, 13).Style(st.TextColor(tone))
		})
		ui.Text(func() string { return fmt.Sprintf("#%d", pull().Number) }).Style(st.NoWrap(true), kit.Tabular)
	})
	kit.Popover(trigger, open, "关联的拉取请求", 300, above, func(ui.Element) {
		p := ui.Untrack(pull)
		listHeading("关联的拉取请求", "1")
		icon, state, tone := pullLook(p)
		visit := func() { open.Set(false); d.s.platform.OpenURL(p.URL) }
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(2)).Children(func() {
			ui.ButtonBase().Label(fmt.Sprintf("打开 %s#%d，%s", p.Repository, p.Number, state)).Tooltip(p.Title).FocusRing(false).OnClick(visit).Style(popRow, kit.Grow, st.Height(30)).Children(func() {
				kit.Icon(icon, 14).Style(st.TextColor(tone))
				ui.Text(p.Repository).Style(st.SingleLine(true), st.MinWidth(0), st.Shrink(1))
				ui.Text(fmt.Sprintf("#%d", p.Number)).Style(st.NoWrap(true), st.NoShrink(true), st.MarginLeft(-6), kit.Tabular)
				ui.Text(state).Style(st.NoShrink(true), st.NoWrap(true), st.Padding(1, 5), st.Radius(5), st.Background(kit.Hover), st.TextColor(kit.Secondary), kit.Font(11))
			})
			more := ui.NewSignal(false)
			button := ui.ButtonBase().Label("PR 操作").FocusRing(false).Style(
				st.Size(26), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(7), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), kit.Interactive(kit.Quick), kit.FocusRing, litWhen(more),
			).Children(func() { kit.Icon("more", 14) })
			kit.DropMenu(button, more, kit.MenuOption{Label: "PR 操作菜单", Width: 170, Place: ui.Placement{Side: ui.SideRight, Offset: 8, EdgeMargin: 8}}, func(m *kit.Menu) {
				m.Item("globe", "在 GitHub 打开", visit)
				m.Copy("复制链接", p.URL)
			})
		})
	})
}

func (d *deliveryView) checksChip(pull func() pullRequest) {
	open := ui.NewSignal(false)
	label := func() string {
		_, state, _ := checkLook(pull().CI)
		return fmt.Sprintf("CI %s %d/%d", state, pull().passed(), len(pull().Checks))
	}
	trigger := ui.ButtonBase().Label(label).Tooltip(func() string {
		if open.Get() {
			return ""
		}
		return label()
	}).FocusRing(false).OnClick(func() { open.Set(!open.Peek()) }).Style(contextTrigger, st.NoShrink(true), litWhen(open)).Children(func() {
		ui.Dynamic(func() {
			icon, _, tone := checkLook(pull().CI)
			kit.Icon(icon, 13).Style(st.TextColor(tone))
		})
	})
	kit.Popover(trigger, open, "CI 检查", 320, above, func(ui.Element) {
		ui.Dynamic(func() {
			p := pull()
			_, state, tone := checkLook(p.CI)
			listHeading("CI "+state, fmt.Sprintf("%d/%d", p.passed(), len(p.Checks))).Style(st.TextColor(tone))
			ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(292)).Children(func() {
				ui.Column().Style(st.Width(st.Fill)).Children(func() {
					for _, check := range p.Checks {
						d.checkRow(check)
					}
				})
			})
		})
	})
}

func (d *deliveryView) checkRow(check pullCheck) {
	icon, state, tone := checkLook(check.State)
	duration := checkDuration(check.Seconds)
	name := check.Name + "，" + state
	if duration != "" {
		name += "，" + duration
	}
	ui.ButtonBase().Label(name).DimDisabled(false).Disabled(check.URL == "").FocusRing(false).OnClick(func() { d.s.platform.OpenURL(check.URL) }).Style(popRow, st.Width(st.Fill), st.Height(24)).Children(func() {
		kit.Icon(icon, 13).Style(st.TextColor(tone))
		ui.Text(check.Name).Style(kit.Grow, st.SingleLine(true))
		if duration != "" {
			ui.Text(duration).Style(st.NoShrink(true), st.NoWrap(true), kit.Font(11), st.TextColor(kit.Tertiary))
		}
	})
}

var popRow = st.Of(
	st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(7), st.Padding(0, 8), st.Radius(7), st.MinWidth(0), kit.Font(kit.SizeSmall), st.TextColor(kit.Text),
	st.Hover(st.Background(kit.Hover)), kit.FocusRing, kit.Colors(100*time.Millisecond),
)

func listHeading(title, count string) ui.Element {
	return ui.Row().Style(st.Align(st.Center), st.Gap(6), st.Padding(4, 8, 5, 8), kit.Font(12), st.TextColor(kit.Secondary)).Children(func() {
		ui.Text(title).Style(st.FontWeight(st.Medium), st.NoWrap(true))
		ui.Text(count).Style(kit.Tabular, st.NoWrap(true), st.TextColor(kit.Tertiary))
	})
}

// autoChip 是自动交付的当前进展，单击打开看板。
func (d *deliveryView) autoChip() {
	ui.Show(func() bool { return d.auto.Get() != nil }, func() {
		text := func() string {
			if auto := d.auto.Get(); auto != nil {
				return auto.text(d.pull.Get().Pull)
			}
			return ""
		}
		stalled := func() bool { return d.auto.Get().stalled() }
		ui.ButtonBase().Label(func() string { return "自动交付 · " + text() }).Tooltip("查看自动交付").FocusRing(false).OnClick(d.show).Style(
			contextTrigger, st.NoShrink(true), st.TextColor(kit.Secondary), st.When(stalled, st.TextColor(kit.Amber), st.Background(kit.AmberBg)),
		).Children(func() {
			kit.Icon("rocket", 13)
			ui.Text(func() string { return "自动交付 · " + text() }).Style(st.NoWrap(true), kit.Tabular)
		})
	})
}

// changeCount 是还没提交的行数。
func (d *deliveryView) changeCount() {
	changes := func() gitChanges {
		if changes := d.changes.Get(); changes != nil {
			return *changes
		}
		return gitChanges{}
	}
	ui.Show(func() bool { return changes().Files > 0 }, func() {
		ui.Row().Role(ui.RoleGroup).Label(func() string {
			return fmt.Sprintf("%d 个文件未提交，新增 %d 行，删除 %d 行", changes().Files, changes().Added, changes().Removed)
		}).Tooltip(func() string { return fmt.Sprintf("%d 个文件未提交", changes().Files) }).Style(
			st.NoShrink(true), st.Align(st.Center), st.Gap(5), st.Padding(0, 6), kit.Font(kit.SizeSmall), kit.Tabular,
		).Children(func() {
			ui.Show(func() bool { return changes().Added+changes().Removed > 0 }, func() {
				ui.Show(func() bool { return changes().Added > 0 }, func() {
					ui.Text(func() string { return "+" + grouped(changes().Added) }).Style(st.NoWrap(true), st.TextColor(kit.Green))
				})
				ui.Show(func() bool { return changes().Removed > 0 }, func() {
					ui.Text(func() string { return "−" + grouped(changes().Removed) }).Style(st.NoWrap(true), st.TextColor(kit.Red))
				})
			}, func() {
				ui.Text(func() string { return fmt.Sprintf("%d 个文件", changes().Files) }).Style(st.NoWrap(true), st.TextColor(kit.Tertiary))
			})
		})
	})
}

// actionButton 是一体的主按钮和展开菜单。没有要做的事时只留菜单。
func (d *deliveryView) actionButton() {
	open := ui.NewSignal(false)
	action := ui.NewMemo(d.action)
	blocked := func() bool { return d.blocked() != "" }
	segment := st.Of(
		st.Direction(st.Horizontal), st.Height(24), st.Align(st.Center), st.Justify(st.Center), kit.Font(kit.SizeSmall), st.TextColor(kit.Text),
		st.Hover(st.Background(kit.Fade(kit.Text, 0.07))), st.Disabled(st.Opacity(0.45)), kit.FocusRing, kit.Colors(120*time.Millisecond),
	)
	ui.Show(func() bool { return d.changes.Get() != nil && d.changes.Get().Branch != "" }, func() {
		ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Radius(8), st.Background(kit.Fade(kit.Text, 0.07)), st.Overflow(st.Clip)).Children(func() {
			ui.Show(func() bool { return action.Get().label != "" }, func() {
				ui.ButtonBase().Label(func() string { return action.Get().label }).Tooltip(func() string { return firstOf(d.blocked(), action.Get().tip) }).
					FocusRing(false).Disabled(blocked).OnClick(func() { d.ask(action.Peek().prompt) }).Style(segment, st.Padding(0, 9)).Children(func() {
					ui.Text(func() string { return action.Get().label }).Style(st.NoWrap(true))
				})
				ui.Box().Style(st.Width(1), st.Height(12), st.Background(kit.Fade(kit.Text, 0.14)))
			})
			trigger := ui.ButtonBase().Label("交付菜单").FocusRing(false).Style(segment, st.Width(24), st.TextColor(kit.Tertiary), litWhen(open)).Children(func() { kit.Chevron180(open.Get, 10) })
			kit.DropMenu(trigger, open, kit.MenuOption{Label: "交付菜单", Width: 190, Place: ui.Placement{Side: ui.SideTop, Align: st.End, Offset: 8, EdgeMargin: 8}}, d.menu)
		})
	})
}

func (d *deliveryView) menu(m *kit.Menu) {
	blocked := d.blocked() != ""
	commit := d.commitAction()
	m.Item("commit", commit.label, func() { d.ask(commit.prompt) }).Disabled(blocked || !d.pending())
	// 提交面板只跟随项目目录，看不到独立工作树里的改动。
	if !d.s.inWorktree() {
		m.Item("file-diff", "选择文件提交…", func() { d.s.panels.Show(panels.Commit) })
	}
	if d.creatable() {
		m.Item("pull-request", "创建 PR", func() { d.ask(promptCreate) }).Disabled(blocked)
	} else {
		merge := d.mergeAction()
		m.Item("merge", merge.label, func() { d.ask(merge.prompt) }).Disabled(blocked || !d.pull.Get().Pull.mergeable() || d.pending())
	}
	m.Separator()
	m.Item("rocket", "自动交付…", d.show)
}

// unavailable 是现在不能开启自动交付的原因。
func (d *deliveryView) unavailable() string {
	changes, lookup := d.changes.Get(), d.pull.Get()
	switch {
	case changes == nil || changes.Branch == "":
		return "当前不在任何分支上。"
	case !changes.HasRemote:
		return "当前仓库没有远端，无法创建 PR。"
	case changes.OnDefault:
		return "当前在默认分支 " + changes.Branch + "，请先切换到功能分支。"
	case lookup.Status == "":
		return "正在读取 PR…"
	case lookup.Status == "unavailable":
		return lookup.Message
	case (lookup.Status == "none" || lookup.Pull.State != "open") && !d.creatable():
		return "当前分支没有可以交付的改动。"
	}
	return ""
}

func (d *deliveryView) dialog() {
	kit.Dialog(d.open, 416, "自动交付", d.busy.Get, func() {
		ui.Column().Style(st.Padding(16), st.Gap(14)).Children(func() {
			ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
				kit.Icon("rocket", 17)
				ui.Text("自动交付").Role(ui.RoleHeading).Style(kit.Grow, kit.Font(kit.SizeTitle), st.FontWeight(st.Semibold))
				kit.IconButton("close", 24, 15, "关闭", func() { d.open.Set(false) })
			})
			ui.Text(d.summary).Style(st.MarginTop(-8), kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Secondary))
			ui.Show(func() bool { return d.failure.Get() != "" }, func() { kit.ErrorText(d.failure) })
			ui.DynamicOn(func() string {
				switch auto := d.auto.Get(); {
				case auto == nil:
					return "off"
				case d.editing.Get():
					return "editing"
				case auto.stalled():
					return "stalled"
				}
				return "running"
			}, func(state string) {
				switch state {
				case "off":
					d.setup()
				case "editing":
					d.choices()
					d.footer(func() {
						d.button("取消", false, func() { d.editing.Set(false); d.options.Set(d.auto.Peek().Options) })
						d.button("保存", true, func() { options := d.options.Peek(); d.mutate("delivery.update", &options) })
					})
				default:
					d.progress(state == "stalled")
				}
			})
		})
	})
}

func (d *deliveryView) summary() string {
	if pull := d.pull.Get(); pull.Status == "found" && pull.Pull.State == "open" {
		return fmt.Sprintf("由 Biny 自动推进 #%d，合入后关闭。Biny 退出期间暂停。", pull.Pull.Number)
	}
	return "由 Biny 创建 PR 并自动推进，合入后关闭。Biny 退出期间暂停。"
}

func (d *deliveryView) button(label string, primary bool, run func()) ui.Element {
	button := kit.Button
	if primary {
		button = kit.PrimaryButton
	}
	return button(label, run).Disabled(d.busy)
}

func (d *deliveryView) footer(content func()) { kit.Actions(content).Style(st.PaddingTop(2)) }

func callout(tone, background st.Color, icon string, text func() string) {
	ui.Row().Role(ui.RoleStatus).Style(st.Gap(8), st.Padding(9, 11), st.Radius(9), st.Background(background)).Children(func() {
		kit.Icon(icon, 14).Style(st.TextColor(tone), st.MarginTop(2))
		ui.Text(text).Style(kit.Grow, kit.Font(12), st.LineHeight(1.5))
	})
}

func (d *deliveryView) setup() {
	start := func() { options := d.options.Peek(); d.mutate("delivery.start", &options) }
	ui.Show(func() bool { return d.unavailable() != "" }, func() {
		callout(kit.Amber, kit.AmberBg, "info", d.unavailable)
	}, func() {
		ui.Show(d.creatable, func() {
			callout(kit.Secondary, kit.Soft, "info", func() string {
				return "当前分支还没有 PR，已有改动。可以只创建 PR，也可以创建后接着自动推进。"
			})
		})
	})
	d.choices()
	d.footer(func() {
		d.button("取消", false, func() { d.open.Set(false) })
		ui.Show(func() bool { return d.unavailable() == "" && d.creatable() }, func() {
			d.button("仅创建 PR", false, func() { d.open.Set(false); d.ask(promptCreate) }).Disabled(func() bool { return d.busy.Get() || d.blocked() != "" })
			d.button("创建并开始", true, start)
		}, func() {
			d.button("开始", true, start).Disabled(func() bool { return d.busy.Get() || d.unavailable() != "" })
		})
	})
}

var mergeMethods = []struct{ value, label string }{{"auto", "仓库默认"}, {"squash", "Squash"}, {"merge", "Merge"}, {"rebase", "Rebase"}}

func mergeMethod(value string) string {
	for _, method := range mergeMethods {
		if method.value == value {
			return method.label
		}
	}
	return mergeMethods[0].label
}

func (d *deliveryView) choices() {
	line := func(title, detail string, control func()) {
		ui.Row().Style(st.Align(st.Center), st.Gap(12), st.MinHeight(38)).Children(func() {
			ui.Column().Style(kit.Grow, st.Gap(1)).Children(func() {
				ui.Text(title)
				ui.Text(detail).Style(kit.Font(12), st.TextColor(kit.Tertiary))
			})
			control()
		})
	}
	toggle := func(title, detail string, field func(*deliveryOptions) *bool) {
		line(title, detail, func() {
			settings.Switch(title, func() bool { options := d.options.Get(); return *field(&options) }, func(on bool) {
				options := d.options.Peek()
				*field(&options) = on
				d.options.Set(options)
			}, d.busy.Get)
		})
	}
	ui.Column().Style(st.Gap(4)).Children(func() {
		toggle("修 CI", "检查未通过时修复并推送，最多 3 次", func(o *deliveryOptions) *bool { return &o.FixCI })
		toggle("解冲突", "和目标分支冲突时解决并推送，最多 3 次", func(o *deliveryOptions) *bool { return &o.ResolveConflicts })
		toggle("合入", "CI 通过后直接合入，不再询问", func(o *deliveryOptions) *bool { return &o.Merge })
		ui.Show(func() bool { return d.options.Get().Merge }, func() {
			line("合入方式", "仓库不允许时会停下等你处理", func() {
				open := ui.NewSignal(false)
				label := func() string { return mergeMethod(d.options.Get().Method) }
				trigger := ui.ButtonBase().Label(func() string { return "合入方式：" + label() }).FocusRing(false).Disabled(d.busy).Style(contextTrigger, st.NoShrink(true), st.Height(28), st.Padding(0, 9), st.BorderWidth(1), st.BorderColor(kit.Border), st.TextColor(kit.Text), litWhen(open)).Children(func() {
					ui.Text(label).Style(st.NoWrap(true))
					kit.Chevron180(open.Get, 10)
				})
				kit.DropMenu(trigger, open, kit.MenuOption{Label: "合入方式菜单", Width: 160, Place: ui.Placement{Align: st.End, Offset: 6, EdgeMargin: 8}}, func(m *kit.Menu) {
					for _, method := range mergeMethods {
						m.Choice(method.label, d.options.Peek().Method == method.value, func() {
							options := d.options.Peek()
							options.Method = method.value
							d.options.Set(options)
						})
					}
				})
			})
		})
	})
}

func (d *deliveryView) progress(stalled bool) {
	ui.Dynamic(func() {
		auto, pull := d.auto.Get(), d.pull.Get().Pull
		if auto == nil {
			return
		}
		if stalled {
			callout(kit.Amber, kit.AmberBg, "warning", func() string { return auto.Status.Message + "。" })
		}
		ui.Column().Role(ui.RoleList).Label("自动交付进度").Style(st.Gap(2)).Children(func() {
			for index, step := range auto.Steps {
				icon, tone, note := "circle-check", kit.Green, time.UnixMilli(step.At).Format("15:04")
				switch step.State {
				case "running":
					icon, tone, note = "circle-dot", kit.Amber, "进行中"
				case "failed", "stopped":
					icon, tone = "circle-close", kit.Red
				case "settled":
					// 停下时最后一步没有得到想要的结果，不标成完成。
					if stalled && index == len(auto.Steps)-1 {
						icon, tone = "circle-alert", kit.Amber
					}
				}
				stepRow(icon, tone, stepLabel(step.Step, step.Attempt), note)
			}
			if auto.Status.State == "waiting" || auto.Status.State == "ready" {
				stepRow("circle-dot", kit.Amber, auto.text(pull), "")
			}
			if auto.Options.Merge && !stalled && auto.Status.Step != "merge" {
				stepRow("circle", kit.Tertiary, "合入", mergeMethod(auto.Options.Method))
			}
		})
	})
	d.footer(func() {
		if stalled {
			ui.Show(func() bool { pull := d.pull.Get(); return pull.Status == "found" && pull.Pull.URL != "" }, func() {
				label, page := "查看 PR", ""
				if reason := d.auto.Peek().Status.Reason; reason == "ci_limit" || reason == "ci_failed" {
					label, page = "查看 CI", "/checks"
				}
				d.button(label, false, func() { d.s.platform.OpenURL(d.pull.Peek().Pull.URL + page) })
			})
		}
		d.button("关闭自动交付", false, func() { d.mutate("delivery.stop", nil) })
		if stalled {
			d.button("重新开始", true, func() { options := d.auto.Peek().Options; d.mutate("delivery.start", &options) })
		} else {
			d.button("修改选项", false, func() { d.editing.Set(true) })
		}
	})
}

func stepRow(icon string, tone st.Color, label, note string) {
	ui.Row().Role(ui.RoleListItem).Label(label+" "+note).Style(st.Align(st.Center), st.Gap(9), st.MinHeight(28)).Children(func() {
		kit.Icon(icon, 15).Style(st.TextColor(tone))
		ui.Text(label).Style(kit.Grow, st.SingleLine(true))
		ui.Text(note).Style(st.NoWrap(true), kit.Font(12), kit.Tabular, st.TextColor(kit.Tertiary))
	})
}
