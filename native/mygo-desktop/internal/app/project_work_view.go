package app

import (
	"slices"
	"strconv"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	workRailWidth = float32(288)
	// workChatWidth 是显示右侧一栏时至少留给对话的宽度。
	workChatWidth  = float32(600)
	workPanelWidth = float32(340)
)

func (w workItem) color() st.Color {
	switch w.Status {
	case "running":
		return kit.WorkRunning
	case "waiting", "review":
		return kit.WorkNeeds
	case "failed", "interrupted":
		return kit.WorkFailed
	case "done":
		return kit.WorkDone
	}
	return kit.Tertiary
}

// lively 表示要醒目显示：在做的，或等你处理的。
func (w workItem) lively() bool { return w.Status == "running" || w.needsYou() }

func workState(item func() workItem) ui.Element {
	return ui.Text(func() string { return item().state() }).Style(st.NoShrink(true), st.NoWrap(true), kit.Font(12), st.FontWeight(st.Medium), st.TextColor(func() st.Color { return item().color() }))
}

// card 是项目对话里的一件事。进展都在原处更新，点开在右边看经过和结果。
func (w *projectWork) card(row *Row) {
	item := func() workItem {
		data := row.data.Get()
		if found := w.item(data.WorkID); found != nil {
			return *found
		}
		return workItem{WorkID: data.WorkID, Title: data.Title, Status: "unknown"}
	}
	known := func() bool { return w.item(row.data.Get().WorkID) != nil }
	selected := func() bool { return w.selected.Get() != "" && w.selected.Get() == row.data.Get().WorkID }
	ui.ButtonBase().Label(func() string {
		if !known() {
			return item().Title
		}
		return item().Title + "，" + item().state()
	}).Expanded(selected).Disabled(func() bool { return !known() }).FocusRing(false).
		OnClick(func() { w.toggle(row.data.Peek().WorkID) }).Style(
		st.Direction(st.Horizontal), st.Width(st.Fill), st.MinWidth(0), st.Align(st.Center), st.Justify(st.Start), st.Gap(10), st.Padding(10, 14), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Raised), kit.Lift,
		st.Hover(st.BorderColor(kit.BorderStrong)), st.When(selected, st.BorderColor(kit.Accent)), kit.FocusRing, kit.Interactive(kit.Quick),
	).Children(func() {
		workDot(item, 7, 0)
		ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
			ui.Text(func() string { return item().Title }).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(kit.SizeBody), st.FontWeight(st.Medium), st.TextColor(kit.Text))
			ui.Show(func() bool { return known() && item().now() != "" }, func() {
				ui.Text(func() string { return item().now() }).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(13), st.TextColor(kit.Tertiary))
			})
		})
		ui.Show(func() bool { return item().prLabel() != "" }, func() {
			ui.Text(func() string { return item().prLabel() }).Style(st.NoShrink(true), st.NoWrap(true), kit.Font(12), st.TextColor(kit.Tertiary))
		})
		ui.Show(known, func() { workBadge(item) })
	})
}

// prLabel 是卡片上的 PR 状态；状态那一栏已经说了的不再说一遍。
func (w workItem) prLabel() string {
	if w.PR == nil || w.note() != "" || w.Fixing != nil {
		return ""
	}
	return w.PR.name() + " " + w.PR.status()
}

// handoff 写明这句话补充给了哪件事，交错了当场就能看出来；点它打开那件事。
func (w *projectWork) handoff(row *Row) {
	label := func() string { return "交给「" + row.data.Get().Title + "」" }
	ui.ButtonBase().Label(label).Disabled(func() bool { return w.item(row.data.Get().WorkID) == nil }).FocusRing(false).
		OnClick(func() { w.toggle(row.data.Peek().WorkID) }).Style(
		st.Direction(st.Horizontal), st.AlignSelf(st.Start), st.MaxWidth(st.Percent(100)), st.MinWidth(0), st.Align(st.Center), st.Gap(6), st.Height(28), st.Padding(0, 8), st.Margin(0, -8), st.Radius(8), kit.Font(13), st.TextColor(kit.Secondary),
		st.Hover(st.Background(kit.HoverTint), st.TextColor(kit.Text)), kit.FocusRing, kit.Interactive(kit.Quick),
	).Children(func() {
		kit.Icon("corner-down-right", 13).Style(st.TextColor(kit.Accent))
		ui.Text(label).Style(st.SingleLine(true), st.MinWidth(0))
	})
}

// recipient 在选中一件事后写明下一句话直接交给它；没有选中时由 Biny 安排，不另外说明。
func (w *projectWork) recipient() {
	title := func() string {
		if item := w.target(); item != nil {
			return item.Title
		}
		return ""
	}
	ui.Show(func() bool { return w.s.viewingProjectMain() && w.target() != nil }, func() {
		ui.Row().Role(ui.RoleGroup).Label("交给谁").Style(st.Width(st.Fill), st.MinWidth(0), st.Height(27), st.NoShrink(true), st.Align(st.Center), st.Gap(5), st.Padding(0, 12, 3, 12), kit.Font(kit.SizeSmall), st.TextColor(kit.Secondary)).Children(func() {
			kit.Icon("corner-down-right", 12)
			ui.Text(func() string { return "交给「" + title() + "」" }).Style(st.SingleLine(true), st.MinWidth(0), st.FontWeight(st.Medium))
			kit.IconButton("close", 18, 11, "改由 Biny 安排", func() { w.selected.Set("") })
		})
	})
}

// welcome 是还没说过话的项目对话。
func (w *projectWork) welcome() {
	ui.Column().Style(st.Grow(1), st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.Padding(24), st.PaddingRight(func() float32 { return 24 + w.s.panels.RailInset() })).Children(func() {
		ui.Text(func() string { return w.s.work.overview.Get()[w.s.project.Get()].Name }).Role(ui.RoleHeading).Style(kit.Font(20), st.FontWeight(st.Medium), st.TextAlign(st.Center))
		ui.Text("想做什么，直接说。几件事可以放在一句话里，Biny 会分开做，每件一张卡片，做完等你看。").Style(st.MaxWidth(420), kit.Font(14), st.LineHeight(1.6), st.TextColor(kit.Secondary), st.TextAlign(st.Center))
	})
}

type workPane int

const (
	paneNone workPane = iota
	paneList
	paneDetail
)

func (w *projectWork) pane() workPane {
	switch {
	case !w.s.viewingProjectMain() || w.s.panels.Open():
		return paneNone
	case w.target() != nil:
		return paneDetail
	case w.panel.Get():
		return paneList
	}
	return paneNone
}

// slidePanel 让右侧一栏带着宽度推开、收回。
var slidePanel = st.Of(
	ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 240 * time.Millisecond, Ease: ui.CubicBezier(0.23, 1, 0.32, 1)}, Opacity: true, ExitDuration: 180 * time.Millisecond}),
	st.Enter(st.Collapse(true), st.Opacity(0)), st.Exit(st.Collapse(true), st.Opacity(0)),
)

// rail 是项目对话右侧的一栏，从输入框上方的概况打开：列出项目里的事，点一件在原处换成它的详情。工具面板打开时让出位置。
func (w *projectWork) rail() {
	s, c := w.s, ui.Current()
	width := func() float32 {
		return min(max((c.Size().Get().Width-s.side.layout.flow.Get())*0.42, 300), workPanelWidth)
	}
	ui.Show(func() bool { return w.pane() != paneNone }, func() {
		ui.Column().Role(ui.RoleComplementary).Label("项目里的事").Style(st.Width(width), st.Height(st.Fill), st.NoShrink(true), st.BorderWidth(0, 0, 0, 1), st.BorderColor(kit.Border), st.Background(kit.Surface), st.PaddingTop(titlebarHeight), slidePanel).Children(func() {
			// 先从详情回到列表，再收起。
			ui.Shortcut(0, ui.KeyEscape, func() {
				if s.ModalOpen() {
					return
				}
				if ui.Untrack(w.pane) == paneDetail {
					w.back()
					return
				}
				w.closePanel()
			})
			ui.DynamicOn(w.pane, func(pane workPane) {
				switch pane {
				case paneList:
					w.list()
				case paneDetail:
					ui.DynamicOn(w.selected.Get, func(id string) {
						if id != "" {
							w.detail()
						}
					})
				}
			})
		})
	})
}

// back 从一件事回到列表。
func (w *projectWork) back() {
	w.panel.Set(true)
	w.selected.Set("")
}

func (w *projectWork) list() {
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(6.5), st.Padding(4, 10, 8, 16)).Children(func() {
		kit.Icon("network", 14).Style(st.TextColor(kit.Secondary))
		ui.Text("项目里的事").Role(ui.RoleHeading).Style(kit.Grow, st.SingleLine(true), kit.Font(13), st.FontWeight(st.Semibold), st.TextColor(kit.Text))
		kit.IconButton("file-text", 26, 14, "项目说明", func() {
			w.s.dialogs.preferences.Set(projectTarget{ID: w.scope, Name: w.s.workspace.Peek().Project.Name})
		}).Tooltip("项目说明：每件事都照着做")
		kit.IconButton("close", 26, 14, "关闭项目里的事", w.closePanel)
	})
	ui.ScrollView().Style(kit.GrowDown, st.Width(st.Fill), st.Padding(0, 10, 19.5, 10)).Children(func() {
		open, closed := func() []string { return workIDs(w.openItems()) }, func() []string { return workIDs(w.closedItems()) }
		ui.Box().AccessHidden(true).Style(st.Height(1), st.NoShrink(true), st.Margin(0, 6.5, 6.5, 6.5), st.Background(kit.BorderSubtle))
		ui.Show(func() bool { return len(open()) > 0 }, func() {
			ui.Text(func() string { return strconv.Itoa(len(open())) + " 件没了结" }).Style(st.NoShrink(true), st.Height(24), st.Padding(3, 6.5), kit.Font(11), st.FontWeight(st.Medium), st.LineHeight(1.43), st.TextColor(kit.Tertiary))
		})
		ui.For(open, workKey, func(id string) { w.row(id, false) })
		ui.Show(func() bool { return len(open()) == 0 }, func() {
			ui.Text("没有在做的，也没有等你的。").Style(st.Padding(6, 10), kit.Font(13), st.TextColor(kit.Tertiary))
		})
		ui.Show(func() bool { return len(closed()) > 0 }, func() {
			shown := ui.NewSignal(false)
			label := func() string { return "做完了（" + strconv.Itoa(len(closed())) + "）" }
			ui.ButtonBase().Label(label).Expanded(shown).FocusRing(false).OnClick(func() { shown.Set(!shown.Peek()) }).Style(
				st.Direction(st.Horizontal), st.Width(st.Fill), st.NoShrink(true), st.Height(30), st.Margin(10, 0, 0, 0), st.Padding(0, 8), st.Gap(5), st.Align(st.Center), st.Justify(st.Start), st.Radius(8), kit.Font(kit.SizeSmall), st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text)), kit.FocusRing, hoverFade,
			).Children(func() {
				kit.Chevron90(shown.Get, 12)
				ui.Text(label)
			})
			kit.Reveal(shown.Get, func() { ui.For(closed, workKey, func(id string) { w.row(id, true) }) })
		})
	})
}

// row 是右侧一栏里的一件事：标题，状态、PR 和时间，再两行正在做什么或要你定什么。
func (w *projectWork) row(id string, dim bool) {
	item := w.live(id)
	lively := func() bool { return !dim && item().lively() }
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.When(func() bool { return dim }, st.Opacity(0.72))).Children(func() {
		ui.ButtonBase().Label(func() string { return "查看 " + item().Title }).FocusRing(false).OnClick(func() { w.toggle(id) }).Style(
			st.Direction(st.Vertical), st.Width(st.Fill), st.Align(st.Start), st.Gap(3), st.Padding(8, 10), st.Radius(10), st.Hover(st.Background(kit.HoverTint)), kit.FocusRing, kit.Interactive(kit.Quick),
		).Children(func() {
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6)).Children(func() {
				w.s.markTitle(ui.Text(func() string { return item().Title }).Style(kit.Grow, st.SingleLine(true), st.TextAlign(st.Start), kit.Font(13), st.TextColor(kit.Secondary), st.When(lively, st.TextColor(kit.Text), st.FontWeight(st.Medium))))
				workDot(item, 6.5, int(id[len(id)-1]))
			})
			// 高度固定，状态变化时下面的文字不跳。
			ui.Row().Style(st.Width(st.Fill), st.Height(18), st.Align(st.Center), st.Gap(5), kit.Font(11), st.TextColor(kit.Tertiary)).Children(func() {
				workBadge(item)
				ui.Show(func() bool { return item().PR != nil }, func() {
					ui.Text(func() string {
						if pr := item().PR; pr != nil {
							return "· " + pr.name()
						}
						return ""
					}).Style(st.NoShrink(true), st.NoWrap(true))
				})
				ui.Text(func() string { w.s.clock.Get(); return "· " + personalWhen(item().UpdatedAt, time.Now()) }).Style(st.SingleLine(true), st.MinWidth(0))
			})
			ui.Show(func() bool { return item().now() != "" }, func() {
				ui.Text(func() string { return item().now() }).Style(st.MaxLines(2), st.Width(st.Fill), st.TextAlign(st.Start), kit.Font(12), st.LineHeight(1.45), st.TextColor(kit.Tertiary), st.When(lively, st.TextColor(kit.Secondary)))
			})
		})
		ui.Show(lively, func() {
			ui.Box().AccessHidden(true).IgnoreInput(true).Style(st.Position(st.Absolute), st.Left(2), st.Top(9), st.Bottom(9), st.Width(2), st.Radius(1), st.Background(func() st.Color { return kit.Fade(item().color(), 0.75) }))
		})
	})
}

// workBadge 是状态的小标签：在做和等你的带描边，其余只写字。
func workBadge(item func() workItem) {
	color := func() st.Color { return item().color() }
	text := func() string { return item().state() }
	ui.Show(func() bool { return item().lively() }, func() {
		ui.Row().Style(st.NoShrink(true), st.Height(17), st.Padding(0, 5.5), st.Radius(4.5), st.Align(st.Center), st.Gap(4), st.BorderWidth(1), st.BorderColor(func() st.Color { return kit.Fade(color(), 0.42) }), st.Background(kit.Fade(kit.Text, 0.045))).Children(func() {
			ui.Box().AccessHidden(true).Style(st.Size(5), st.Radius(2.5), st.NoShrink(true), st.Background(color))
			ui.Text(text).Style(st.NoWrap(true), kit.Font(10.5), st.LineHeight(1.2), st.FontWeight(st.Medium), st.TextColor(color))
		})
	}, func() {
		ui.Text(text).Style(st.NoShrink(true), st.NoWrap(true), kit.Font(11), st.TextColor(kit.Tertiary))
	})
}

// live 跟着记录更新；记录短暂读不到时留着上一次的内容。
func (w *projectWork) live(id string) func() workItem {
	var last workItem
	return func() workItem {
		if item := w.item(id); item != nil {
			last = *item
		}
		return last
	}
}

func (w *projectWork) detail() {
	id := w.selected.Peek()
	item := w.live(id)
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(6.5), st.Padding(4, 10, 8, 10)).Children(func() {
		kit.IconButton("chevron-left", 26, 15, "回到项目里的事", w.back)
		w.s.markTitle(ui.Text(func() string { return item().Title }).Role(ui.RoleHeading).Style(kit.Grow, st.SingleLine(true), st.MinWidth(0), kit.Font(13), st.FontWeight(st.Semibold), st.LineHeight(1.4)).TooltipTruncated())
		ui.Show(func() bool { return item().SessionID != "" }, func() {
			kit.IconButton("external", 26, 13, "打开完整对话", func() { w.open(ui.Untrack(item)) })
		})
		kit.IconButton("close", 26, 14, "收起这件事", w.closePanel)
	})
	ui.ScrollView().Style(kit.GrowDown, st.Width(st.Fill), st.Padding(3, 16, 19.5, 16)).Children(func() {
		ui.Row().Style(st.NoShrink(true), st.Height(18), st.Align(st.Center), st.Gap(5), kit.Font(11), st.TextColor(kit.Tertiary)).Children(func() {
			workBadge(item)
			ui.Text(func() string { w.s.clock.Get(); return "· " + personalWhen(item().UpdatedAt, time.Now()) }).Style(st.NoWrap(true))
		})
		heading := func(label string) {
			ui.Text(label).Role(ui.RoleHeading).Style(st.Margin(12, 0, 6, 0), kit.Font(12), st.FontWeight(st.Medium), st.TextColor(kit.Tertiary))
		}
		ui.Show(func() bool { return item().active() && !item().asking() }, func() {
			heading("现在")
			ui.Text(func() string { return item().now() }).Selectable().Style(kit.Font(13), st.LineHeight(1.55), st.TextColor(kit.Text))
		})
		ui.DynamicOn(func() string { return item().ask() }, func(ask string) {
			if ask != "" {
				heading(ui.Untrack(item).state())
				w.ask(ui.Untrack(item), false)
			}
		})
		ui.Show(func() bool { return item().PR != nil }, func() {
			heading("PR")
			w.pullRequest(item)
		})
		ui.Show(func() bool { return !item().active() && item().Reason != "" }, func() {
			heading("停下的原因")
			ui.Text(func() string { return item().Reason }).Selectable().Style(kit.Font(13), st.LineHeight(1.55), st.TextColor(func() st.Color { return item().color() }))
		})
		ui.DynamicOn(func() string { return item().Result }, func(result string) {
			if result == "" {
				return
			}
			label := "结果"
			if ui.Untrack(item).active() {
				label = "上一次的结果"
			}
			heading(label)
			w.s.markdownView(result, w.s.markdownOptions(13))
		})
		ui.Show(func() bool { return item().Then != "" && item().Status != "cancelled" }, func() {
			heading("做完以后")
			ui.Text(func() string { return item().Then }).Selectable().Style(kit.Font(13), st.LineHeight(1.55), st.TextColor(kit.Text))
		})
		heading("你说的")
		ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
			ui.Dynamic(func() {
				for _, request := range item().Requests {
					ui.Column().Style(st.Width(st.Fill), st.Gap(3), st.Padding(8, 11), st.Radius(10), st.Background(kit.Soft)).Children(func() {
						ui.Text(request.Text).Selectable().Style(kit.Font(13), st.LineHeight(1.5), st.TextColor(kit.Text))
						if len(request.Files) > 0 {
							ui.Text("附件："+strings.Join(request.Files, "、")).Selectable().Style(kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Secondary))
						}
						ui.Text(personalWhen(request.At, time.Now())).Style(kit.Font(11), st.TextColor(kit.Tertiary))
					})
				}
			})
		})
		ui.Show(func() bool { return item().Branch != "" }, func() {
			heading("改动在")
			ui.Text(func() string { return item().Branch }).Selectable().Style(kit.TextMono, st.TextColor(kit.Secondary))
		})
		ui.Show(func() bool { return item().Model != "" }, func() {
			heading("用的模型")
			ui.Text(func() string { return item().Model }).Selectable().Style(kit.TextMono, st.TextColor(kit.Secondary))
		})
	})
	w.actions(item)
}

// pullRequest 写明它开的 PR 现在怎样，点开在浏览器里看；有等你定的，把内容写在下面。
func (w *projectWork) pullRequest(item func() workItem) {
	text := func(show func(pr workPR) string) func() string {
		return func() string {
			if pr := item().PR; pr != nil {
				return show(*pr)
			}
			return ""
		}
	}
	name, status := text(workPR.name), text(workPR.status)
	ui.ButtonBase().Label(func() string { return "打开 " + name() + "，" + status() }).Tooltip(text(func(pr workPR) string { return pr.URL })).FocusRing(false).OnClick(func() { w.openPR(ui.Untrack(item)) }).Style(
		st.Direction(st.Horizontal), st.Width(st.Fill), st.MinWidth(0), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Height(32), st.Padding(0, 10), st.Radius(9), st.Background(kit.Soft), st.Hover(st.Background(kit.Hover)), kit.FocusRing, kit.Interactive(kit.Quick),
	).Children(func() {
		ui.Text(name).Style(kit.Grow, kit.Font(13), st.TextColor(kit.Text))
		ui.Text(status).Style(kit.Font(12), st.TextColor(kit.Secondary))
		kit.Icon("arrow-up-right", 12).Style(st.TextColor(kit.Tertiary))
	})
	ui.Show(func() bool { return item().note() != "" }, func() {
		ui.Text(func() string { return item().note() }).Selectable().Style(st.MarginTop(8), kit.Font(13), st.LineHeight(1.55), st.TextColor(kit.Text))
	})
}

func (w *projectWork) openPR(item workItem) {
	if item.PR != nil && strings.HasPrefix(item.PR.URL, "https://") {
		w.s.platform.OpenURL(item.PR.URL)
	}
}

// workShape 决定一件事现在有哪些按钮。
type workShape struct {
	status         string
	branch, asking bool
	// pr 是 PR 的状态，没有时为空；note 表示 PR 上有等你定的。
	pr   string
	note bool
}

func (w workItem) shape() workShape {
	shape := workShape{status: w.Status, branch: w.Branch != "", asking: w.asking(), note: w.note() != ""}
	if w.PR != nil {
		shape.pr = w.PR.State
	}
	return shape
}

func (now workShape) primary() bool {
	return !slices.Contains([]string{"queued", "running", "done"}, now.status) && !now.asking
}

type workChoice struct {
	label string
	run   func(workItem)
}

// choices 是这时能做的，第一个是最可能要点的。请求本身的按钮在 ask 里。
func (w *projectWork) choices(now workShape) []workChoice {
	act := func(label, action string) workChoice {
		return workChoice{label, func(item workItem) { w.act(item, action) }}
	}
	switch now.status {
	case "waiting":
		if now.asking {
			return []workChoice{act("停下", "stop")}
		}
		return []workChoice{{"去看看要同意什么", w.open}, act("停下", "stop")}
	case "queued", "running":
		return []workChoice{act("停下", "stop")}
	case "failed", "interrupted":
		return []workChoice{{"接着做", w.resume}, act("不用做了", "stop")}
	case "cancelled":
		return []workChoice{{"接着做", w.resume}}
	case "review":
		if now.note {
			return []workChoice{act("让它处理", "handle"), {"打开 PR", w.openPR}, act("先不管", "accept")}
		}
		if now.pr == "open" {
			return []workChoice{{"打开 PR", w.openPR}, act("没问题", "accept")}
		}
		if now.branch {
			return []workChoice{act("合并到项目", "merge"), act("没问题", "accept")}
		}
		return []workChoice{act("没问题", "accept")}
	case "done":
		if now.pr == "open" {
			return []workChoice{{"打开 PR", w.openPR}}
		}
		// 压缩合并的认不出来，分支还留着；已经在 PR 里合并过的不用再合并。
		if now.branch && now.pr != "merged" {
			return []workChoice{act("合并到项目", "merge")}
		}
	}
	return nil
}

// actions 只放这时用得上的按钮，第一个是最可能要点的；没有可做的就不占地方。
func (w *projectWork) actions(item func() workItem) {
	ui.Show(func() bool { return w.failure.Get() != "" || len(w.choices(item().shape())) > 0 }, func() {
		ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(8), st.Padding(10, 16, 14, 16), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
			ui.Show(func() bool { return w.failure.Get() != "" }, func() {
				ui.Text(w.failure).Role(ui.RoleAlert).Selectable().Style(kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Red))
			})
			ui.DynamicOn(func() workShape { return item().shape() }, func(now workShape) {
				ui.Row().Style(st.Width(st.Fill), st.Wrap(true), st.Gap(8), st.Align(st.Center)).Children(func() {
					for i, choice := range w.choices(now) {
						kit.KeyButton(choice.label, 0, i == 0 && now.primary(), func() { choice.run(ui.Untrack(item)) }).Disabled(w.acting)
					}
				})
			})
		})
	})
}
