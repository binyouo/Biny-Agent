package app

import (
	"fmt"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var personalMuted = st.Of(kit.Font(12), st.TextColor(kit.Tertiary))
var personalTitle = st.Of(kit.Font(13), st.FontWeight(st.Semibold), st.TextColor(kit.Text))
var personalClick = st.Of(st.Radius(10), st.Hover(st.Background(kit.Hover)), st.Pressed(st.Scale(0.99)), kit.FocusRing, kit.Interactive(kit.Quick))
var personalLine = st.Of(st.Width(st.Fill), st.Align(st.Center), st.Gap(10), st.NoShrink(true))

func personalTabs(name string, labels []string, value *ui.Signal[string], badge func() bool) {
	height, pad, font := float32(26), float32(14), float32(13)
	if name == "日期" {
		height, pad, font = 24, 12, 12
	}
	thumb := new(int)
	ui.Row().Role(ui.RoleTabList).Label(name).FocusGroup(ui.Horizontal).Style(st.AlignSelf(st.Center), st.MaxWidth(st.Fill), st.Background(kit.SegmentTrack), st.Padding(2), st.Radius(999), st.BorderWidth(1), st.BorderColor(kit.Fade(kit.BorderSubtle, 0.7))).Children(func() {
		for _, label := range labels {
			label := label
			selected := func() bool { return value.Get() == label }
			ui.ButtonBase().Role(ui.RoleTab).AccessSelected(selected).Label(label).OnClick(func() { value.Set(label) }).FocusRing(false).Style(
				st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Center), st.Gap(5), st.MinWidth(0), st.Padding(0, pad), st.Height(func() float32 { return min(38, height*kit.Scale()) }), st.Radius(999), kit.Font(font), st.TextColor(kit.Secondary),
				st.Hover(st.TextColor(kit.Text)), st.Pressed(st.Scale(0.97)), st.When(selected, st.TextColor(kit.Text), st.FontWeight(st.Medium)), kit.FocusRing, kit.Interactive(kit.Quick),
			).Children(func() {
				ui.Show(selected, func() { kit.SlidingThumb(thumb, 999) })
				kit.Ellipsis(label)
				if label == "今日" {
					ui.Show(badge, func() { personalDot("有事等你处理") })
				}
			})
		}
	})
}

func personalDot(label string) {
	ui.Box().Role(ui.RoleStatus).Label(label).Style(st.Size(6), st.NoShrink(true), st.Radius(3), st.Background(kit.Amber))
}

func (p *personalUI) tabs() {
	personalTabs("个人助手", []string{"对话", "今日", "例行任务"}, p.tab, func() bool {
		data := p.data.Get()
		return data != nil && data.attention("今天", time.Now()) > 0
	})
}

func (p *personalUI) page() {
	ui.DynamicOn(p.tab.Get, func(tab string) {
		if tab == "对话" {
			return
		}
		ui.ScrollView().Role(ui.RoleTabPanel).Label(tab).Style(st.Position(st.Absolute), st.Top(titlebarHeight), st.Left(0), st.Right(0), st.Bottom(0), st.Padding(14, 32, 32, 32), st.PaddingRight(func() float32 { return 32 + p.s.panels.RailInset() }), st.Align(st.Center)).Children(func() {
			ui.Column().Style(st.Width(st.Fill), st.MaxWidth(680), st.NoShrink(true), st.Gap(8), kit.FadeRise(kit.Base, 6)).Children(func() {
				ui.Show(func() bool { return p.failure.Get() != "" }, func() {
					ui.Row().Style(personalLine).Children(func() {
						ui.Text(p.failure).Role(ui.RoleAlert).Selectable().Style(kit.Grow, kit.Font(12), st.TextColor(kit.Red))
						kit.Button("重新读取", p.refresh).Disabled(p.busy)
					})
				})
				ui.Show(func() bool { return p.data.Get() == nil && p.failure.Get() == "" }, func() { personalEmpty("正在读取…") })
				if tab == "今日" {
					p.today()
				} else {
					p.routines()
				}
			})
		})
	})
}

func personalEmpty(text string) {
	ui.Text(text).Style(st.Margin(12, 10), kit.Font(13), st.TextColor(kit.Tertiary))
}

func personalSection(text string) {
	ui.Text(text).Style(personalMuted, st.FontWeight(st.Medium), st.Margin(10, 10, 0, 10))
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
		ui.Row().Style(st.Width(st.Fill), st.Gap(10), st.Padding(9, 10), st.NoShrink(true)).Children(func() {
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

func (p *personalUI) today() {
	day := ui.NewSignal("今天")
	quiet := ui.NewSignal(false)
	ui.Watch(day.Get, func(_, _ string) { quiet.Set(false) })
	personalTabs("日期", []string{"今天", "昨天", "更早"}, day, nil)
	ui.Dynamic(func() {
		o := p.data.Get()
		if o == nil {
			return
		}
		now, d := time.Now(), day.Get()
		date := now
		if d == "昨天" {
			date = now.AddDate(0, 0, -1)
		}
		title := d
		if d != "更早" {
			title = date.Format("1月2日") + " 周" + string([]rune("日一二三四五六")[date.Weekday()])
		}
		attention := o.attention(d, now)
		var morning, afternoon, skipped []personalResult
		for _, r := range o.Results {
			if personalDay(r.CreatedAt, now) != d {
				continue
			}
			switch {
			case r.Status == "skipped":
				skipped = append(skipped, r)
			case r.CreatedAt.Local().Hour() >= 12:
				afternoon = append(afternoon, r)
			default:
				morning = append(morning, r)
			}
		}
		count := len(morning) + len(afternoon)
		ui.Row().Style(personalLine, st.Padding(6, 10, 0, 10), st.Wrap(true)).Children(func() {
			ui.Text(title).Style(kit.Font(18), st.FontWeight(st.Semibold))
			ui.Text(fmt.Sprintf("%d 件等你处理 · %d 条结果", attention, count)).Style(personalMuted)
		})
		if attention > 0 {
			personalSection(fmt.Sprintf("需要你处理  %d", attention))
			if d == "今天" {
				p.approvals(o.Approvals)
			}
			for _, r := range o.Runs {
				if r.Status != "failed" || personalDay(r.when(), now) != d {
					continue
				}
				var open func()
				if r.ProjectID != "" && r.SessionID != "" {
					open = func() { p.open(r.ProjectID, r.SessionID) }
				}
				personalResultRow("circle-alert", r.Title, personalClock(r.when()), "失败 "+r.Summary, open)
			}
		}
		group := func(label string, items []personalResult) {
			if len(items) == 0 {
				return
			}
			personalSection(label)
			for _, r := range items {
				at := personalClock(r.CreatedAt)
				if d == "更早" {
					at = personalWhen(r.CreatedAt, now)
				}
				icon := map[string]string{"task": "layers", "message": "message", "heartbeat": "bell"}[r.Kind]
				personalResultRow(firstOf(icon, "calendar-clock"), r.Title, at, r.Content, p.chat)
			}
		}
		group("下午", afternoon)
		group("上午", morning)
		if len(skipped) > 0 {
			label := fmt.Sprintf("还有 %d 条没有新内容", len(skipped))
			ui.ButtonBase().Label(label).Expanded(quiet).OnClick(func() { quiet.Set(!quiet.Peek()) }).Style(personalClick, st.AlignSelf(st.Start), st.Direction(st.Horizontal), st.Align(st.Center), st.Padding(6, 10), st.Gap(6), personalMuted).Children(func() {
				kit.Chevron180(quiet.Get, 14)
				ui.Text(label)
			})
			kit.Reveal(quiet.Get, func() {
				for _, r := range skipped {
					personalResultRow("check", r.Title, personalClock(r.CreatedAt), "没有新内容", nil)
				}
			})
		} else if count+attention == 0 {
			if d == "今天" {
				personalEmpty("今天还没有后台结果。例行任务和派到后台的事做完会出现在这里。")
			} else {
				personalEmpty("这一天没有后台结果。")
			}
		}
	})
}
