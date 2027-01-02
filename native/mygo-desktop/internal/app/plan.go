package app

import (
	"encoding/json"
	"errors"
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
	// Rework 标记评审要求返工后新增的步骤。
	Rework bool `json:"rework"`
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
	NodeID         string   `json:"nodeId"`
	Key            string   `json:"key"`
	Title          string   `json:"title"`
	Status         string   `json:"status"`
	TaskStatus     string   `json:"taskStatus"`
	Dependencies   []string `json:"dependencies"`
	ReplacesNodeID string   `json:"replacesNodeId"`
	// CompletionBasis 为 report 时，步骤只交了报告，没有经过独立验证。
	CompletionBasis string          `json:"completionBasis"`
	Approval        *PlanApproval   `json:"approval"`
	Block           *PlanBlock      `json:"block"`
	Report          json.RawMessage `json:"report"`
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
	s.planSeq++
	s.planBusy = ui.NewSignal(false)
	s.goalSaving.Set(false)
	s.closeGoalEdit()
	s.plan.Set(nil)
	s.cancelPlanTimer()
}

func (s *Store) cancelPlanTimer() {
	if s.planTimer != nil {
		s.planTimer.Stop()
		s.planTimer = nil
	}
}

func (s *Store) loadPlan() {
	s.cancelPlanTimer()
	s.planSeq++
	seq := s.planSeq
	project, session := s.project.Peek(), s.session.Peek()
	if project == "" || session == "" {
		s.plan.Set(nil)
		return
	}
	s.client.Invoke(func(projection PlanProjection, err error) {
		if err != nil {
			return
		}
		if seq == s.planSeq && projection.SessionID == session && s.isCurrent(project, session) {
			s.plan.Set(&projection)
		}
	}, "planProjection", project, session)
}

// 合并一次突发的计划变更，持续输出时也能看到最新进度。
func (s *Store) schedulePlan() {
	if s.session.Peek() == "" || s.planTimer != nil {
		return
	}
	var timer *time.Timer
	timer = time.AfterFunc(200*time.Millisecond, func() {
		s.client.Post(func() {
			if timer == s.planTimer {
				s.loadPlan()
			}
		})
	})
	s.planTimer = timer
}

func (s *Store) runtimeMutation(operation string, payload params, done func()) {
	s.mutateRuntime(operation, payload, func(err error) {
		if err != nil {
			s.fail(err)
		} else if done != nil {
			done()
		}
	})
}

// mutateRuntime 执行运行时变更；调用方自己处理错误，同一时间只允许一个变更。
func (s *Store) mutateRuntime(operation string, payload params, done func(error)) {
	project, session := s.project.Peek(), s.session.Peek()
	pending := s.planBusy
	if project == "" || session == "" || pending.Peek() || (operation == "plan.start" && s.state.Peek().Busy) {
		if done != nil {
			done(errMutationBusy)
		}
		return
	}
	if payload == nil {
		payload = params{}
	}
	payload["sessionId"] = session
	pending.Set(true)
	s.client.Invoke(func(_ json.RawMessage, err error) {
		if pending != s.planBusy {
			return
		}
		pending.Set(false)
		if done != nil {
			done(err)
		}
		if project == s.project.Peek() && session == s.session.Peek() {
			s.loadPlan()
		}
	}, "runtimeMutation", project, operation, payload)
}

// planFollow 让长列表跟着当前步骤走。内容每次更新都会重建，滚动位置留在这里。
type planFollow struct {
	scroll *ui.ScrollState
	// at 是上一次滚到的步骤，换了步骤才再滚，不打断你翻看。
	at    string
	hover bool
}

// followAhead 是当前步骤之后一起露出来的步骤数。
const followAhead = 2

// bring 判断要不要滚到 step。指针停在列表上时先不动，移开后下一次更新再跟上。
func (f *planFollow) bring(step string) bool {
	if step == "" || step == f.at || f.at != "" && f.hover {
		return false
	}
	f.at = step
	return true
}

// follow 在 i 是当前步骤 at 或它后面第 followAhead 步时把 row 滚进来。
func follow(row ui.Element, i, at, last int) {
	if i == at || i == min(at+followAhead, last) {
		row.ScrollIntoView(ui.ScrollIntoViewOptions{NearestContainer: true})
	}
}

// list 是卡片里的步骤列表，标题不跟着滚。
func (f *planFollow) list(gap float32, content func()) {
	size := ui.Current().Size()
	ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(func() float32 { return min(max(size.Get().Height*0.32, 96), 300) }), st.Gap(gap)).
		TrackScroll(f.scroll).OnHover(func(in bool) { f.hover = in }).Children(content)
}

func (s *Store) planBars() {
	todo, steps := &planFollow{scroll: ui.NewScrollState()}, &planFollow{scroll: ui.NewScrollState()}
	ui.Watch(s.session.Get, func(_, _ string) {
		for _, f := range []*planFollow{todo, steps} {
			f.at, f.hover = "", false
			f.scroll.ScrollTo(0, 0)
		}
	})
	ui.Dynamic(func() {
		projection := s.plan.Get()
		session := s.session.Get()
		if projection == nil || projection.SessionID != session || session == "" {
			return
		}
		plan := activePlan(projection.Plans)
		goal := projection.Goal
		showGoal := goal != nil && goal.SessionID == session && goal.Status != "completed"
		todos := projection.Todos
		if s.viewingMain() {
			// 主对话不列步骤，正在做什么由输入框上方的一行说明。
			todos = nil
		}
		if !showGoal && len(todos) == 0 && plan == nil {
			return
		}
		busy := s.planBusy.Get()
		size := ui.Current().Size()
		ui.ScrollView().Label("会话进度").Style(st.Width(st.Fill), st.MaxHeight(func() float32 { return size.Get().Height * 0.4 }), st.Gap(8)).Children(func() {
			if showGoal {
				s.goalBar(goal, busy)
			}
			if len(todos) > 0 {
				s.todoBar(todos, todo)
			}
			if plan != nil {
				s.planBar(*plan, busy, steps)
			}
		})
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

func (s *Store) goalBar(goal *SessionGoal, busy bool) {
	expandKey := "goal:" + goal.GoalID
	expanded := func() bool { return s.expanded.Has(expandKey) }
	ui.Column().Style(st.Width(st.Fill), st.Padding(8, 12), st.Radius(10), st.Background(kit.Soft), st.Gap(4)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
			kit.Icon("target-circle", 15).Style(st.TextColor(kit.Accent))
			ui.Text(goalStatusLabel(goal.Status)).Style(kit.Font(12), st.FontWeight(st.Medium), st.TextColor(kit.Secondary), st.NoShrink(true))
			ui.Text(goal.Objective).Selectable().Style(kit.Font(13), kit.Grow, st.MaxLines(2)).Tooltip(goal.Objective)
			ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(4)).Children(func() {
				iconButton("chevron", "查看完整目标", busy, func() { s.expanded.Toggle(expandKey) })
				if goal.Status == "active" {
					iconButton("pause-outline", "暂停目标", busy, func() {
						s.runtimeMutation("session.goal.pause", params{"expected": params{"goalId": goal.GoalID, "revision": goal.Revision}}, nil)
					})
				}
				if goal.Status == "paused" || goal.Status == "blocked" {
					iconButton("play-outline", "继续目标", busy, func() {
						s.runtimeMutation("session.goal.resume", params{"expected": params{"goalId": goal.GoalID, "revision": goal.Revision}}, nil)
					})
				}
				iconButton("edit", "编辑目标", busy, func() { s.editGoal(goal) })
				iconButton("trash", "删除目标", busy, func() {
					s.runtimeMutation("session.goal.clear", params{"expected": params{"goalId": goal.GoalID, "revision": goal.Revision}}, nil)
				})
			})
		})
		if usage := goalUsage(goal); usage != "" {
			ui.Text(usage).Style(kit.Font(11), st.TextColor(kit.Tertiary))
		}
		if goal.Evidence != nil && goal.Evidence.Summary != "" {
			ui.Text(goal.Evidence.Summary).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.MaxLines(2))
		}
		ui.Show(expanded, func() {
			ui.Column().Style(st.Width(st.Fill), st.Gap(4), st.Padding(4, 0, 0, 0)).Children(func() {
				ui.Text("目标正文").Style(kit.Font(11), st.TextColor(kit.Tertiary))
				ui.Text(goal.Objective).Selectable().Style(kit.Font(12), st.LineHeight(1.5), st.Width(st.Fill))
				if goal.Evidence != nil && goal.Evidence.Summary != "" {
					ui.Text("证据").Style(kit.Font(11), st.TextColor(kit.Tertiary))
					ui.Text(goal.Evidence.Summary).Selectable().Style(kit.Font(12), st.LineHeight(1.5), st.Width(st.Fill), st.TextColor(kit.Secondary))
				}
			})
		})
	})
}

func goalUsage(goal *SessionGoal) string {
	if !goal.UsageKnown {
		return "用量不完整"
	}
	if goal.TokenBudget != nil {
		return fmt.Sprintf("%d / %d tokens", goal.TokensUsed, *goal.TokenBudget)
	}
	return fmt.Sprintf("%d tokens", goal.TokensUsed)
}

func iconButton(icon, label string, disabled bool, run func()) ui.Element {
	return ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).Disabled(disabled).OnClick(run).Style(
		st.Size(24), st.NoShrink(true), st.Radius(6), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Secondary),
		st.Hover(st.TextColor(kit.Text), st.Background(kit.Hover)), st.Disabled(st.Opacity(0.4)), kit.FocusRing, kit.Colors(kit.Quick),
	).Children(func() { kit.Icon(icon, 14) })
}

func (s *Store) todoBar(todos []TodoItem, f *planFollow) {
	completed, at := 0, -1
	var current string
	for i, todo := range todos {
		if todo.Status == "completed" {
			completed++
		}
		if todo.Status == "in_progress" && at < 0 {
			current, at = todo.Content, i
		}
	}
	allCompleted := completed == len(todos)
	summary := "任务进度"
	if allCompleted {
		summary = "任务已完成"
	} else if current != "" {
		summary = current
	}
	key := "todo:"
	for _, todo := range todos {
		key += todo.Content + "\n"
	}
	ui.Column().Style(st.Width(st.Fill), st.Padding(8, 12), st.Gap(4), st.Radius(10), st.Background(kit.Soft)).Children(func() {
		open := s.progressHeading("任务进度", key, allCompleted, func(func() bool) {
			kit.Icon("list-todo", 14).Style(st.TextColor(kit.Secondary))
			ui.Text(summary).Style(kit.Font(12), st.FontWeight(st.Medium), kit.Grow, st.SingleLine(true))
			ui.Text(fmt.Sprintf("%d/%d", completed, len(todos))).Style(kit.Font(11), st.TextColor(kit.Tertiary), kit.Tabular)
		})
		kit.Reveal(open, func() {
			f.list(4, func() {
				bring := f.bring(current)
				for i, todo := range todos {
					row := ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(6), st.PaddingLeft(2))
					if bring {
						follow(row, i, at, len(todos)-1)
					}
					row.Children(func() {
						color := kit.Text
						ui.Row().Style(st.Height(17), st.NoShrink(true), st.Align(st.Center)).Children(func() {
							switch todo.Status {
							case "completed":
								color = kit.Tertiary
								kit.Icon("check", 12).Style(st.TextColor(kit.Green))
							case "in_progress":
								s.runningMark(12, func() bool { return s.state.Get().Busy })
							default:
								kit.Icon("circle", 12).Style(st.TextColor(kit.Tertiary))
							}
						})
						ui.Text(todo.Content).Style(kit.Font(12), st.TextColor(color), kit.Grow, st.MinWidth(0))
					})
				}
			})
		})
	})
}

// progressHeading 是进度条目的标题，点按展开或收起。没完成时默认展开，完成后默认收起，状态变化后恢复默认。
func (s *Store) progressHeading(label, key string, done bool, content func(open func() bool)) func() bool {
	key = fmt.Sprintf("%s\x00%t", key, done)
	open := func() bool { return s.expanded.Has(key) == done }
	ui.ButtonBase().Label(label).Expanded(open).FocusRing(false).OnClick(func() { s.expanded.Toggle(key) }).Style(
		st.Direction(st.Horizontal), st.Width(st.Fill), st.MinWidth(0), st.Align(st.Center), st.Gap(6), st.Radius(5), kit.FocusRing,
	).Children(func() {
		content(open)
		activityChevron(open)
	})
	return open
}

// runningMark 是进行中的标记，没有任务在运行时不转动。
func (s *Store) runningMark(size float32, running func() bool) {
	ui.Show(running, func() { kit.Ring(size-2, 1.5, kit.Accent, kit.Border, 800*time.Millisecond) }, func() {
		kit.Icon("circle", size).Style(st.TextColor(kit.Accent))
	})
}

type planNodeDisplay struct {
	node   PlanNode
	status string
}

type planTaskGroup struct {
	key, title   string
	status       string
	nodes        []planNodeDisplay
	dependencies []string
}

type planDisplay struct {
	tasks    []planTaskGroup
	feedback string
	active   string
	done     int
	total    int
}

func planNodeStatus(node PlanNode, dependency func(string) *PlanNode) string {
	if node.Status == "completed" {
		return "done"
	}
	if node.Approval != nil || node.TaskStatus == "needs_approval" || slices.Contains([]string{"blocked", "failed", "cancelled"}, node.Status) {
		return "blocked"
	}
	if node.Status == "running" {
		return "in_progress"
	}
	for _, key := range node.Dependencies {
		if dep := dependency(key); dep == nil || dep.Status != "completed" {
			return "pending"
		}
	}
	return "ready"
}

// planNodeState 用文字说明步骤的状态。
func planNodeState(node PlanNode, status string) string {
	switch {
	case node.Approval != nil || node.TaskStatus == "needs_approval":
		return "等待验收授权"
	case node.Status == "completed" && node.CompletionBasis == "report":
		return "报告已产出（未独立验证）"
	case node.Status == "completed":
		return "验收已通过"
	case status == "ready":
		return "待执行"
	}
	return firstOf(map[string]string{"running": "执行中", "pending": "等待依赖", "blocked": "受阻", "failed": "失败", "cancelled": "已停止"}[node.Status], node.Status)
}

func planBlockLabel(node PlanNode) string {
	if node.Block != nil {
		switch node.Block.Kind {
		case "review":
			return "独立评审"
		case "report":
			return "只读分析"
		}
	}
	return "实施"
}

func reviewVerdict(node PlanNode) string {
	if len(node.Report) == 0 {
		return ""
	}
	var report struct {
		Review *struct {
			Verdict string `json:"verdict"`
		} `json:"review"`
	}
	if json.Unmarshal(node.Report, &report) != nil || report.Review == nil {
		return ""
	}
	return report.Review.Verdict
}

func presentPlan(plan Plan) planDisplay {
	replacements := map[string]*PlanNode{}
	byKey := map[string]*PlanNode{}
	for i := range plan.Nodes {
		node := &plan.Nodes[i]
		byKey[node.Key] = node
		if node.ReplacesNodeID != "" {
			replacements[node.ReplacesNodeID] = node
		}
	}
	current := make([]PlanNode, 0, len(plan.Nodes))
	for _, node := range plan.Nodes {
		if replacements[node.NodeID] == nil {
			current = append(current, node)
		}
	}
	dependency := func(key string) *PlanNode {
		node := byKey[key]
		for depth := 0; node != nil && depth < len(plan.Nodes); depth++ {
			if next := replacements[node.NodeID]; next != nil {
				node = next
			} else {
				break
			}
		}
		return node
	}
	groups := map[string]*planTaskGroup{}
	var order []string
	for _, node := range current {
		key := node.Key
		title := node.Key
		if node.Block != nil {
			if node.Block.TaskKey != "" {
				key = node.Block.TaskKey
			}
			if node.Block.Title != "" {
				title = node.Block.Title
			}
		}
		group := groups[key]
		if group == nil {
			group = &planTaskGroup{key: key, title: title}
			groups[key] = group
			order = append(order, key)
		}
		group.nodes = append(group.nodes, planNodeDisplay{node: node, status: planNodeStatus(node, dependency)})
	}
	result := planDisplay{total: len(current)}
	for _, key := range order {
		group := groups[key]
		allDone, anyProgress, anyBlocked, anyReady := true, false, false, false
		for _, display := range group.nodes {
			switch display.status {
			case "done":
			case "in_progress":
				allDone, anyProgress = false, true
			case "blocked":
				allDone, anyBlocked = false, true
			case "ready":
				allDone, anyReady = false, true
			default:
				allDone = false
			}
		}
		switch {
		case allDone:
			group.status = "done"
		case anyProgress:
			group.status = "in_progress"
		case anyBlocked:
			group.status = "blocked"
		case anyReady:
			group.status = "ready"
		default:
			group.status = "pending"
		}
		seen := map[string]bool{}
		for _, display := range group.nodes {
			for _, depKey := range display.node.Dependencies {
				dep := dependency(depKey)
				name := depKey
				if dep != nil && dep.Block != nil && dep.Block.TaskKey != "" {
					name = dep.Block.TaskKey
				}
				if name != group.key && !seen[name] {
					seen[name] = true
					group.dependencies = append(group.dependencies, name)
				}
			}
		}
		result.tasks = append(result.tasks, *group)
	}
	for _, node := range current {
		if node.Status == "completed" {
			result.done++
		}
		if result.active == "" && planNodeStatus(node, dependency) == "in_progress" {
			result.active = firstOf(node.Title, node.Key)
		}
	}
	for i := len(plan.Nodes) - 1; i >= 0; i-- {
		node := plan.Nodes[i]
		if reviewVerdict(node) != "needs_changes" {
			continue
		}
		if replacements[node.NodeID] == nil {
			result.feedback = node.Key
			break
		}
		review := dependency(node.Key)
		if review == nil {
			continue
		}
		for _, depKey := range review.Dependencies {
			repair := dependency(depKey)
			if repair != nil && repair.Block != nil && repair.Block.Rework && repair.Status != "completed" {
				result.feedback = node.Key
				break
			}
		}
		if result.feedback != "" {
			break
		}
	}
	return result
}

func (s *Store) planBar(plan Plan, busy bool, f *planFollow) {
	view := presentPlan(plan)
	title := firstOf(strings.TrimSpace(plan.Objective), "执行计划")
	doing := view.active
	if view.feedback != "" {
		doing = "正在返工 " + view.feedback + " 的评审反馈"
	}
	generating := func() bool {
		return s.state.Get().Busy || slices.ContainsFunc(plan.Nodes, func(node PlanNode) bool { return node.TaskStatus == "running" })
	}
	mark := func(status string, size float32) {
		switch status {
		case "done":
			kit.Icon("check", size).Style(st.TextColor(kit.Green))
		case "in_progress":
			s.runningMark(size, generating)
		case "blocked":
			kit.Icon("ban", size).Style(st.TextColor(kit.Red))
		case "ready":
			kit.Icon("circle", size).Style(st.TextColor(kit.Secondary))
		default:
			kit.Icon("circle", size).Style(st.TextColor(kit.Tertiary))
		}
	}
	ui.Column().Style(st.Width(st.Fill), st.Padding(8, 12), st.Radius(10), st.Background(kit.Soft), st.Gap(6)).Children(func() {
		var open func() bool
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6)).Children(func() {
			open = s.progressHeading("执行计划", "plan:"+plan.GraphID, view.total > 0 && view.done == view.total, func(open func() bool) {
				kit.Icon("waypoints", 14).Style(st.TextColor(kit.Accent))
				// 收起后标题改为正在做的步骤。
				label := func() string {
					if !open() && doing != "" {
						return doing
					}
					return title
				}
				ui.Text(label).Style(kit.Font(12), st.FontWeight(st.Medium), kit.Grow, st.SingleLine(true)).Tooltip(label)
				ui.Text(fmt.Sprintf("(%d/%d)", view.done, view.total)).Style(kit.Font(11), st.TextColor(kit.Tertiary), kit.Tabular)
			})
			if plan.Status == "draft" {
				ui.ButtonBase().Label("确认并开始").FocusRing(false).Disabled(func() bool { return busy || s.state.Get().Busy }).OnClick(func() {
					s.runtimeMutation("plan.start", params{"graphId": plan.GraphID, "revision": plan.Revision}, nil)
				}).Style(
					st.Height(24), st.Padding(0, 10), st.Radius(6), st.NoShrink(true), kit.PrimaryFill, kit.Font(12), st.FontWeight(st.Medium),
					st.Pressed(st.Scale(0.96)), st.Disabled(st.Opacity(0.4)), kit.FocusRing, kit.Interactive(kit.Quick),
				).Children(func() { ui.Text("确认并开始") })
			}
		})
		if view.feedback != "" {
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Padding(4, 2)).Children(func() {
				kit.Icon("warning", 12).Style(st.TextColor(kit.Amber))
				ui.Text("评审 "+view.feedback+" 要求返工").Style(kit.Font(11), st.TextColor(kit.Amber))
			})
		}
		kit.Reveal(open, func() {
			f.list(6, func() {
				at := slices.IndexFunc(view.tasks, func(task planTaskGroup) bool { return task.status == "in_progress" })
				bring := at >= 0 && f.bring(view.tasks[at].key)
				for i, task := range view.tasks {
					group := ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(2))
					if bring {
						follow(group, i, at, len(view.tasks)-1)
					}
					group.Children(func() {
						ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.PaddingLeft(2)).Children(func() {
							mark(task.status, 12)
							ui.Text(task.title).Style(kit.Font(12), st.FontWeight(st.Medium), kit.Grow, st.SingleLine(true)).Tooltip(task.title)
							if task.status == "pending" && len(task.dependencies) > 0 {
								ui.Text("先做 "+strings.Join(task.dependencies, ", ")).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.NoShrink(true))
							}
						})
						ui.Row().Style(st.Wrap(true), st.Gap(4), st.PaddingLeft(16)).Children(func() {
							for _, display := range task.nodes {
								planStep(plan, task.title, display, mark)
							}
						})
					})
				}
			})
		})
		for _, approval := range plan.PendingApprovals {
			approval := approval
			ui.Column().Style(st.Width(st.Fill), st.Padding(8, 10), st.Radius(8), st.Background(kit.Raised), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Gap(4)).Children(func() {
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6)).Children(func() {
					kit.Icon("warning", 13).Style(st.TextColor(kit.Amber))
					ui.Text("等待验收授权 · "+approval.Key).Style(kit.Font(12), st.FontWeight(st.Medium), kit.Grow)
					ui.ButtonBase().Label("批准验收").FocusRing(false).Disabled(busy).OnClick(func() {
						s.runtimeMutation("task.approve", params{"taskRunId": approval.TaskRunID, "approvalId": approval.ApprovalID}, nil)
					}).Style(
						st.Height(24), st.Padding(0, 10), st.Radius(6), kit.PrimaryFill, kit.Font(12), st.FontWeight(st.Medium),
						st.Pressed(st.Scale(0.96)), st.Disabled(st.Opacity(0.4)), kit.FocusRing, kit.Interactive(kit.Quick),
					).Children(func() { ui.Text("批准验收") })
				})
				if approval.Reason != "" {
					ui.Text(approval.Reason).Style(kit.Font(11), st.TextColor(kit.Secondary))
				}
				if approval.Command != "" {
					ui.Text(approval.Command).Selectable().Style(kit.Font(11), kit.Mono, st.TextColor(kit.Tertiary), st.Width(st.Fill))
				}
				if approval.Cwd != "" {
					ui.Text("工作目录："+approval.Cwd).Selectable().Style(kit.Font(11), st.TextColor(kit.Secondary), st.Width(st.Fill))
				}
				cli := fmt.Sprintf("biny task approve %s --approval-id %s", approval.TaskRunID, approval.ApprovalID)
				ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
					ui.Text(cli).Selectable().Style(kit.Font(11), kit.Mono, st.TextColor(kit.Tertiary), kit.Grow, st.SingleLine(true))
					ui.ButtonBase().Label("复制 CLI 命令").FocusRing(false).OnClick(func() { ui.Current().WriteClipboard(cli) }).Style(
						st.Height(20), st.Padding(0, 6), st.Radius(5), kit.Font(11), st.TextColor(kit.Secondary), st.Hover(st.Background(kit.Hover)), kit.FocusRing,
					).Children(func() { ui.Text("复制 CLI 命令") })
				})
			})
		}
	})
}

// planStep 是任务里的一个步骤。受阻、失败和没有独立验证的步骤直接写出状态，其余状态悬停可见。
func planStep(plan Plan, task string, display planNodeDisplay, mark func(string, float32)) {
	node, state := display.node, planNodeState(display.node, display.status)
	kind := planBlockLabel(node)
	review := node.Block != nil && node.Block.Kind == "review"
	exhausted := review && display.status == "blocked" && plan.Replans.Used >= plan.Replans.Max
	tip := fmt.Sprintf("%s · %s：%s", task, kind, state)
	if exhausted {
		tip += "，整个计划的调整次数已用完"
	}
	ui.Row().Role(ui.RoleGroup).Label(tip).Tooltip(tip).Style(st.Align(st.Center), st.Gap(3), st.Padding(2, 5), st.Radius(6), st.Background(kit.Raised), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle)).Children(func() {
		if exhausted {
			kit.Icon("warning", 10).Style(st.TextColor(kit.Amber))
		} else {
			mark(display.status, 10)
		}
		ui.Text(firstOf(node.Title, kind)).Style(kit.Font(11), st.TextColor(kit.Secondary), st.NoWrap(true))
		switch {
		case display.status == "blocked":
			ui.Text(state).Style(kit.Font(11), st.TextColor(kit.Red), st.NoWrap(true))
		case node.Status == "completed" && node.CompletionBasis == "report":
			ui.Text("未独立验证").Style(kit.Font(11), st.TextColor(kit.Tertiary), st.NoWrap(true))
		}
		if review && node.ReplacesNodeID != "" {
			ui.Text(fmt.Sprintf("%d/%d", plan.Replans.Used, plan.Replans.Max)).Label("整个计划共用的调整次数").Style(kit.Font(11), st.TextColor(kit.Tertiary), kit.Tabular)
		}
	})
}

var errMutationBusy = errors.New("正在处理上一次操作，请稍候。")

type goalEdit struct {
	project, session, goalID, previous string
	revision                           int
}

func (s *Store) editGoal(goal *SessionGoal) {
	if goal == nil || s.planBusy.Peek() {
		return
	}
	s.goalEdit.Set(&goalEdit{
		project: s.project.Peek(), session: s.session.Peek(), goalID: goal.GoalID,
		previous: goal.Objective, revision: goal.Revision,
	})
	s.goalText.Set(goal.Objective)
	s.goalErr.Set("")
	s.goalSaving.Set(false)
	s.goalOpen.Set(true)
}

func (s *Store) closeGoalEdit() {
	if s.goalSaving.Peek() {
		return
	}
	s.goalOpen.Set(false)
	s.goalEdit.Set(nil)
}

func (s *Store) saveGoalEdit() {
	edit := s.goalEdit.Peek()
	if edit == nil || s.goalSaving.Peek() {
		return
	}
	next := strings.TrimSpace(s.goalText.Peek())
	if next == "" {
		s.goalErr.Set("目标不能为空。")
		return
	}
	if next == strings.TrimSpace(edit.previous) {
		s.closeGoalEdit()
		return
	}
	s.goalSaving.Set(true)
	s.goalErr.Set("")
	s.mutateRuntime("session.goal.set", params{
		"expected":  params{"goalId": edit.goalID, "revision": edit.revision},
		"objective": next,
	}, func(err error) {
		s.goalSaving.Set(false)
		if err != nil {
			if errors.Is(err, errMutationBusy) {
				s.goalErr.Set(err.Error())
				return
			}
			s.goalErr.Set(err.Error())
			return
		}
		s.goalOpen.Set(false)
		s.goalEdit.Set(nil)
	})
}

func (s *Store) goalDialogView() {
	kit.Dialog(s.goalOpen, 520, "编辑目标", nil, func() {
		ui.DynamicOn(s.goalEdit.Get, func(edit *goalEdit) {
			if edit == nil {
				return
			}
			kit.Header("编辑目标", s.closeGoalEdit)
			ui.Column().Style(st.Padding(16), st.Gap(12)).Children(func() {
				area := ui.TextAreaBase(s.goalText).Lines(3, 10).MaxLength(20000).Placeholder("目标正文").Label("编辑目标正文").FocusRing(false)
				area.Style(kit.FieldStyle, st.Width(st.Fill), st.MinHeight(88), st.LineHeight(1.55))
				ui.Current().After(0, func() { area.AutoFocus() })
				kit.ErrorText(s.goalErr)
				kit.Actions(func() {
					kit.GhostButton("取消", s.closeGoalEdit).Disabled(s.goalSaving)
					kit.PrimaryButton("保存目标", s.saveGoalEdit).Busy(s.goalSaving).Disabled(s.goalSaving)
				})
			})
		})
	})
}
