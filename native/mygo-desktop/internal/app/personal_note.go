package app

import (
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// personalNotes 记住每条主动说的话展开没有、回应过没有，以及点过「少说这类」的结果，都以行的 Key 为准。
type personalNotes struct {
	open, answered *ui.Set[string]
	// less 是记下的偏好编号，空字符串表示正在记。
	less *ui.Signal[map[string]string]
}

func newPersonalNotes() *personalNotes {
	return &personalNotes{open: ui.NewSet[string](), answered: ui.NewSet[string](), less: ui.NewSignalFunc(map[string]string{}, func(_, _ map[string]string) bool { return false })}
}

func (n *personalNotes) setLess(key, id string, on bool) {
	next := map[string]string{}
	for k, v := range n.less.Peek() {
		next[k] = v
	}
	delete(next, key)
	if on {
		next[key] = id
	}
	n.less.Set(next)
}

type personalPreference struct{ ID, Text string }

// lessOf 把「少说这类」记成一条偏好，主动问候和例行任务每次都会带上它。
func (p *personalUI) lessOf(key, topic string) {
	text := "少说「" + topic + "」这类，除非很要紧。"
	p.notes.setLess(key, "", true)
	p.s.client.Invoke(func(items []personalPreference, err error) {
		if err != nil {
			p.notes.setLess(key, "", false)
			p.s.warn("没有记下：" + err.Error())
			return
		}
		for _, item := range items {
			if item.Text == text {
				p.notes.setLess(key, item.ID, true)
			}
		}
	}, "personalAddPreference", text)
}

func (p *personalUI) undoLess(key string) {
	id := p.notes.less.Peek()[key]
	if id == "" {
		return
	}
	p.notes.setLess(key, "", false)
	p.s.client.Invoke(func(_ any, err error) {
		if err != nil {
			p.notes.setLess(key, id, true)
			p.s.warn("没有撤销：" + err.Error())
		}
	}, "personalRemovePreference", id)
}

// note 是主动说的话下面的一行：可以直接点的回应，和「为什么现在说这个」。
func (v *timelineView) note(row *Row) {
	ui.DynamicOn(v.s.personal.Get, func(p *personalUI) {
		if p == nil {
			return
		}
		key, notes := row.Key, p.notes
		note := func() PersonalNote {
			if note := row.data.Get().Note; note != nil {
				return *note
			}
			return PersonalNote{}
		}
		ui.Column().Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(8)).Children(func() {
			ui.Show(func() bool { return len(note().Replies) > 0 && !notes.answered.Has(key) }, func() {
				ui.Row().Role(ui.RoleGroup).Label("快捷回应").Style(st.Width(st.Fill), st.Wrap(true), st.Gap(8)).Children(func() {
					ui.For(func() []string { return note().Replies }, func(reply string) string { return reply }, func(reply string) {
						ui.ButtonBase().Label(reply).FocusRing(false).OnClick(func() { notes.answered.Add(key); v.s.sendText(reply) }).Style(
							st.MinHeight(30), st.MaxWidth(st.Percent(100)), st.Padding(5, 13), st.Radius(15), st.Align(st.Center), st.Justify(st.Center), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), kit.Font(13), st.TextColor(kit.Text),
							st.Hover(st.Background(kit.Hover), st.BorderColor(kit.BorderStrong)), st.Pressed(st.Scale(0.97)), kit.FocusRing, kit.Interactive(kit.Quick),
						).Children(func() { ui.Text(reply) })
					})
				})
			})
			ui.Show(func() bool { return note().Why != "" }, func() {
				open := func() bool { return notes.open.Has(key) }
				ui.ButtonBase().Label("为什么现在说这个").Expanded(open).FocusRing(false).OnClick(func() {
					v.holdPlace(!notes.open.PeekHas(key))
					if notes.open.PeekHas(key) {
						notes.open.Delete(key)
					} else {
						notes.open.Add(key)
					}
				}).Style(
					st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(4), st.Padding(2, 6), st.Margin(0, -6), st.Radius(6), kit.Font(12), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text)), kit.FocusRing, hoverFade,
				).Children(func() {
					ui.Text("为什么现在说这个")
					kit.Chevron90(open, 11)
				})
				kit.Reveal(open, func() { v.reason(p, key, note) }).Style(st.Width(st.Fill))
			})
		})
	})
}

func (v *timelineView) reason(p *personalUI, key string, note func() PersonalNote) {
	ui.Column().Style(st.Width(st.Fill), st.MaxWidth(520), st.Gap(9), st.Padding(11, 14), st.Radius(12), st.Background(kit.Soft)).Children(func() {
		ui.Text(func() string { return note().Why }).Selectable().Style(st.Width(st.Fill), kit.Font(13), st.LineHeight(1.6), st.TextColor(kit.Secondary))
		ui.DynamicOn(func() string {
			id, done := p.notes.less.Get()[key]
			switch {
			case !done:
				return "ask"
			case id == "":
				return "saving"
			}
			return "saved"
		}, func(state string) {
			switch state {
			case "ask":
				kit.Button("少说这类", func() { p.lessOf(key, note().Topic) }).Tooltip(func() string { return "以后少说「" + note().Topic + "」这类" }).Style(st.AlignSelf(st.Start), st.Background(kit.Raised))
			case "saving":
				ui.Text("正在记下…").Style(kit.Font(12.5), st.TextColor(kit.Tertiary))
			case "saved":
				ui.Row().Role(ui.RoleStatus).Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
					ui.Text(func() string { return "好，以后少说「" + note().Topic + "」这类。" }).Style(kit.Grow, kit.Font(12.5), st.LineHeight(1.5), st.TextColor(kit.Text))
					kit.GhostButton("撤销", func() { p.undoLess(key) })
				})
			}
		})
	})
}

// handedProject 是转给某个项目的一句话留下的入口，进展在那个项目里。
func (v *timelineView) handedProject(row *Row) {
	label := func() string { return "交给「" + row.data.Get().Title + "」项目了" }
	ui.ButtonBase().Label(label).Tooltip("到项目里看进展").FocusRing(false).OnClick(func() { v.s.OpenProjectMain(row.data.Peek().SourceID, false) }).Style(
		st.Direction(st.Horizontal), st.AlignSelf(st.Start), st.MaxWidth(st.Percent(100)), st.MinWidth(0), st.Align(st.Center), st.Gap(8), st.Height(38), st.Padding(0, 14), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Raised), kit.Font(13), st.TextColor(kit.Text), kit.Lift,
		st.Hover(st.BorderColor(kit.BorderStrong)), kit.FocusRing, kit.Interactive(kit.Quick),
	).Children(func() {
		kit.Icon("folder", 14).Style(st.TextColor(kit.Accent))
		ui.Text(label).Style(st.SingleLine(true), st.MinWidth(0))
		kit.Icon("chevron", 12).Style(st.Rotate(-90), st.TextColor(kit.Tertiary))
	})
}
