package app

import (
	"strings"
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

type taskDetail struct {
	project, session string
	taskRunID, name  string
	attemptID        string
	revision         string
	view             TaskView
	loading          bool
	err              string
}

func (s *Store) openTask(taskRunID, name string) {
	if taskRunID == "" || s.session.Peek() == "" || s.project.Peek() == "" {
		return
	}
	detail := &taskDetail{project: s.project.Peek(), session: s.session.Peek(), taskRunID: taskRunID, name: name, loading: true}
	s.taskDetail.Set(detail)
	s.taskOpen.Set(true)
	s.loadTask(detail)
}

func (s *Store) closeTask() {
	s.taskSeq++
	s.taskOpen.Set(false)
	s.taskDetail.Set(nil)
}

func (s *Store) loadTask(detail *taskDetail) {
	if detail == nil {
		return
	}
	s.taskSeq++
	seq := s.taskSeq
	in := params{"projectId": detail.project, "sessionId": detail.session, "taskRunId": detail.taskRunID, "name": detail.name}
	if detail.attemptID != "" {
		in["attemptId"] = detail.attemptID
	}
	if detail.revision != "" {
		in["revision"] = detail.revision
	}
	var result struct {
		Revision string    `json:"revision"`
		View     *TaskView `json:"view"`
	}
	s.client.Op("task.read", in, &result, func(err error) {
		if seq != s.taskSeq {
			return
		}
		next := *detail
		next.loading = false
		if err != nil {
			next.err = err.Error()
			s.taskDetail.Set(&next)
			return
		}
		next.err = ""
		if result.Revision != "" {
			next.revision = result.Revision
		}
		if result.View != nil {
			next.view = *result.View
			if result.View.AttemptID != "" {
				next.attemptID = result.View.AttemptID
			}
		}
		s.taskDetail.Set(&next)
		if next.view.Running && s.taskOpen.Peek() {
			time.AfterFunc(800*time.Millisecond, func() {
				s.client.Post(func() {
					current := s.taskDetail.Peek()
					if current == nil || !s.taskOpen.Peek() || current.taskRunID != next.taskRunID || current.session != next.session {
						return
					}
					s.loadTask(current)
				})
			})
		}
	})
}

func (s *Store) switchTaskAttempt(detail *taskDetail, attemptID string) {
	if detail == nil || attemptID == "" || attemptID == detail.attemptID {
		return
	}
	next := *detail
	next.attemptID = attemptID
	next.revision = ""
	next.loading = true
	next.err = ""
	// 切换尝试时清空旧执行正文，避免把上一次的记录显示在新尝试下。
	next.view = TaskView{Title: detail.view.Title, Name: detail.view.Name, Attempts: detail.view.Attempts}
	s.taskDetail.Set(&next)
	s.loadTask(&next)
}

func (s *Store) retryTask(detail *taskDetail) {
	if detail == nil || detail.loading {
		return
	}
	next := *detail
	next.loading = true
	next.err = ""
	s.taskDetail.Set(&next)
	s.loadTask(&next)
}

func (s *Store) taskDetailView() {
	kit.Dialog(s.taskOpen, 680, "子代理详情", nil, func() {
		ui.DynamicOn(s.taskDetail.Get, func(d *taskDetail) {
			if d == nil {
				return
			}
			title := firstOf(d.view.Title, d.name, "子代理")
			kit.Header(title, s.closeTask)
			ui.Column().Style(st.Padding(14, 16, 16, 16), st.Gap(10), st.Width(st.Fill)).Children(func() {
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
					if d.view.Running {
						kit.Ring(11, 1.5, kit.Accent, kit.Border, 800*time.Millisecond)
					} else {
						kit.Icon("circle-check", 14).Style(st.TextColor(kit.Green))
					}
					ui.Text(firstOf(d.view.StatusLabel, "读取中…")).Style(kit.Font(12), st.FontWeight(st.Medium))
					if d.view.Model != nil && d.view.Model.ID != "" {
						ui.Text(d.view.Model.Provider+" · "+d.view.Model.ID).Style(kit.Font(11), st.TextColor(kit.Tertiary), kit.Grow, st.SingleLine(true))
					} else {
						ui.Box().Style(kit.Grow)
					}
					ui.Show(func() bool { return d.view.Name != "" }, func() {
						ui.Text(d.view.Name).Style(kit.Font(11), st.TextColor(kit.Tertiary))
					})
				})
				if len(d.view.Attempts) > 1 {
					ui.Row().Style(st.Wrap(true), st.Gap(6)).Children(func() {
						for _, attempt := range d.view.Attempts {
							attempt := attempt
							active := attempt.ID == d.view.AttemptID || attempt.ID == d.attemptID
							ui.ButtonBase().Label(attempt.Label).FocusRing(false).OnClick(func() { s.switchTaskAttempt(d, attempt.ID) }).Style(
								st.Height(22), st.Padding(0, 8), st.Radius(6), st.BorderWidth(1), st.BorderColor(kit.Border), kit.Font(11),
								st.When(active, st.TextColor(kit.Accent), st.Background(kit.Hover)), st.TextColor(kit.Secondary), st.Hover(st.Background(kit.Hover)),
								kit.FocusRing, kit.Colors(kit.Quick),
							).Children(func() { ui.Text(attempt.Label).Style(st.NoWrap(true)) })
						}
					})
				}
				if d.view.Failure != "" {
					ui.Text(d.view.Failure).Role(ui.RoleAlert).Selectable().Style(kit.Font(12), st.TextColor(kit.Red), st.LineHeight(1.5))
				}
				if d.err != "" {
					ui.Row().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
						ui.Text(d.err).Selectable().Style(kit.Font(12), st.TextColor(kit.Red), kit.Grow, st.LineHeight(1.5))
						kit.Button("重新读取", func() { s.retryTask(d) }).Disabled(d.loading)
					})
				}
				ui.Show(func() bool { return d.loading && len(d.view.Rows) == 0 && d.err == "" }, func() {
					ui.Row().Style(st.Align(st.Center), st.Gap(8), st.TextColor(kit.Secondary), kit.Font(12)).Children(func() {
						ui.Spinner().Style(st.Size(13))
						ui.Text("正在读取子代理执行记录…")
					})
				})
				if len(d.view.Rows) > 0 || d.view.Empty != "" {
					ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(520), st.Padding(0, 2), st.Gap(8)).Children(func() {
						for _, row := range d.view.Rows {
							s.taskRowView(row)
						}
						if d.view.Empty != "" && len(d.view.Rows) == 0 {
							ui.Text(d.view.Empty).Style(kit.Font(12), st.TextColor(kit.Tertiary))
						}
					})
				}
				if len(d.view.Messages) > 0 {
					ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
						ui.Text("代理间消息").Style(kit.Font(12), st.FontWeight(st.Medium), st.TextColor(kit.Secondary))
						for _, message := range d.view.Messages {
							message := message
							ui.Column().Style(st.Width(st.Fill), st.Padding(8, 10), st.Radius(8), st.Background(kit.Soft), st.Gap(2)).Children(func() {
								ui.Text(message.Label).Style(kit.Font(11), st.TextColor(kit.Tertiary))
								ui.Text(message.Text).Selectable().Style(kit.Font(12), st.LineHeight(1.5))
							})
						}
					})
				}
			})
		})
	})
}

func (s *Store) taskRowView(row RowData) {
	switch row.Kind {
	case "assistant":
		if strings.TrimSpace(row.Text) == "" {
			return
		}
		ui.Column().Style(st.Width(st.Fill), st.Padding(2, 0)).Children(func() {
			markdown.View(row.Text, s.markdownOptions(kit.FontSize.Peek()))
		})
	case "activity":
		for _, item := range row.Items {
			item := item
			icon, color := "circle", kit.Tertiary
			switch {
			case item.Running:
				icon, color = "loader", kit.Accent
			case item.Error:
				icon, color = "circle-alert", kit.Red
			case item.Status == "completed" || item.Status == "success":
				icon, color = "check", kit.Green
			}
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(7), st.Padding(4, 6), st.Radius(8), st.Background(kit.Soft)).Children(func() {
				if item.Running {
					kit.Ring(11, 1.5, kit.Accent, kit.Border, 800*time.Millisecond)
				} else {
					kit.Icon(icon, 13).Style(st.TextColor(color))
				}
				ui.Column().Style(kit.Grow, st.Gap(2), st.MinWidth(0)).Children(func() {
					label := strings.TrimSpace(item.Verb + " " + item.Object)
					if label == "" {
						label = item.Type
					}
					ui.Text(label).Style(kit.Font(12), st.LineHeight(1.45))
					if item.Duration != "" {
						ui.Text(item.Duration).Style(kit.Font(11), st.TextColor(kit.Tertiary))
					}
				})
			})
		}
	case "task":
		if row.Title != "" || row.Text != "" {
			ui.Column().Style(st.Width(st.Fill), st.Padding(6, 8), st.Radius(8), st.Background(kit.Soft), st.Gap(2)).Children(func() {
				if row.Title != "" {
					ui.Text(row.Title).Style(kit.Font(12), st.FontWeight(st.Medium))
				}
				if row.Text != "" {
					ui.Text(row.Text).Style(kit.Font(11), st.TextColor(kit.Secondary))
				}
			})
		}
	default:
		if strings.TrimSpace(row.Text) != "" {
			ui.Text(row.Text).Selectable().Style(kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Secondary))
		}
	}
}
