package app

import (
	"fmt"
	"math"
	"slices"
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

// 时间线的圆点和竖线画在左侧留白里，竖线与标题图标的中心对齐，正文起点始终不变。
const (
	railX     float32 = 7
	railInset float32 = 23.5
	stepSize  float32 = 28
	// recentSteps 是执行中始终显示的最近几步，更早的收成一行。
	recentSteps = 4
)

// phaseIcon 是标题图标：执行中取当前这一步的图标。
func phaseIcon(d RowData) string {
	if d.Header.Waiting {
		return "shield"
	}
	if at := activeStep(d); at >= 0 && d.Header.Live {
		if d.Items[at].Type == "reasoning" {
			return "brain"
		}
		return firstOf(d.Items[at].Icon, "wrench")
	}
	if isThinkingOnly(d) {
		return "brain"
	}
	return "wrench"
}

// activeStep 是最后一个正在进行的步骤，没有时为 -1。
func activeStep(d RowData) int {
	for i := len(d.Items) - 1; i >= 0; i-- {
		if d.Items[i].Running {
			return i
		}
	}
	return -1
}

func awaitsApproval(d RowData, id string) bool {
	return slices.ContainsFunc(d.Approvals, func(p Permission) bool { return !p.Resolved && (id == "" || p.Item == id) })
}

// unresolvedFailure 表示这一步没有成功，之后也还没有同类步骤成功过。
func unresolvedFailure(d RowData, at int) bool {
	item := d.Items[at]
	return item.Status == "failed" && !slices.ContainsFunc(d.Items[at+1:], func(later ActivityItem) bool {
		return later.Type == item.Type && later.Status == "success"
	})
}

// earlierSteps 是执行中收起的较早步骤数。仍在进行、等待同意和没有解决的失败不收起。
func earlierSteps(d RowData) int {
	if !d.Live || len(d.Items) <= recentSteps+1 {
		return 0
	}
	for i := range len(d.Items) - recentSteps {
		if d.Items[i].Running || awaitsApproval(d, d.Items[i].ID) || unresolvedFailure(d, i) {
			return i
		}
	}
	return len(d.Items) - recentSteps
}

// liveClock 是本组已经用掉的时间。
func liveClock(startedAt, now int64) string {
	seconds := max(0, now-startedAt) / 1000
	if seconds < 60 {
		return fmt.Sprintf("%ds", seconds)
	}
	return fmt.Sprintf("%dm %02ds", seconds/60, seconds%60)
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
		if d.Header.Waiting || awaitsApproval(d, "") {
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
		v.holdPlace(!open())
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
			st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Width(st.Fill), st.MinWidth(0), st.MinHeight(28), st.MarginLeft(-8), st.Padding(3, 8), st.Gap(7), st.Radius(7),
			st.Hover(st.Background(kit.Fade(kit.Soft, 0.6))), st.FocusVisible(st.Background(kit.Fade(kit.Soft, 0.6))), kit.FocusRing, kit.Colors(120*time.Millisecond),
		).Children(func() {
			kit.MorphIcon(func() string { return phaseIcon(row.data.Get()) }, 14).Style(
				st.TextColor(kit.Tertiary), st.When(func() bool { return row.data.Get().Header.Waiting }, st.TextColor(kit.Amber)), kit.Colors(120*time.Millisecond),
			)
			type heading struct {
				text string
				live bool
			}
			ui.ZStack().Style(st.MinWidth(0), st.Align(st.Start)).Children(func() {
				ui.DynamicOn(func() heading {
					d := row.data.Get()
					return heading{firstOf(row.activityTitle.Get(), d.Title), d.Header.Live && !d.Header.Waiting}
				}, func(h heading) {
					look := st.Of(kit.Font(13), st.FontWeight(st.Medium), st.MinWidth(0), st.SingleLine(true), kit.Rolling)
					if h.live {
						kit.Shimmer(text(h.text), look)
						return
					}
					ui.Column().Style(st.MinWidth(0), kit.Rolling).Children(func() {
						ui.Text(h.text).Style(
							kit.Font(13), st.FontWeight(st.Medium), st.MinWidth(0), st.SingleLine(true),
							st.TextColor(kit.Tertiary), st.When(titleActive, st.TextColor(kit.Text)), kit.Colors(120*time.Millisecond),
						)
					})
				})
			})
			ui.Show(showDetail, func() {
				kit.Roll(func() string { return row.data.Get().Header.Detail }, kit.Font(13), kit.Tabular, st.TextColor(kit.Tertiary)).Style(st.MarginLeft(-3))
			})
			ui.Show(func() bool { return row.data.Get().Header.StartedAt > 0 }, func() {
				c, now := ui.Current(), ui.NewSignal(int64(0))
				var tick func()
				var cancel func()
				tick = func() {
					at := time.Now().UnixMilli()
					now.Set(at)
					// 对齐到下一个整秒，每秒只更新一次。
					cancel = c.After(time.Duration(1000-max(0, at-row.data.Peek().Header.StartedAt)%1000)*time.Millisecond, tick)
				}
				tick()
				ui.OnCleanup(func() { cancel() })
				kit.RollDigits(func() string { return liveClock(row.data.Get().Header.StartedAt, now.Get()) }, kit.Font(12), st.TextColor(kit.Tertiary))
			})
			// 与详情同步挂载/卸载，避免移出悬停时详情立刻消失而箭头跳回标题旁并滞留淡出。
			ui.Show(showChevron, func() {
				kit.Chevron180(open, 12).Style(st.TextColor(kit.Tertiary))
			})
		})
		kit.Reveal(open, func() {
			earlierKey := v.scope.key(row.Key + "#earlier")
			hidden := func() int {
				if bulk := row.bulkOpen.Get(); bulk != nil && *bulk || v.s.expanded.Has(earlierKey) {
					return 0
				}
				return earlierSteps(row.data.Get())
			}
			steps := map[string]ui.Element{}
			rail := ui.Column().Role(ui.RoleGroup).Label("执行时间线")
			rail.Draw(func(p *ui.Painter, r ui.Rect) {
				p.Fill(ui.Rect{X: r.X + railX - 0.5, Y: r.Y, W: 1, H: r.H}, kit.Border, 0)
			}).Style(st.Width(st.Fill), st.MinWidth(0), st.Margin(2, 0, 4, 0)).Children(func() {
				ui.Show(func() bool { return hidden() > 0 }, func() {
					label := func() string { return fmt.Sprintf("前面还有 %d 步", hidden()) }
					ui.ButtonBase().Label(label).FocusRing(false).OnClick(func() {
						v.holdPlace(true)
						v.s.expanded.Add(earlierKey)
					}).Style(
						st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(5), st.Width(st.Fill), st.MinHeight(stepSize), st.PaddingLeft(railInset),
						st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text)), kit.FocusRing, kit.Colors(120*time.Millisecond), kit.Unfold,
					).Children(func() {
						kit.Roll(label, kit.Font(12.5), kit.Tabular)
						kit.Icon("chevrons-up-down", 12)
					})
				})
				ids := func() []string {
					items := row.data.Get().Items[hidden():]
					ids := make([]string, len(items))
					for i, item := range items {
						ids[i] = item.ID
					}
					return ids
				}
				ui.Show(func() bool { return len(ids()) > 30 }, func() {
					ui.List(ids, func(id string) string { return id }, func(id string, _ ui.ListRow) { v.step(row, id, steps, false) }).
						EstimatedRowHeight(34).RowStyle(st.Of(st.Padding(0), st.Width(st.Fill), st.Align(st.Stretch))).Style(st.Width(st.Fill), st.Height(440)).Label("工具与思考步骤")
					// 列表有自己的滚动区，等待同意的步骤可能在画面外，所以授权卡片固定放在列表下面。
					ui.Column().Style(st.Width(st.Fill), st.MinWidth(0), st.PaddingLeft(railInset)).Children(func() {
						ui.For(func() []Permission {
							return slices.DeleteFunc(slices.Clone(row.data.Get().Approvals), func(p Permission) bool { return p.Resolved })
						}, func(p Permission) Permission { return p }, v.s.pendingPermission)
					})
				}, func() {
					ui.For(ids, func(id string) string { return id }, func(id string) { v.step(row, id, steps, true) })
				})
				railDot(row, rail, steps)
			})
		})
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
				kit.Ring(12, 1.5, kit.Tertiary, kit.Border, 800*time.Millisecond)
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

// step 是时间线上的一步：左侧留白里的标记、这一步的内容，以及它请求的授权。
// showPending 为假时等待同意的卡片由外层显示，这里只留处理后的回执。
func (v *timelineView) step(row *Row, id string, steps map[string]ui.Element, showPending bool) {
	box := ui.Column()
	steps[id] = box
	ui.OnCleanup(func() {
		if steps[id] == box {
			delete(steps, id)
		}
	})
	box.Style(st.Width(st.Fill), st.MinWidth(0), st.PaddingLeft(railInset), st.Position(st.Relative), kit.Unfold).Children(func() {
		v.railMark(row, id)
		v.activityItem(row, id)
		ui.For(func() []Permission {
			return slices.DeleteFunc(slices.Clone(row.data.Get().Approvals), func(p Permission) bool { return p.Item != id || !p.Resolved && !showPending })
		}, func(p Permission) Permission { return p }, func(p Permission) {
			if p.Resolved {
				v.s.resolvedPermission(p)
			} else {
				v.s.pendingPermission(p)
			}
		})
	})
}

// railMark 是竖线上的状态：进行中的圆点、等待同意，以及没有成功的步骤。成功的步骤不标记。
func (v *timelineView) railMark(row *Row, id string) {
	const size = 14
	mark := func() string {
		d := row.data.Get()
		item := activityByID(row, id)
		switch {
		case item.Status == "waiting" && (d.Header.Waiting || awaitsApproval(d, id)):
			return "waiting"
		case item.Running:
			// 最后一个进行中的步骤由 railDot 标记。
			if at := activeStep(d); at >= 0 && d.Items[at].ID == id {
				return ""
			}
			return "running"
		case item.Status == "failed", item.Status == "denied", item.Status == "aborted", item.Status == "cancelled":
			return item.Status
		}
		return ""
	}
	ui.Box().AccessHidden(true).IgnoreInput(true).Style(
		st.Position(st.Absolute), st.Left(railX-size/2), st.Top((stepSize-size)/2), st.Size(size), st.Align(st.Center), st.Justify(st.Center),
	).Children(func() {
		ui.DynamicOn(mark, func(mark string) {
			pop := kit.PopIn(kit.Base)
			// 图标下垫一块页面底色，把竖线断开。
			icon := func(name string, color st.Color) {
				ui.Box().Style(st.Size(size), st.Radius(size/2), st.Align(st.Center), st.Justify(st.Center), st.Background(kit.Surface), st.TextColor(color), pop).Children(func() { kit.Icon(name, 12) })
			}
			switch mark {
			case "running":
				ui.Box().Style(st.Size(6), st.Radius(3), st.Background(kit.Running), pop)
			case "waiting":
				icon("circle-alert", kit.Amber)
			case "failed":
				icon("close", kit.Red)
			case "denied":
				icon("ban", kit.Red)
			case "aborted", "cancelled":
				icon("circle-slash", kit.Tertiary)
			}
		})
	})
}

// railDot 在竖线上画进行中的圆点。整条时间线只有一个，换到下一步时沿竖线滑过去，不随某一步撑开或收起而被裁掉。
// 滑动途中始终取前后两步此刻的位置之间，上方内容同时收起时圆点也不会离开竖线。
func railDot(row *Row, rail ui.Element, steps map[string]ui.Element) {
	const (
		omega = 17.0 // 临界阻尼弹簧，约 0.35 秒到位。
		fade  = 140 * time.Millisecond
	)
	var from, to string
	var y, carry, alpha float64
	var last, moved, origin time.Time
	place := func(id string) (float64, bool) {
		step, ok := steps[id]
		if !ok || !step.Valid() {
			return 0, false
		}
		return float64(step.LayoutBounds().Y - rail.LayoutBounds().Y + stepSize/2), true
	}
	rail.DrawOver(func(p *ui.Painter, r ui.Rect) {
		now, id := p.Now(), ""
		d := row.data.Peek()
		if i := activeStep(d); i >= 0 && !(d.Items[i].Status == "waiting" && awaitsApproval(d, d.Items[i].ID)) {
			id = d.Items[i].ID
		}
		target, on := place(id)
		if !on && alpha == 0 {
			from, to = "", ""
			return
		}
		if origin.IsZero() {
			origin = now
		}
		if on && id != to {
			from, to, moved, carry = to, id, now, 0
			if before, ok := place(from); ok {
				carry = y - before
			}
		}
		sliding := false
		if on {
			y = target
			if before, ok := place(from); ok && !p.ReduceMotion() {
				at := omega * now.Sub(moved).Seconds()
				left := (1 + at) * math.Exp(-at)
				if sliding = left > 0.002; sliding {
					y = target + (before+carry-target)*left
				}
			}
		}
		change := min(now.Sub(last), 33*time.Millisecond).Seconds() / fade.Seconds()
		last = now
		if on {
			alpha = min(1, alpha+change)
		} else {
			alpha = max(0, alpha-change)
		}
		pulse := 1.0
		if !p.ReduceMotion() {
			pulse = 0.725 + 0.275*math.Cos(now.Sub(origin).Seconds()*2*math.Pi/1.4)
		}
		x, cy := r.X+railX, r.Y+min(float32(y), r.H)
		disc := func(radius float32, color st.Color, opacity float64) {
			p.Fill(ui.Rect{X: x - radius, Y: cy - radius, W: radius * 2, H: radius * 2}, kit.Fade(color, float32(opacity)), radius)
		}
		disc(4.5, kit.Surface, alpha)
		disc(3, kit.Running, alpha*pulse)
		// 滑动和淡入淡出时逐帧重画，停稳后呼吸只需每秒 30 次。
		if sliding || alpha > 0 && alpha < 1 {
			p.AnimationFrame()
		} else if on && !p.ReduceMotion() {
			p.AnimationFrameRate(30)
		}
	})
	ui.Effect(func() {
		row.data.Get()
		rail.Repaint()
	})
}
