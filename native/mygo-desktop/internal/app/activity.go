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

// Empty selection follows the preference. A phase selection exposes that
// phase alone, while the timeline lists all phases in execution order.
type activitySelection struct {
	mode, phase string
}

func activityChevron(open func() bool) {
	kit.Chevron180(open, 14).Style(st.TextColor(kit.Tertiary))
}

func onlyThinking(phases []ActivityPhase) bool {
	for _, phase := range phases {
		if phase.Kind != "thinking" {
			return false
		}
	}
	return len(phases) > 0
}

func phaseIcon(kind string) string {
	return firstOf(map[string]string{
		"thinking":  "brain",
		"making":    "edit",
		"exploring": "search",
		"running":   "terminal",
	}[kind], "wrench")
}

func (v *timelineView) activity(row *Row) {
	s := v.s
	if row.selection == nil {
		row.selection = ui.NewSignal(activitySelection{})
	}
	choose := func(next activitySelection) {
		if v.list != nil {
			v.list.HoldPlace()
		}
		row.selection.Set(next)
	}
	mode := ui.NewMemo(func() activitySelection {
		data := row.data.Get()
		if data.Live {
			return activitySelection{mode: "timeline"}
		}
		if choice := row.selection.Get(); choice.mode != "" {
			return choice
		}
		if !s.collapseThinking.Get() {
			if onlyThinking(data.Phases) {
				return activitySelection{mode: "timeline"}
			}
			for i := len(data.Phases) - 1; i >= 0; i-- {
				if p := data.Phases[i]; p.Kind == "thinking" {
					return activitySelection{"phase", p.ID}
				}
			}
		}
		return activitySelection{mode: "closed"}
	})
	collapsed := s.collapseThinking.Peek()
	ui.Watch(s.collapseThinking.Get, func(next, prev bool) {
		if next != collapsed {
			collapsed = next
			row.selection.Set(activitySelection{})
		}
	})
	ui.Watch(func() bool { return row.data.Get().Live }, func(live, was bool) {
		if !live && was {
			next := activitySelection{}
			for _, item := range row.data.Peek().Items {
				if item.Type != "reasoning" && s.expanded.PeekHas(v.itemKey(row, item.ID)) {
					next.mode = "timeline"
					break
				}
			}
			row.selection.Set(next)
		}
	})
	open := func() bool { return mode.Get().mode != "closed" }
	live := func() bool { return row.data.Get().Live }
	title := func() string {
		d := row.data.Get()
		if choice := mode.Get(); choice.mode == "phase" && !onlyThinking(d.Phases) {
			for _, p := range d.Phases {
				if p.ID == choice.phase {
					return strings.TrimSpace(p.Verb + " " + p.Rest)
				}
			}
		}
		return d.Title
	}
	duration := func() string {
		if rest, ok := strings.CutPrefix(title(), "已思考 "); ok {
			return " " + rest
		}
		return ""
	}
	toggle := func() {
		if row.data.Peek().Live {
			return
		}
		if mode.Peek().mode == "closed" {
			choose(activitySelection{mode: "timeline"})
		} else {
			choose(activitySelection{mode: "closed"})
		}
	}
	frame := st.Of(st.Width(st.Fill), st.AlignSelf(st.Start), st.Margin(3, 0))
	if v.scope.task == "" {
		frame = st.Of(frame, st.MaxWidth(activityMaxWidth))
	}
	ui.Column().Role(ui.RoleGroup).Label("思考与工具调用").Style(frame, st.Gap(6)).Children(func() {
		// 统一原生卡片外壳：收起时为轻盈胶囊条，展开或运行中升级为清晰的层级卡片。
		ui.Column().Style(
			st.Width(st.Fill), st.MinWidth(0), st.Radius(12), st.Overflow(st.Clip),
			st.BorderWidth(1), st.BorderColor(kit.Fade(kit.BorderSubtle, 0.9)),
			st.Background(kit.Fade(kit.Raised, 0.72)),
			st.When(open, st.Background(kit.Raised), st.BorderColor(kit.Border), st.Shadow(st.BoxShadow{Y: 2, Blur: 10, Color: kit.ShadowSoft})),
			st.When(live, st.Background(kit.Raised), st.BorderColor(kit.Fade(kit.Accent, 0.45))),
			kit.Interactive(kit.Base),
		).Children(func() {
			// 顶部阶段摘要条
			ui.Row().Style(
				st.Width(st.Fill), st.Align(st.Center), st.MinHeight(38), st.Padding(5, 10), st.Gap(10),
				st.When(func() bool { return !live() }, st.Hover(st.Background(kit.Fade(kit.Soft, 0.65)))),
				kit.Colors(kit.Quick),
			).Children(func() {
				// 阶段胶囊群
				ui.Row().Style(st.Align(st.Center), st.NoShrink(true)).Children(func() {
					ui.Dynamic(func() {
						d := row.data.Get()
						if len(d.Phases) == 0 {
							ui.Box().Style(st.Size(22), st.Radius(11), st.Align(st.Center), st.Justify(st.Center), st.Background(kit.Soft), st.TextColor(kit.Secondary)).Children(func() {
								kit.Icon(activityIcon(d.Items), 12)
							})
							return
						}
						hidden := max(0, len(d.Phases)-8)
						if hidden > 0 {
							ui.ButtonBase().Label(fmt.Sprintf("%d 个更早阶段", hidden)).Tooltip(fmt.Sprintf("%d 个更早阶段（含思考与工具），点击查看时间线", hidden)).
								Disabled(d.Live).FocusRing(false).OnClick(func() { choose(activitySelection{mode: "timeline"}) }).Style(
								st.Height(22), st.Padding(0, 7), st.MarginRight(5), st.Radius(11), st.NoShrink(true),
								st.Align(st.Center), st.Justify(st.Center),
								st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Soft),
								st.TextColor(kit.Secondary), kit.Font(10.5), st.FontWeight(st.Semibold), kit.Tabular, st.LineHeight(1),
								st.Hover(st.BorderColor(kit.BorderStrong), st.Background(kit.Hover), st.TextColor(kit.Text)),
								st.Pressed(st.Scale(0.95)), kit.FocusRing, kit.Interactive(kit.Quick),
							).Children(func() {
								ui.Text(fmt.Sprintf("+%d", hidden)).Style(st.NoWrap(true))
							})
						}
						for i, p := range d.Phases[hidden:] {
							p := p
							icon := phaseIcon(p.Kind)
							selected := func() bool { return mode.Get().phase == p.ID && mode.Get().mode == "phase" }
							isLive := p.Live && d.Live
							ui.ButtonBase().Label(p.Verb).Tooltip(strings.TrimSpace(p.Verb+" "+p.Rest)).Disabled(d.Live).Expanded(selected).FocusRing(false).Style(
								st.Size(22), st.Radius(11), st.NoShrink(true), st.MarginLeft(-6*float32(min(i, 1))),
								st.Align(st.Center), st.Justify(st.Center),
								st.BorderWidth(1), st.BorderColor(kit.Border),
								st.TextColor(kit.Secondary), st.Background(kit.Surface),
								st.Shadow(st.BoxShadow{Spread: 1.5, Color: kit.Raised}),
								st.When(isLive, st.BorderColor(kit.Accent), st.Background(kit.AccentSoft), st.TextColor(kit.Accent)),
								st.When(selected, st.BorderColor(kit.Accent), st.Background(kit.AccentSoft), st.TextColor(kit.Accent)),
								st.Hover(st.BorderColor(kit.BorderStrong), st.Background(kit.Hover), st.TextColor(kit.Text)),
								st.Pressed(st.Scale(0.92)), kit.FocusRing, kit.Interactive(kit.Quick),
							).OnClick(func() {
								if mode.Peek().mode == "phase" && mode.Peek().phase == p.ID {
									choose(activitySelection{mode: "closed"})
								} else {
									choose(activitySelection{"phase", p.ID})
								}
							}).Children(func() {
								if isLive {
									kit.Ring(12, 1.5, kit.Accent, kit.Fade(kit.Accent, 0.25), 750*time.Millisecond)
								} else {
									kit.Icon(icon, 11)
								}
							})
						}
					})
				})
				// 标题与状态文字
				ui.ButtonBase().Label(title).Expanded(open).Disabled(live).FocusRing(false).Style(
					st.Grow(1), st.Basis(0), st.MinWidth(0), st.MinHeight(28), st.Justify(st.Start), st.Align(st.Center), st.Radius(6), kit.FocusRing,
				).OnClick(toggle).Children(func() {
					ui.Show(live, func() {
						kit.Shimmer(title, kit.Font(13), st.FontWeight(st.Medium), st.SingleLine(true), st.MinWidth(0))
					}, func() {
						ui.RichText(func() {
							ui.Text(func() string { return strings.TrimSuffix(title(), duration()) }).Style(kit.Font(13), st.FontWeight(st.Medium), st.TextColor(kit.Text))
							ui.Text(duration).Style(kit.Font(12), kit.Tabular, st.TextColor(kit.Tertiary))
						}).Style(st.SingleLine(true), st.MinWidth(0))
					})
				})
				// 右侧视图切换与平滑旋转箭头
				ui.Show(func() bool { return !live() }, func() {
					ui.Row().Style(st.Align(st.Center), st.Gap(2), st.NoShrink(true)).Children(func() {
						ui.Show(func() bool { phases := row.data.Get().Phases; return len(phases) > 1 && !onlyThinking(phases) }, func() {
							timelineActive := func() bool { return mode.Get().mode == "timeline" }
							kit.FilledIconButton("list-tree", 26, 14, "时间线视图", func() {
								phases := row.data.Peek().Phases
								if mode.Peek().mode == "timeline" && len(phases) > 0 {
									choose(activitySelection{"phase", phases[len(phases)-1].ID})
								} else {
									choose(activitySelection{mode: "timeline"})
								}
							}).Expanded(timelineActive).Style(
								st.Radius(7), st.TextColor(kit.Tertiary),
								st.When(timelineActive, st.Background(kit.AccentSoft), st.TextColor(kit.Accent)),
							)
						})
						ui.ButtonBase().Label(func() string {
							if open() {
								return "收起活动"
							}
							return "展开活动"
						}).Expanded(open).FocusRing(false).Style(
							st.Size(26), st.Radius(7), st.Align(st.Center), st.Justify(st.Center),
							st.Hover(st.Background(kit.Hover)), st.Pressed(st.Scale(0.92)), kit.FocusRing, kit.Interactive(kit.Quick),
						).OnClick(toggle).Children(func() { activityChevron(open) })
					})
				})
			})
			// 展开的执行时间线 / 单阶段详情（按需挂载 + 平滑过渡）
			kit.Reveal(open, func() {
				ids := func() []string {
					var list []string
					selection := mode.Get()
					for _, item := range row.data.Get().Items {
						if selection.mode == "timeline" || item.PhaseID == selection.phase {
							list = append(list, item.ID)
						}
					}
					return list
				}
				renderItems := func() {
					ui.For(ids, func(id string) string { return id }, func(id string) {
						ui.Show(func() bool {
							return mode.Get().mode == "phase" && mode.Get().phase == id && activityByID(row, id).Type == "reasoning"
						}, func() {
							v.itemDetail(ui.NewMemo(func() ActivityItem { return activityByID(row, id) }))
						}, func() { v.activityItem(row, id) })
					})
				}
				// 长列表（如 +35 / +182 工具调用）提供独立限高滚动视口，避免一次展开占满多屏。
				many := func() bool { return !live() && len(ids()) > 12 }
				ui.Show(many, func() {
					ui.ScrollView().Role(ui.RoleGroup).Label("执行时间线").Style(
						st.Width(st.Fill), st.MaxHeight(460), st.Padding(8, 10, 10, 10), st.Gap(4),
						st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle), st.MinWidth(0),
					).Children(renderItems)
				}, func() {
					ui.Column().Role(ui.RoleGroup).Label("执行时间线").Style(
						st.Width(st.Fill), st.Padding(8, 10, 10, 10), st.Gap(4),
						st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle), st.MinWidth(0),
					).Children(renderItems)
				})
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
				v.s.chatImage(parser.Inline{Text: label, Dest: src}, "")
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
