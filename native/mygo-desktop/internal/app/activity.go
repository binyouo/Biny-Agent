package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown/parser"
)

type activitySelection struct {
	open, chosen, running, collapseThinking bool
	bulk                                    *bool
}

func activityChevron(open func() bool) {
	kit.Chevron180(open, 14).Style(st.TextColor(kit.Tertiary))
}

func isThinkingOnly(d RowData) bool {
	if len(d.Items) == 0 {
		return d.Header.Thinking > 0
	}
	for _, item := range d.Items {
		if item.Type != "reasoning" {
			return false
		}
	}
	return true
}

func (v *timelineView) activity(row *Row) {
	if row.selection == nil {
		row.selection = ui.NewSignal(activitySelection{})
	}
	state := func() activitySelection {
		d := row.data.Get()
		return activitySelection{running: d.Live, bulk: row.bulkOpen.Get(), collapseThinking: v.s.collapseThinking.Get()}
	}
	open := func() bool {
		d := row.data.Get()
		if d.Header.Waiting {
			return true
		}
		choice, current := row.selection.Get(), state()
		if choice.chosen && choice.running == current.running && choice.bulk == current.bulk && choice.collapseThinking == current.collapseThinking {
			return choice.open
		}
		if current.bulk != nil {
			return *current.bulk
		}
		return d.Live || (!current.collapseThinking && d.Header.Thinking > 0)
	}
	toggle := func() {
		if v.list != nil {
			v.list.HoldPlace()
		}
		choice := state()
		choice.open, choice.chosen = !open(), true
		row.selection.Set(choice)
	}
	hovered := ui.NewSignal(false)
	project, session := v.s.project.Peek(), v.s.session.Peek()
	ui.Effect(func() {
		d := row.data.Get()
		anchor := d.Header.SummaryAnchor
		if !d.Header.SummaryReady || d.Live || anchor == "" || row.summaryRequest != nil || v.scope.task != "" || session == "" {
			return
		}
		// 同一行可被复用。用本次请求的身份校验返回值，避免 A → B → A 时接受第一次的结果。
		row.summaryRequest = &anchor
		var titles map[string]string
		v.s.call("activity.summary", params{"projectId": project, "sessionId": session, "anchor": anchor}, &titles, func(err error) {
			if row.summaryRequest != &anchor {
				return
			}
			if err != nil {
				row.summaryRequest = nil
				return
			}
			row.activityTitle.Set(titles[anchor])
		})
	})
	live := func() bool { return row.data.Get().Header.Live }
	ui.Column().Role(ui.RoleGroup).Label("思考与工具调用").Style(st.Width(st.Fill), st.MinWidth(0), st.Margin(2, 0)).Children(func() {
		// 先赋值再挂 Children，确保子闭包读取 FocusVisible 时已指向按钮本身，
		// 避免使用 GroupFocusWithin 导致鼠标点击收起后箭头和标题一直停留在高亮态。
		headerBtn := ui.ButtonBase()
		focusVisible := func() bool { return headerBtn.FocusVisible() }
		titleActive := func() bool { return open() || hovered.Get() || focusVisible() }
		showDetail := func() bool {
			d := row.data.Get()
			if d.Header.Detail == "" || row.activityTitle.Get() != "" {
				return false
			}
			return d.Header.Live || d.Header.Waiting || isThinkingOnly(d) || hovered.Get() || focusVisible()
		}
		showChevron := func() bool {
			return !row.data.Get().Header.Waiting && (open() || hovered.Get() || focusVisible())
		}
		headerBtn.Group().Label(func() string {
			if open() {
				return "收起活动"
			}
			return "展开活动"
		}).Expanded(open).Disabled(func() bool { return row.data.Get().Header.Waiting }).FocusRing(false).OnHover(hovered.Set).OnClick(toggle).Style(
			st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Width(st.Fill), st.MinWidth(0), st.MinHeight(30), st.MarginLeft(-8), st.Padding(4, 8), st.Gap(7), st.Radius(7),
			st.Hover(st.Background(kit.Fade(kit.Soft, 0.5))), st.FocusVisible(st.Background(kit.Fade(kit.Soft, 0.5))), kit.FocusRing, kit.Colors(kit.Quick),
		).Children(func() {
			ui.Show(live, func() { kit.Ring(14, 1.5, kit.Accent, kit.Fade(kit.Accent, 0.15), 800*time.Millisecond) }, func() {
				kit.IconOf(func() string {
					if isThinkingOnly(row.data.Get()) {
						return "brain"
					}
					return "wrench"
				}, 14).Style(st.TextColor(kit.Tertiary), st.NoShrink(true))
			})
			ui.Text(func() string { return firstOf(row.activityTitle.Get(), row.data.Get().Title) }).Style(
				kit.Font(13), st.FontWeight(st.Semibold), st.MinWidth(0), st.SingleLine(true),
				st.TextColor(kit.Tertiary), st.When(titleActive, st.TextColor(kit.Text)), kit.Colors(kit.Quick),
			)
			now := ui.NewSignal(int64(0))
			ui.Show(func() bool { return row.data.Get().Header.StartedAt > 0 }, func() {
				c := ui.Current()
				var tick func()
				var cancel func()
				tick = func() { now.Set(time.Now().UnixMilli()); cancel = c.After(500*time.Millisecond, tick) }
				tick()
				ui.OnCleanup(func() { cancel() })
			})
			ui.Show(showDetail, func() {
				ui.Text(func() string {
					header := row.data.Get().Header
					if header.StartedAt > 0 {
						seconds := float64(max(0, now.Get()-header.StartedAt)) / 1000
						return header.Detail + " · " + strings.TrimSuffix(fmt.Sprintf("%.1f", seconds), ".0") + " 秒"
					}
					return header.Detail
				}).Style(kit.Font(13), kit.Tabular, st.TextColor(kit.Tertiary), st.MinWidth(0), st.MarginLeft(-3), st.SingleLine(true))
			})
			// 与详情同步挂载/卸载，避免移出悬停时详情立刻消失而箭头跳回标题旁并滞留淡出。
			ui.Show(showChevron, func() {
				kit.Chevron180(open, 12).Style(st.TextColor(kit.Tertiary))
			})
		})
		kit.Reveal(open, func() {
			ui.Column().Role(ui.RoleGroup).Label("执行时间线").Style(
				st.Width(st.Fill), st.MinWidth(0), st.PaddingLeft(15), st.Gap(6),
				st.BorderWidth(0, 0, 0, 1), st.BorderColor(kit.Border), st.When(live, st.BorderColor(kit.Fade(kit.Accent, 0.42))),
			).Children(func() {
				idsForView := func() []string {
					items := row.data.Get().Items
					ids := make([]string, len(items))
					for i, item := range items {
						ids[i] = item.ID
					}
					return ids
				}
				ui.Show(func() bool { return len(idsForView()) > 30 }, func() {
					ui.List(idsForView, func(id string) string { return id }, func(id string, _ ui.ListRow) { v.activityItem(row, id) }).
						EstimatedRowHeight(38).Style(st.Width(st.Fill), st.Height(440)).Label("工具与思考步骤")
				}, func() {
					ui.For(idsForView, func(id string) string { return id }, func(id string) { v.activityItem(row, id) })
				})
			})
		}).Style(st.When(open, st.Padding(4, 0, 2, 11)))
		ui.For(func() []string { return row.data.Get().Widgets }, func(id string) string { return id }, func(id string) { v.activityWidget(row, id) })
		ui.For(func() []ActivityImages { return row.data.Get().Images }, func(group ActivityImages) ActivityImages { return group }, v.activityImages)
	})
}

func (v *timelineView) activityImages(group ActivityImages) {
	var response struct{ Images []string }
	ready := ui.NewSignal(false)
	failure := ui.NewSignal("")
	v.s.call("item.images", v.scope.request(v.s, group.ID), &response, func(err error) {
		if err != nil {
			failure.Set(err.Error())
			return
		}
		ready.Set(true)
	})
	ui.Dynamic(func() {
		if err := failure.Get(); err != "" {
			ui.Text(err).Style(st.TextColor(kit.Red))
			return
		}
		if !ready.Get() {
			ui.Row().Style(st.Align(st.Center), st.Gap(6), st.TextColor(kit.Tertiary)).Children(func() {
				kit.Ring(12, 1.5, kit.Accent, kit.Border, 800*time.Millisecond)
				ui.Text("正在读取图片…").Style(kit.Font(12))
			})
			return
		}
		for i, src := range response.Images {
			label := fmt.Sprintf("工具结果 %d", i+1)
			if browserLink(src) {
				kit.Button("打开外部图片", func() { v.s.openLink(src) })
				continue
			}
			if strings.HasPrefix(src, "data:image/") {
				v.s.chatImage(parser.Inline{Text: label, Dest: src}, mediaRoot{})
			}
		}
		if group.Caption != "" {
			ui.Text(group.Caption).Selectable().Style(kit.Font(12), st.TextColor(kit.Secondary))
		}
	})
}

func activityByID(row *Row, id string) ActivityItem {
	for _, item := range row.data.Get().Items {
		if item.ID == id {
			return item
		}
	}
	return ActivityItem{ID: id}
}

func (v *timelineView) itemKey(row *Row, id string) string { return v.scope.key(row.Key + "#" + id) }
