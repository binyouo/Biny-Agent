package app

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var personalMuted = st.Of(kit.Font(12), st.TextColor(kit.Tertiary))
var personalTitle = st.Of(kit.Font(13), st.FontWeight(st.Semibold), st.TextColor(kit.Text))
var personalClick = st.Of(st.Radius(10), st.Hover(st.Background(kit.Hover)), st.Pressed(st.Scale(0.99)), kit.FocusRing, kit.Interactive(kit.Quick))
var personalLine = st.Of(st.Width(st.Fill), st.Align(st.Center), st.Gap(10), st.NoShrink(true))

func personalDot(label string) {
	ui.Box().Role(ui.RoleStatus).Label(label).Style(st.Size(6), st.NoShrink(true), st.Radius(3), st.Background(kit.Amber))
}

// title 是主对话的标题栏，右边的按钮显示或收起今天的安排，有事等你时带一个点。
func (p *personalUI) title() {
	ui.Text("Biny").Role(ui.RoleHeading).Style(kit.Font(kit.SizeBody), st.FontWeight(st.Medium), st.Padding(0, 6), st.TextColor(kit.Text))
	ui.Box().Style(kit.Grow)
	label := func() string {
		if p.railVisible() {
			return "收起今天的安排"
		}
		return "显示今天的安排"
	}
	ui.ButtonBase().Label(label).Tooltip(label).Expanded(p.railVisible).FocusRing(false).OnClick(p.toggleRail).Style(
		st.Direction(st.Horizontal), st.NoShrink(true), st.Align(st.Center), st.Gap(6), st.Height(28), st.Padding(0, 9), st.Radius(8), kit.Font(12.5), st.TextColor(kit.Secondary),
		st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), kit.FocusRing, kit.Interactive(kit.Quick),
	).Children(func() {
		kit.Icon("calendar", 14)
		ui.Text("今天")
		ui.Show(func() bool { o := p.data.Get(); return !p.railVisible() && o != nil && o.attention(time.Now()) > 0 }, func() { personalDot("有事等你处理") })
	})
}

func (p *personalUI) toggleRail() {
	open := !ui.Untrack(p.railVisible)
	p.view.Set(personalView{})
	p.s.panels.Close()
	p.showRail(open)
}

// showRail 只在放得下时记住你收起了没有；放不下时是临时盖上去的一层。
func (p *personalUI) showRail(open bool) {
	if ui.Untrack(p.railRoom) {
		p.s.personalRailClosed.Set(!open)
		return
	}
	p.over.Set(open)
}

// railSpace 是侧栏以外的宽度，railRoom 表示放得下对话和右侧一栏。
func (p *personalUI) railSpace() float32 { return p.c.Size().Get().Width - p.s.side.layout.flow.Get() }
func (p *personalUI) railRoom() bool     { return p.railSpace() >= workChatWidth+workRailWidth }

func (p *personalUI) railVisible() bool {
	if p.s.panels.Open() {
		return false
	}
	if p.railRoom() {
		return !p.s.personalRailClosed.Get()
	}
	return p.over.Get()
}

// rail 是主对话右侧的一栏：等你处理的、今天接下来、替你记着的和定期会做的；点开一项在原处看详情。
func (p *personalUI) rail() {
	narrow := func() bool { return !p.railRoom() }
	width := func() float32 {
		if narrow() {
			return min(p.railSpace(), 340)
		}
		if p.view.Get().kind != "" {
			return min(max(p.railSpace()*0.42, 300), 420)
		}
		return workRailWidth
	}
	ui.Show(p.railVisible, func() {
		ui.Column().Role(ui.RoleComplementary).Label("今天的安排").Style(st.Width(width), st.Height(st.Fill), st.NoShrink(true), st.BorderWidth(0, 0, 0, 1), st.BorderColor(kit.Border), st.Background(kit.Surface), st.PaddingTop(titlebarHeight),
			st.When(narrow, st.Position(st.Absolute), st.Top(0), st.Right(0), st.Shadow(st.BoxShadow{Y: 8, Blur: 28, Spread: -10, Color: kit.ShadowSidebar})),
		).Children(func() {
			ui.Show(narrow, func() {
				kit.IconButton("close", 26, 14, "关闭今天的安排", p.toggleRail).Style(st.Position(st.Absolute), st.Top(10), st.Right(10))
			})
			ui.DynamicOn(p.view.Get, func(view personalView) {
				ui.ScrollView().Style(kit.GrowDown, st.Width(st.Fill), st.Padding(2, 14, 20, 14)).Children(func() {
					ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(6)).Children(func() {
						ui.Show(func() bool { return p.failure.Get() != "" }, func() {
							ui.Row().Style(personalLine).Children(func() {
								ui.Text(p.failure).Role(ui.RoleAlert).Selectable().Style(kit.Grow, kit.Font(12), st.TextColor(kit.Red))
								kit.Button("重新读取", p.refresh).Disabled(p.busy)
							})
						})
						ui.Show(func() bool { return p.data.Get() == nil && p.failure.Get() == "" }, func() { personalEmpty("正在读取…") })
						switch view.kind {
						case "routine":
							p.routine(view.routine)
						case "runs":
							p.runs()
						default:
							p.home()
						}
					})
				})
			})
		})
	})
}

func (p *personalUI) home() {
	ended := ui.NewSignal(false)
	ui.Dynamic(func() {
		o := p.data.Get()
		if o == nil {
			return
		}
		now := time.Now()
		if n := o.attention(now); n > 0 {
			personalSection(fmt.Sprintf("等你处理 %d", n))
			p.approvals(o.Approvals)
			for _, r := range o.failed(now) {
				var open func()
				if r.ProjectID != "" && r.SessionID != "" {
					open = func() { p.open(r.ProjectID, r.SessionID) }
				}
				personalResultRow("circle-alert", r.Title, personalClock(r.when()), "没做成："+firstOf(r.Summary, "中途出错了"), open)
			}
		}
		var kept, regular, today, past []personalRoutine
		for _, r := range o.Routines {
			switch {
			case !r.running():
				past = append(past, r)
			case r.Once:
				kept = append(kept, r)
			default:
				regular = append(regular, r)
				if r.Status == "active" && personalDay(r.NextFireAt, now) == "今天" {
					today = append(today, r)
				}
			}
		}
		soonest := func(a, b personalRoutine) int { return a.NextFireAt.Compare(b.NextFireAt) }
		slices.SortStableFunc(today, soonest)
		slices.SortStableFunc(kept, soonest)
		if len(today) > 0 {
			personalSection("接下来")
			for _, r := range today {
				p.routineRow(r, personalClock(r.NextFireAt), "")
			}
		}
		personalSection("Biny 替你记着")
		for _, r := range kept {
			p.keptRow(r, now)
		}
		if len(kept) == 0 {
			personalHint("说一声「明天提醒我…」，就会记在这里。")
		}
		personalSection("定期会做的")
		for _, r := range regular {
			note := personalJoin(r.ScheduleText, r.EndText)
			if r.Status == "paused" {
				note = personalJoin("已暂停", note)
			}
			p.routineRow(r, "", note)
		}
		if len(regular) == 0 {
			personalHint("比如「每天早上告诉我天气」。")
		}
		ui.Row().Style(personalLine, st.Wrap(true), st.Gap(6), st.Margin(8, 0, 0, 0)).Children(func() {
			personalButton("add", "新建", func() {
				p.over.Set(false)
				p.s.FocusInput()
				p.s.currentComposer().AppendText("帮我建一个例行任务：每天")
			})
			personalButton("layers", "后台记录", func() { p.show(personalView{kind: "runs"}) })
			personalButton("shield", "规则", func() { p.s.OpenSettings("个人助手") })
		})
		if len(past) > 0 {
			label := fmt.Sprintf("已结束 %d", len(past))
			personalFold(label, ended, func() {
				for _, r := range past {
					p.routineRow(r, "", r.ScheduleText)
				}
			})
		}
	})
}

func personalFold(label string, open *ui.Signal[bool], body func()) {
	ui.ButtonBase().Label(label).Expanded(open).OnClick(func() { open.Set(!open.Peek()) }).Style(personalClick, st.AlignSelf(st.Start), st.Direction(st.Horizontal), st.Align(st.Center), st.Padding(5, 6), st.Margin(4, 0, 0, -2), st.Gap(5), personalMuted).Children(func() {
		ui.Text(label)
		kit.Chevron90(open.Get, 11)
	})
	kit.Reveal(open.Get, body)
}

// routineRow 是右侧列表里的一项，at 是今天的时间，note 是安排。
func (p *personalUI) routineRow(r personalRoutine, at, note string) {
	ui.ButtonBase().Label(strings.TrimSpace(at+" "+r.Name)).FocusRing(false).OnClick(func() { p.show(personalView{kind: "routine", routine: r.key()}) }).Style(
		personalClick, st.Direction(st.Horizontal), st.Width(st.Fill), st.NoShrink(true), st.Align(st.Start), st.Justify(st.Start), st.Gap(10), st.Padding(5, 4), st.When(r.Status == "paused", st.Opacity(0.6)),
	).Children(func() {
		if at != "" {
			ui.Text(at).Style(st.Width(kit.Scaled(38)), st.NoShrink(true), kit.Font(12.5), st.LineHeight(1.5), kit.Tabular, st.TextColor(kit.Tertiary))
		}
		ui.Column().Style(kit.Grow, st.Gap(1)).Children(func() {
			ui.Text(r.Name).Style(st.Width(st.Fill), st.MaxLines(2), kit.Font(13), st.LineHeight(1.45), st.TextColor(kit.Text))
			if note != "" {
				ui.Text(note).Style(st.Width(st.Fill), st.MaxLines(2), personalMuted, st.LineHeight(1.45))
			}
		})
	})
}

// keptRow 是答应过你的一件事：点圆圈划掉，点文字看详情。
func (p *personalUI) keptRow(r personalRoutine, now time.Time) {
	key := r.key()
	crossed := func() bool { return p.crossing.items.Has(key) }
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Start), st.Gap(4)).Children(func() {
		ui.ButtonBase().Role(ui.RoleCheckBox).Label("划掉 "+r.Name).Checked(crossed).FocusRing(false).OnClick(func() { p.crossing.toggle(r) }).Style(
			st.Size(28), st.NoShrink(true), st.Radius(14), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Accent)), kit.FocusRing, kit.Interactive(kit.Quick),
		).Children(func() {
			kit.IconOf(func() string {
				if crossed() {
					return "circle-check"
				}
				return "circle"
			}, 16)
		})
		ui.ButtonBase().Label(r.Name).FocusRing(false).OnClick(func() { p.show(personalView{kind: "routine", routine: key}) }).Style(
			personalClick, kit.Grow, st.Direction(st.Vertical), st.Align(st.Start), st.Gap(1), st.Padding(4, 4), st.When(crossed, st.Opacity(0.55)),
		).Children(func() {
			ui.Text(r.Name).Style(st.Width(st.Fill), st.MaxLines(2), kit.Font(13), st.LineHeight(1.45), st.TextColor(kit.Text), st.Strikethrough(crossed))
			ui.Text(func() string {
				if crossed() {
					return "已划掉，再点一下圆圈找回"
				}
				return r.due(now)
			}).Style(personalMuted, st.LineHeight(1.45))
		})
	})
}

// crossUndo 是划掉之后还能找回的时间，过了才真的删除。
const crossUndo = 5 * time.Second

// crossing 是刚划掉、还没删除的事。
type crossing struct {
	p       *personalUI
	items   *ui.Set[routineKey]
	pending map[routineKey]func()
}

func newCrossing(p *personalUI) *crossing {
	return &crossing{p: p, items: ui.NewSet[routineKey](), pending: map[routineKey]func(){}}
}

func (x *crossing) toggle(r personalRoutine) {
	key := r.key()
	if cancel := x.pending[key]; cancel != nil {
		cancel()
		delete(x.pending, key)
		x.items.Delete(key)
		return
	}
	if !x.items.PeekHas(key) {
		x.items.Add(key)
		x.pending[key] = x.p.c.After(crossUndo, func() { x.remove(key) })
	}
}

func (x *crossing) remove(key routineKey) {
	delete(x.pending, key)
	x.p.s.client.Invoke(func(_ any, err error) {
		if err != nil {
			x.items.Delete(key)
			x.p.s.warn("没有划掉：" + err.Error())
		}
		x.p.refresh()
	}, "personalAction", params{"kind": "routine", "projectId": key.project, "automationId": key.id, "action": "delete"})
}

// flush 在离开主对话时把划掉的立即删除，不留到下次。
func (x *crossing) flush() {
	for key, cancel := range x.pending {
		cancel()
		x.remove(key)
	}
}

func personalEmpty(text string) {
	ui.Text(text).Style(st.Margin(12, 10), kit.Font(13), st.TextColor(kit.Tertiary))
}

func personalSection(text string) {
	ui.Text(text).Role(ui.RoleHeading).Style(personalMuted, st.FontWeight(st.Medium), st.Margin(12, 4, 0, 4))
}

func personalHint(text string) {
	ui.Text(text).Style(st.Width(st.Fill), st.Padding(2, 4), personalMuted, st.LineHeight(1.5))
}

func personalIcon(icon string) {
	bg, fg := kit.Soft, kit.Secondary
	switch icon {
	case "hand":
		bg, fg = kit.AmberBg, kit.Amber
	case "circle-alert":
		bg, fg = kit.RedBg, kit.Red
	}
	ui.Box().Style(st.Size(28), st.NoShrink(true), st.Radius(8), st.Justify(st.Center), st.Align(st.Center), st.Background(bg), st.TextColor(fg)).Children(func() { kit.Icon(icon, 15) })
}

func personalHead(title, aside string, color st.Color) {
	ui.Row().Style(personalLine).Children(func() {
		kit.Ellipsis(title).Style(kit.Grow, personalTitle)
		if aside != "" {
			ui.Text(aside).Style(kit.Font(12), st.TextColor(color), st.NoShrink(true), kit.Tabular)
		}
	})
}

func personalSummary(text string, lines int) {
	if text != "" {
		ui.Text(text).Style(kit.Font(12.5), st.LineHeight(1.5), st.TextColor(kit.Secondary), st.MaxLines(lines), st.Width(st.Fill)).TooltipTruncated()
	}
}

func personalResultRow(icon, title, at, summary string, open func()) {
	var row ui.Element
	if open != nil {
		row = ui.ButtonBase().Label(title).FocusRing(false).OnClick(open).Style(personalClick, st.Direction(st.Horizontal))
	} else {
		row = ui.Row()
	}
	row.Style(st.Width(st.Fill), st.Gap(10), st.Padding(9, 10), st.NoShrink(true), st.Align(st.Start)).Children(func() {
		personalIcon(icon)
		ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() { personalHead(title, at, kit.Tertiary); personalSummary(summary, 2) })
	})
}

func (p *personalUI) approvals(items []personalApproval) {
	for _, item := range items {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(10), st.Padding(9, 10), st.NoShrink(true)).Children(func() {
			personalIcon("hand")
			ui.Column().Style(kit.Grow, st.Gap(4)).Children(func() {
				personalHead(item.Title, "", kit.Tertiary)
				source := ""
				if item.Source != "" {
					source = "来自 " + item.Source
				}
				personalSummary(personalJoin("等你确认", item.Detail, item.Preview, source), 2)
				ui.Row().Style(st.Gap(8), st.MarginTop(4)).Children(func() {
					if item.NeedsConfirmation {
						kit.Button("打开处理", func() { p.open(item.ProjectID, item.SessionID) })
						return
					}
					resolve := func(approved bool) {
						p.act(params{"kind": "approval", "projectId": item.ProjectID, "requestId": item.RequestID, "approved": approved}, nil)
					}
					kit.Button("拒绝", func() { resolve(false) }).Disabled(p.busy)
					kit.PrimaryButton("批准", func() { resolve(true) }).Disabled(p.busy)
				})
			})
		})
	}
}
