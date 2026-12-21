package app

import (
	"fmt"
	"slices"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type TaskAttempt struct {
	ID, Label string
}

type TaskMessage struct {
	ID, Label, Text string
}

type TaskView struct {
	Title       string `json:"title"`
	Name        string `json:"name"`
	Running     bool   `json:"running"`
	Status      string
	StatusLabel string `json:"statusLabel"`
	Model       *struct {
		Provider string `json:"provider"`
		ID       string `json:"id"`
	} `json:"model"`
	AttemptID string        `json:"attemptId"`
	Attempts  []TaskAttempt `json:"attempts"`
	Failure   string        `json:"failure"`
	Rows      []RowData     `json:"rows"`
	Empty     string        `json:"empty"`
	Messages  []TaskMessage `json:"messages"`
}

// 每张卡独立选择执行记录。空的 selected 表示跟随当前执行，不锁定首次读取的 attemptId。
type taskCard struct {
	s                 *Store
	row               *Row
	parents           []string
	open              *ui.Signal[bool]
	selected, failure *ui.Signal[string]
	view              *ui.Signal[*TaskView]
	rows              *ui.Signal[[]*Row]
	reload            *ui.Signal[int]
}

func (s *Store) taskCard(row *Row, parents []string) {
	type identity struct {
		id       string
		deferred bool
	}
	ui.DynamicOn(func() identity {
		d := row.data.Get()
		return identity{d.TaskRunID, d.TaskDeferred}
	}, func(key identity) {
		if key.id != "" && slices.Contains(parents, key.id) {
			hintText("已在上层显示此子代理的执行记录。")
			return
		}
		initialOpen := !row.taskCollapsed && s.toolDetailExpansion.Peek() != "never"
		if bulk := row.bulkOpen.Peek(); bulk != nil {
			initialOpen = *bulk
		}
		card := &taskCard{s: s, row: row, parents: append(slices.Clone(parents), key.id), open: ui.NewSignal(initialOpen), selected: ui.NewSignal(""), failure: ui.NewSignal(""), view: ui.NewSignal(&TaskView{}), rows: ui.NewSignalFunc([]*Row(nil), nil), reload: ui.NewSignal(0)}
		if key.id != "" && !key.deferred {
			card.observe(key.id)
		}
		ui.Column().Role(ui.RoleGroup).Label("子代理执行记录").Style(
			st.Width(st.Fill), st.MinWidth(0), st.Margin(10, 0), st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(12),
			st.Overflow(st.Clip), st.Background(kit.Raised), st.Shadow(st.BoxShadow{Y: 2, Blur: 10, Color: kit.ShadowSoft}),
			kit.FadeRise(kit.Base, 4),
		).Children(func() {
			card.header()
			kit.Reveal(card.open.Get, card.body)
		})
	})
}

func (t *taskCard) observe(id string) {
	c := ui.Current()
	target := t.s.here()
	type selection struct {
		attempt string
		retry   int
		summary bool
	}
	ui.DynamicOn(func() selection { return selection{t.selected.Get(), t.reload.Get(), !t.open.Get()} }, func(sel selection) {
		if v := t.view.Peek(); sel.summary && v.StatusLabel != "" && !v.Running {
			return
		}
		alive := true
		var cancel func()
		ui.OnCleanup(func() {
			alive = false
			if cancel != nil {
				cancel()
			}
		})
		var revision string
		var load func()
		load = func() {
			if !alive || t.s.here() != target {
				return
			}
			d := t.row.data.Peek()
			in := params{"projectId": target.ProjectID, "sessionId": target.SessionID, "taskRunId": id, "name": firstOf(d.TaskName, d.Title, "子代理")}
			if sel.summary {
				in["summary"] = true
			}
			if sel.attempt != "" {
				in["attemptId"] = sel.attempt
			}
			if revision != "" {
				in["revision"] = revision
			}
			var result struct {
				Revision string
				View     *TaskView
			}
			t.s.client.Op("task.read", in, &result, func(err error) {
				if !alive || t.s.here() != target {
					return
				}
				if err != nil {
					t.failure.Set(err.Error())
					return
				}
				t.failure.Set("")
				revision = result.Revision
				if result.View != nil {
					if sel.summary && result.View.AttemptID == t.view.Peek().AttemptID {
						result.View.Messages = t.view.Peek().Messages
						t.view.Set(result.View)
					} else {
						t.apply(result.View)
					}
				}
				if t.view.Peek().Running {
					delay := time.Second
					if sel.summary {
						delay = 2500 * time.Millisecond
					}
					cancel = c.After(delay, load)
				}
			})
		}
		load()
	})
}

// 仅更新同一尝试中发生变化的行，保留内部工具展开状态、WebView 和阅读位置。
func (t *taskCard) apply(view *TaskView) {
	kept := map[string]*Row{}
	if t.view.Peek().AttemptID == view.AttemptID {
		for _, r := range t.rows.Peek() {
			kept[r.Key] = r
		}
	}
	rows := make([]*Row, 0, len(view.Rows))
	for _, data := range view.Rows {
		r := kept[data.Key]
		if r == nil || r.Kind != data.Kind {
			r = newRow(data)
		} else {
			r.update(data)
		}
		rows = append(rows, r)
	}
	t.rows.Set(rows)
	t.view.Set(view)
}

func (t *taskCard) choose(id string) {
	if id == t.selected.Peek() {
		return
	}
	current := t.view.Peek()
	t.failure.Set("")
	t.apply(&TaskView{Title: current.Title, Name: current.Name, Attempts: current.Attempts})
	t.selected.Set(id)
}

func taskAccent(color string) st.Color {
	switch color {
	case "teal":
		return kit.AgentTeal
	case "green":
		return kit.AgentGreen
	case "purple":
		return kit.AgentPurple
	case "amber":
		return kit.AgentAmber
	case "rose":
		return kit.AgentRose
	}
	return kit.Accent
}

func (t *taskCard) header() {
	ui.Watch(t.row.bulkOpen.Get, func(bulk, _ *bool) {
		if bulk != nil {
			t.row.taskCollapsed = !*bulk
			t.open.Set(*bulk)
		}
	})
	data := t.row.data.Get
	title := func() string { return firstOf(t.view.Get().Title, data().Title, "子代理") }
	name := func() string { return firstOf(t.view.Get().Name, data().TaskName) }
	status := func() string { return firstOf(t.view.Get().StatusLabel, data().TaskLabel, "正在读取…") }
	color := taskAccent(t.row.data.Peek().TaskColor)
	ui.ButtonBase().Label(func() string { return title() + " · " + status() }).Expanded(t.open.Get).OnClick(func() {
		t.row.taskCollapsed = t.open.Peek()
		t.open.Set(!t.row.taskCollapsed)
	}).Style(st.Width(st.Fill), st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(8), st.MinHeight(func() float32 {
		if t.open.Peek() {
			return 45
		}
		return 46
	}), st.Padding(10, 14), st.Background(kit.Fade(kit.Soft, 0.72)), st.Hover(st.Background(kit.Hover)), st.When(t.open.Get, st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle)), kit.FocusRing, kit.Colors(kit.Quick)).Children(func() {
		ui.Box().Style(st.Size(26), st.Radius(8), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Background(kit.Fade(color, 0.14))).Children(func() { kit.Icon("person", 15).Style(st.TextColor(color)) })
		ui.Text(title).Tooltip(title).Style(kit.Font(13), st.FontWeight(st.Medium), st.SingleLine(true), st.MinWidth(0), st.MaxWidth(st.Percent(55)))
		activityChevron(t.open.Get)
		ui.Show(func() bool { return name() != "" && name() != title() }, func() {
			ui.Text(name).Tooltip(name).Style(kit.Font(11), st.TextColor(kit.Secondary), st.MinWidth(0), st.SingleLine(true))
		})
		ui.Show(func() bool {
			if v := t.view.Get(); v.StatusLabel != "" {
				return v.Running
			}
			switch data().TaskStatus {
			case "created", "queued", "running", "verifying", "needs_approval", "blocked", "delegated", "waiting":
				return true
			}
			return false
		}, func() { ui.Box().Style(st.Size(5), st.Radius(3), st.Background(color)) })
		ui.Text(status).Role(ui.RoleStatus).Style(kit.Font(11), st.TextColor(kit.Secondary), st.NoShrink(true))
		ui.Box().Style(kit.Grow)
		ui.Text(func() string {
			v := t.view.Get()
			if v.Model != nil && v.Model.ID != "" {
				return v.Model.ID
			}
			if v.Running {
				return "等待模型信息"
			}
			if v.StatusLabel == "" && t.failure.Get() == "" && data().TaskRunID != "" {
				return "正在读取模型…"
			}
			return "模型未记录"
		}).Tooltip(func() string {
			if m := t.view.Get().Model; m != nil {
				return m.Provider + " / " + m.ID
			}
			return ""
		}).Style(st.SingleLine(true), st.MinWidth(0), kit.Font(11), st.TextColor(kit.Tertiary))
	})
}

func (t *taskCard) body() {
	c := ui.Current()
	ui.Show(func() bool { return len(t.view.Get().Attempts) > 1 }, func() {
		kit.Select("选择子代理执行记录", func() []kit.SelectOption {
			options := []kit.SelectOption{{Value: "", Label: "当前执行"}}
			for _, a := range t.view.Get().Attempts {
				options = append(options, kit.SelectOption{Value: a.ID, Label: a.Label})
			}
			return options
		}, t.selected.Get, t.choose).Style(st.Margin(8, 14, 0, 14), st.Width(178), st.MaxWidth(st.Percent(90)), st.Height(28), kit.Font(12))
	})
	ui.Show(func() bool { return t.failure.Get() != "" }, func() {
		ui.Row().Role(ui.RoleAlert).Style(st.Align(st.Center), st.Padding(8, 14), st.Gap(8)).Children(func() {
			ui.Text(t.failure.Get).Selectable().Style(kit.Grow, kit.Font(12), st.TextColor(kit.Red))
			kit.Button("重新读取", func() { t.failure.Set(""); t.reload.Set(t.reload.Peek() + 1) })
		})
	})
	reason := func() string {
		if v := t.view.Get(); v.StatusLabel != "" {
			return v.Failure
		}
		if t.selected.Get() != "" {
			return ""
		}
		return t.row.data.Get().TaskFailure
	}
	ui.Show(func() bool { return reason() != "" }, func() {
		ui.Text(reason).Selectable().Role(ui.RoleAlert).Style(kit.Font(12), st.LineHeight(1.5), st.Margin(10, 14, 0, 14), st.Padding(8, 10), st.Radius(8), st.Background(kit.Soft), st.TextColor(kit.Secondary))
	})
	type selection struct{ selected, actual string }
	ui.DynamicOn(func() selection { return selection{t.selected.Get(), t.view.Get().AttemptID} }, func(key selection) {
		scroll := ui.NewScrollState()
		scope := activityScope{task: t.row.data.Peek().TaskRunID, attempt: key.selected, turn: key.actual}
		ui.Column().Style(st.Width(st.Fill)).Children(func() {
			ui.ScrollView().TrackScroll(scroll).FollowEnd().Role(ui.RoleGroup).Label("子代理执行正文").Style(st.Width(st.Fill), st.MinHeight(48), st.MaxHeight(func() float32 { return min(640, c.Size().Get().Height*0.6) }), st.Padding(14, 16)).Children(func() {
				ui.Column().Style(st.Gap(8), st.Width(st.Fill)).Children(func() { ui.For(t.rows.Get, func(r *Row) *Row { return r }, func(r *Row) { t.renderRow(r, scope) }) })
				ui.Show(func() bool { return len(t.rows.Get()) == 0 }, t.empty)
				t.messages()
			})
			ui.Show(func() bool { return scroll.MaxY()-scroll.Y() >= 48 }, func() {
				kit.Button("回到最新", func() { scroll.ScrollTo(0, scroll.MaxY()) }).Style(st.Position(st.Absolute), st.Right(16), st.Bottom(12), st.Radius(16))
			})
		})
	})
}

func (t *taskCard) markdown(text string) {
	t.s.withMath(t.s.markdownOptions(kit.FontSize.Peek()), func(o *markdown.Options) { markdown.View(text, o) })
}

func (t *taskCard) empty() {
	ui.Dynamic(func() {
		d := t.row.data.Get()
		if t.selected.Get() == "" && d.TaskRecorded != "" && t.view.Get().StatusLabel == "" {
			t.markdown(d.TaskRecorded)
			return
		}
		switch {
		case t.failure.Get() != "":
			hintText("暂时无法读取执行记录。")
		case d.TaskRunID == "":
			hintText("此历史记录没有可关联的执行身份。")
		case d.TaskDeferred:
			hintText("等待子代理启动…")
		case t.view.Get().Empty != "":
			hintText(t.view.Get().Empty)
		default:
			hintText("正在读取子代理记录…")
		}
	})
}

func (t *taskCard) messages() {
	open := ui.NewSignal(false)
	ui.Show(func() bool { return len(t.view.Get().Messages) > 0 }, func() {
		label := func() string { return fmt.Sprintf("父子代理消息 · %d", len(t.view.Get().Messages)) }
		ui.Column().Style(st.MarginTop(16), st.PaddingTop(12), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
			ui.ButtonBase().Label(label).Expanded(open.Get).Style(st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(5), kit.Font(12), st.LineHeight(1.4), st.TextColor(kit.Secondary)).OnClick(func() { open.Set(!open.Peek()) }).Children(func() { activityChevron(open.Get); ui.Text(label) })
			kit.Reveal(open.Get, func() {
				ui.For(func() []TaskMessage { return t.view.Get().Messages }, func(m TaskMessage) TaskMessage { return m }, func(m TaskMessage) {
					ui.Column().Style(st.Padding(8, 0, 8, 18), st.Gap(4)).Children(func() {
						ui.Text(m.Label).Style(kit.Font(10), st.LineHeight(1.4), st.TextColor(kit.Secondary))
						t.markdown(m.Text)
					})
				})
			})
		})
	})
}

func (t *taskCard) renderRow(row *Row, scope activityScope) {
	switch row.Kind {
	case "assistant":
		ui.Column().Style(st.Width(st.Fill), st.Margin(8, 0), st.Padding(4, 0)).Children(func() { ui.Dynamic(func() { t.markdown(row.text.Get()) }) })
	case "activity":
		v := timelineView{s: t.s, scope: scope, md: t.s.markdownOptions(kit.FontSize.Peek())}
		v.activity(row)
	case "task":
		t.s.taskCard(row, t.parents)
	default:
		ui.Text(row.text.Get).Selectable().Style(kit.Font(12), st.TextColor(kit.Secondary))
	}
}
