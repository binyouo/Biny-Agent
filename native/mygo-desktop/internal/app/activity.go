package app

import (
	"fmt"
	"strings"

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
	kit.Icon("chevron", 14).Style(st.TextColor(kit.Tertiary), st.When(open, st.Rotate(180)))
}

func onlyThinking(phases []ActivityPhase) bool {
	for _, phase := range phases {
		if phase.Kind != "thinking" {
			return false
		}
	}
	return len(phases) > 0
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
	frame := st.Of(st.Width(st.Fill), st.AlignSelf(st.Start))
	if v.scope.task == "" {
		frame = st.Of(frame, st.MaxWidth(activityMaxWidth))
	} else {
		frame = st.Of(frame, st.Margin(2, 0))
	}
	ui.Column().Role(ui.RoleGroup).Label("思考与工具调用").Style(frame).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.MinHeight(32), st.Gap(10), st.Radius(8),
			st.When(func() bool { return !row.data.Get().Live }, st.Margin(0, -8), st.Padding(0, 8), st.Hover(st.Background(kit.Soft)))).Children(func() {
			ui.Row().Style(st.Align(st.Center), st.NoShrink(true)).Children(func() {
				ui.Dynamic(func() {
					d := row.data.Get()
					if len(d.Phases) == 0 {
						kit.Icon(activityIcon(d.Items), 16)
						return
					}
					// Leave room for the title and controls at narrow widths.
					hidden := max(0, len(d.Phases)-8)
					if hidden > 0 {
						kit.Button(fmt.Sprintf("+%d", hidden), func() { choose(activitySelection{mode: "timeline"}) }).Label(fmt.Sprintf("%d 个更早阶段", hidden)).Disabled(d.Live)
					}
					for i, p := range d.Phases[hidden:] {
						icon := map[string]string{"thinking": "brain", "making": "edit", "exploring": "search", "running": "terminal"}[p.Kind]
						selected := func() bool { return mode.Get().phase == p.ID && mode.Get().mode == "phase" }
						ui.ButtonBase().Label(p.Verb).Disabled(d.Live).Expanded(selected).Style(st.Size(24), st.Radius(12), st.MarginLeft(-7*float32(min(i, 1))), st.Align(st.Center), st.Justify(st.Center), st.BorderWidth(1), st.BorderColor(kit.Border), st.TextColor(kit.Secondary), st.Background(kit.Surface), st.When(selected, st.BorderColor(kit.Accent)), st.Hover(st.Background(kit.Hover))).OnClick(func() {
							if mode.Peek().mode == "phase" && mode.Peek().phase == p.ID {
								choose(activitySelection{mode: "closed"})
							} else {
								choose(activitySelection{"phase", p.ID})
							}
						}).Children(func() {
							if p.Live {
								ui.Spinner().Style(st.Size(12))
							} else {
								kit.Icon(firstOf(icon, "wrench"), 12)
							}
						})
					}
				})
			})
			ui.ButtonBase().Label(title).Expanded(open).Disabled(func() bool { return row.data.Get().Live }).Style(st.Grow(1), st.MinWidth(0), st.MinHeight(32), st.Justify(st.Start), st.Align(st.Center)).OnClick(toggle).Children(func() {
				ui.RichText(func() {
					ui.Text(func() string { return strings.TrimSuffix(title(), duration()) }).Style(st.FontWeight(st.Medium))
					ui.Text(duration).Style(st.TextColor(kit.Tertiary))
				}).Style(st.SingleLine(true), st.MinWidth(0))
			})
			ui.Show(func() bool { return !row.data.Get().Live }, func() {
				ui.Show(func() bool { phases := row.data.Get().Phases; return len(phases) > 1 && !onlyThinking(phases) }, func() {
					kit.FilledIconButton("list-tree", 24, 14, "时间线视图", func() {
						phases := row.data.Peek().Phases
						if mode.Peek().mode == "timeline" && len(phases) > 0 {
							choose(activitySelection{"phase", phases[len(phases)-1].ID})
						} else {
							choose(activitySelection{mode: "timeline"})
						}
					}).Expanded(func() bool { return mode.Get().mode == "timeline" }).Style(st.When(func() bool { return mode.Get().mode == "timeline" }, st.Background(kit.Hover)))
				})
				ui.ButtonBase().Label(func() string {
					if open() {
						return "收起活动"
					}
					return "展开活动"
				}).Expanded(open).Style(st.Size(24), st.Align(st.Center), st.Justify(st.Center)).OnClick(toggle).Children(func() { activityChevron(open) })
			})
		})
		ui.Show(open, func() {
			ui.Column().Role(ui.RoleGroup).Label("执行时间线").Style(st.MarginLeft(12), st.Padding(6, 0, 4, 16), st.Gap(6), st.BorderWidth(0, 0, 0, 1), st.BorderColor(kit.Border), st.MinWidth(0)).Children(func() {
				ui.For(func() []string {
					var ids []string
					selection := mode.Get()
					for _, item := range row.data.Get().Items {
						if selection.mode == "timeline" || item.PhaseID == selection.phase {
							ids = append(ids, item.ID)
						}
					}
					return ids
				}, func(id string) string { return id }, func(id string) {
					ui.Show(func() bool {
						return mode.Get().mode == "phase" && mode.Get().phase == id && activityByID(row, id).Type == "reasoning"
					}, func() {
						v.itemDetail(ui.NewMemo(func() ActivityItem { return activityByID(row, id) }))
					}, func() { v.activityItem(row, id) })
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
			ui.Text("正在读取图片…")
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
