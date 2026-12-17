package app

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type PlanProjection struct {
	SessionID string       `json:"sessionId"`
	Plans     []Plan       `json:"plans"`
	Todos     []TodoItem   `json:"todos"`
	Goal      *SessionGoal `json:"goal"`
}

type Plan struct {
	GraphID   string          `json:"graphId"`
	Objective string          `json:"objective"`
	Status    string          `json:"status"`
	Revision  json.RawMessage `json:"revision"`
	Replans   struct {
		Used int `json:"used"`
		Max  int `json:"max"`
	} `json:"replans"`
	Nodes            []PlanNode     `json:"nodes"`
	PendingApprovals []PlanApproval `json:"pendingApprovals"`
}

type PlanBlock struct {
	TaskKey string `json:"taskKey"`
	Title   string `json:"title"`
	Kind    string `json:"kind"`
}

type PlanApproval struct {
	NodeID     string `json:"nodeId"`
	Key        string `json:"key"`
	ApprovalID string `json:"approvalId"`
	TaskRunID  string `json:"taskRunId"`
	AttemptID  string `json:"attemptId"`
	CheckID    string `json:"checkId"`
	Command    string `json:"command"`
	Cwd        string `json:"cwd"`
	Reason     string `json:"reason"`
}

type PlanNode struct {
	NodeID         string        `json:"nodeId"`
	Key            string        `json:"key"`
	Title          string        `json:"title"`
	Status         string        `json:"status"`
	TaskStatus     string        `json:"taskStatus"`
	Dependencies   []string      `json:"dependencies"`
	ReplacesNodeID string        `json:"replacesNodeId"`
	Approval       *PlanApproval `json:"approval"`
	Block          *PlanBlock    `json:"block"`
}

type TodoItem struct {
	Content string `json:"content"`
	Status  string `json:"status"`
}

type SessionGoal struct {
	GoalID      string `json:"goalId"`
	Revision    int    `json:"revision"`
	SessionID   string `json:"sessionId"`
	Objective   string `json:"objective"`
	Status      string `json:"status"`
	TokenBudget *int   `json:"tokenBudget"`
	TokensUsed  int    `json:"tokensUsed"`
	UsageKnown  bool   `json:"usageKnown"`
	Evidence    *struct {
		Summary string `json:"summary"`
	} `json:"evidence"`
}

func (s *Store) clearPlan() {
	if s.planTimer != nil {
		s.planTimer.Stop()
		s.planTimer = nil
	}
	s.plan.Set(nil)
}

func (s *Store) loadPlan() {
	project, session := s.project.Peek(), s.session.Peek()
	if project == "" || session == "" {
		s.plan.Set(nil)
		return
	}
	s.client.Invoke(func(projection PlanProjection, err error) {
		if err != nil {
			return
		}
		if project == s.project.Peek() && session == s.session.Peek() {
			s.plan.Set(&projection)
		}
	}, "planProjection", project, session)
}

// schedulePlan 在时间线变化后延迟重读计划与待办，避免流式输出时频繁查询。
func (s *Store) schedulePlan() {
	if s.session.Peek() == "" {
		return
	}
	if s.planTimer != nil {
		s.planTimer.Stop()
	}
	s.planTimer = time.AfterFunc(200*time.Millisecond, func() {
		s.client.Post(func() { s.loadPlan() })
	})
}

func (s *Store) runtimeMutation(operation string, payload params, done func()) {
	project, session := s.project.Peek(), s.session.Peek()
	if project == "" {
		return
	}
	if payload == nil {
		payload = params{}
	}
	payload["sessionId"] = session
	s.client.Invoke(func(_ json.RawMessage, err error) {
		if err != nil {
			s.fail(err)
		} else if done != nil {
			done()
		}
		if project == s.project.Peek() && session == s.session.Peek() {
			s.loadPlan()
		}
	}, "runtimeMutation", project, operation, payload)
}

func (s *Store) planBars() {
	ui.Dynamic(func() {
		projection := s.plan.Get()
		session := s.session.Get()
		if projection == nil || projection.SessionID != session || session == "" {
			return
		}
		if goal := projection.Goal; goal != nil && goal.SessionID == session && goal.Status != "completed" {
			s.goalBar(goal)
		}
		if len(projection.Todos) > 0 {
			s.todoBar(projection.Todos)
		}
		if plan := activePlan(projection.Plans); plan != nil {
			s.planBar(*plan)
		}
	})
}

func activePlan(plans []Plan) *Plan {
	var chosen *Plan
	for i := range plans {
		plan := &plans[i]
		if len(plan.Nodes) == 0 {
			continue
		}
		if plan.Status == "draft" || plan.Status == "running" || plan.Status == "paused" {
			chosen = plan
		}
	}
	if chosen == nil {
		for i := len(plans) - 1; i >= 0; i-- {
			if len(plans[i].Nodes) > 0 {
				chosen = &plans[i]
				break
			}
		}
	}
	return chosen
}

func goalStatusLabel(status string) string {
	switch status {
	case "active":
		return "进行中的目标"
	case "paused":
		return "已暂停的目标"
	case "blocked":
		return "等待处理的目标"
	case "budget_limited":
		return "预算已用尽的目标"
	default:
		return "当前目标"
	}
}

func (s *Store) goalBar(goal *SessionGoal) {
	ui.Column().Style(st.Width(st.Fill), st.Padding(8, 12), st.Radius(10), st.Background(kit.Soft), st.Gap(4)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
			kit.Icon("target-circle", 15).Style(st.TextColor(kit.Accent))
			ui.Text(goalStatusLabel(goal.Status)).Style(kit.Font(12), st.FontWeight(st.Medium), st.TextColor(kit.Secondary), st.NoShrink(true))
			ui.Text(goal.Objective).Selectable().Style(kit.Font(13), kit.Grow, st.SingleLine(true)).Tooltip(goal.Objective)
			ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(4)).Children(func() {
				if goal.Status == "active" {
					iconButton("pause-outline", "暂停目标", func() {
						s.runtimeMutation("session.goal.pause", params{"expected": params{"goalId": goal.GoalID, "revision": goal.Revision}}, nil)
					})
				}
				if goal.Status == "paused" || goal.Status == "blocked" {
					iconButton("play-outline", "继续目标", func() {
						s.runtimeMutation("session.goal.resume", params{"expected": params{"goalId": goal.GoalID, "revision": goal.Revision}}, nil)
					})
				}
				iconButton("trash", "删除目标", func() {
					s.runtimeMutation("session.goal.clear", params{"expected": params{"goalId": goal.GoalID, "revision": goal.Revision}}, nil)
				})
			})
		})
		if usage := goalUsage(goal); usage != "" {
			ui.Text(usage).Style(kit.Font(11), st.TextColor(kit.Tertiary))
		}
	})
}

func goalUsage(goal *SessionGoal) string {
	if !goal.UsageKnown {
		return ""
	}
	if goal.TokenBudget != nil {
		return fmt.Sprintf("%d / %d tokens", goal.TokensUsed, *goal.TokenBudget)
	}
	return fmt.Sprintf("%d tokens", goal.TokensUsed)
}

func iconButton(icon, label string, run func()) ui.Element {
	return ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).OnClick(run).Style(
		st.Size(24), st.NoShrink(true), st.Radius(6), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Secondary),
		st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), kit.FocusRing, kit.Colors(kit.Quick),
	).Children(func() { kit.Icon(icon, 14) })
}

func (s *Store) todoBar(todos []TodoItem) {
	busy := s.state.Get().Busy
	completed := 0
	var current string
	for _, todo := range todos {
		if todo.Status == "completed" {
			completed++
		}
		if todo.Status == "in_progress" && current == "" {
			current = todo.Content
		}
	}
	allCompleted := completed == len(todos)
	summary := "任务进度"
	if allCompleted {
		summary = "任务已完成"
	} else if current != "" {
		summary = current
	}
	ui.Column().Style(st.Width(st.Fill), st.Padding(8, 12), st.Radius(10), st.Background(kit.Soft), st.Gap(4)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6)).Children(func() {
			kit.Icon("list-todo", 14).Style(st.TextColor(kit.Secondary))
			ui.Text(summary).Style(kit.Font(12), st.FontWeight(st.Medium), kit.Grow, st.SingleLine(true))
			ui.Text(fmt.Sprintf("%d/%d", completed, len(todos))).Style(kit.Font(11), st.TextColor(kit.Tertiary), kit.Tabular)
		})
		if !allCompleted {
			for _, todo := range todos {
				todo := todo
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.PaddingLeft(2)).Children(func() {
					switch todo.Status {
					case "completed":
						kit.Icon("check", 12).Style(st.TextColor(kit.Green))
					case "in_progress":
						if busy {
							kit.Ring(10, 1.5, kit.Accent, kit.Border, 800*time.Millisecond)
						} else {
							kit.Icon("circle", 12).Style(st.TextColor(kit.Accent))
						}
					default:
						kit.Icon("circle", 12).Style(st.TextColor(kit.Tertiary))
					}
					text := todo.Content
					ui.Text(text).Style(kit.Font(12), st.TextColor(func() st.Color {
						if todo.Status == "completed" {
							return kit.Tertiary
						}
						return kit.Text
					}()), st.SingleLine(true), kit.Grow)
				})
			}
		}
	})
}

func planNodeStatus(node PlanNode) string {
	if node.Status == "completed" {
		return "done"
	}
	if node.Approval != nil || node.TaskStatus == "needs_approval" || slices.Contains([]string{"blocked", "failed", "cancelled"}, node.Status) {
		return "blocked"
	}
	if node.Status == "running" {
		return "running"
	}
	return "pending"
}

func (s *Store) planBar(plan Plan) {
	replacements := map[string]bool{}
	for _, node := range plan.Nodes {
		if node.ReplacesNodeID != "" {
			replacements[node.ReplacesNodeID] = true
		}
	}
	current := make([]PlanNode, 0, len(plan.Nodes))
	for _, node := range plan.Nodes {
		if !replacements[node.NodeID] {
			current = append(current, node)
		}
	}
	done := 0
	for _, node := range current {
		if node.Status == "completed" {
			done++
		}
	}
	title := plan.Objective
	if strings.TrimSpace(title) == "" {
		title = "执行计划"
	}
	ui.Column().Style(st.Width(st.Fill), st.Padding(8, 12), st.Radius(10), st.Background(kit.Soft), st.Gap(6)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6)).Children(func() {
			kit.Icon("waypoints", 14).Style(st.TextColor(kit.Accent))
			ui.Text(title).Style(kit.Font(12), st.FontWeight(st.Medium), kit.Grow, st.SingleLine(true)).Tooltip(title)
			ui.Text(fmt.Sprintf("(%d/%d)", done, len(current))).Style(kit.Font(11), st.TextColor(kit.Tertiary), kit.Tabular)
			if plan.Status == "draft" {
				ui.ButtonBase().Label("确认并开始").FocusRing(false).OnClick(func() {
					s.runtimeMutation("plan.start", params{"graphId": plan.GraphID, "revision": plan.Revision}, nil)
				}).Style(
					st.Height(24), st.Padding(0, 10), st.Radius(6), st.Background(kit.Accent), st.TextColor(kit.OnAccent), kit.Font(12), st.FontWeight(st.Medium),
					st.Hover(st.Background(kit.AccentHover)), kit.FocusRing, kit.Colors(kit.Quick),
				).Children(func() { ui.Text("确认并开始") })
			}
		})
		groups := map[string]int{}
		var order []string
		for _, node := range current {
			key := node.Key
			if node.Block != nil && node.Block.TaskKey != "" {
				key = node.Block.TaskKey
			}
			if _, seen := groups[key]; !seen {
				order = append(order, key)
			}
			groups[key]++
		}
		for _, node := range current {
			state := planNodeStatus(node)
			icon := "circle"
			color := kit.Tertiary
			switch state {
			case "done":
				icon, color = "check", kit.Green
			case "running":
				icon, color = "loader", kit.Accent
			case "blocked":
				icon, color = "ban", kit.Red
			}
			label := node.Title
			if label == "" && node.Block != nil {
				label = node.Block.Title
			}
			if label == "" {
				label = node.Key
			}
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.PaddingLeft(2)).Children(func() {
				kit.Icon(icon, 12).Style(st.TextColor(color))
				ui.Text(label).Style(kit.Font(12), kit.Grow, st.SingleLine(true)).Tooltip(label)
			})
		}
		for _, approval := range plan.PendingApprovals {
			approval := approval
			ui.Column().Style(st.Width(st.Fill), st.Padding(8, 10), st.Radius(8), st.Background(kit.Raised), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Gap(4)).Children(func() {
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6)).Children(func() {
					kit.Icon("warning", 13).Style(st.TextColor(kit.Amber))
					ui.Text("等待验收授权 · "+approval.Key).Style(kit.Font(12), st.FontWeight(st.Medium), kit.Grow)
					ui.ButtonBase().Label("批准验收").FocusRing(false).OnClick(func() {
						s.runtimeMutation("task.approve", params{"taskRunId": approval.TaskRunID, "approvalId": approval.ApprovalID}, nil)
					}).Style(
						st.Height(24), st.Padding(0, 10), st.Radius(6), st.Background(kit.Accent), st.TextColor(kit.OnAccent), kit.Font(12), st.FontWeight(st.Medium),
						st.Hover(st.Background(kit.AccentHover)), kit.FocusRing, kit.Colors(kit.Quick),
					).Children(func() { ui.Text("批准验收") })
				})
				if approval.Reason != "" {
					ui.Text(approval.Reason).Style(kit.Font(11), st.TextColor(kit.Secondary))
				}
				if approval.Command != "" {
					ui.Text(approval.Command).Selectable().Style(kit.Font(11), st.Font(kit.MonoFont), st.TextColor(kit.Tertiary), st.SingleLine(true))
				}
			})
		}
	})
}
