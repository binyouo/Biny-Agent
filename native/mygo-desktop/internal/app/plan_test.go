package app

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestPlanGoalTodoBars(t *testing.T) {
	r := newRig(t, 1480, 920)
	revision := json.RawMessage(`7`)
	r.backend.set("planProjection", PlanProjection{
		SessionID: "s1",
		Plans: []Plan{{
			GraphID: "g1", Objective: "完善 MyGo", Status: "draft", Revision: revision,
			Nodes: []PlanNode{
				{NodeID: "n1", Key: "a", Title: "补齐 Git 面板", Status: "running", Block: &PlanBlock{TaskKey: "a", Title: "补齐 Git 面板"}},
				{NodeID: "n2", Key: "b", Title: "验证", Status: "pending", Block: &PlanBlock{TaskKey: "b", Title: "验证"}},
			},
			PendingApprovals: []PlanApproval{{NodeID: "n2", Key: "b", ApprovalID: "ap1", TaskRunID: "t1", Reason: "需要运行测试", Cwd: "/work/server", Command: "go test ./..."}},
		}},
		Todos: []TodoItem{{Content: "接通 Git 提交", Status: "completed"}, {Content: "实现项目预览", Status: "in_progress"}},
		Goal:  &SessionGoal{GoalID: "goal1", Revision: 2, SessionID: "s1", Objective: "让 MyGo 替代 Electron", Status: "active", TokenBudget: intPtr(5000), TokensUsed: 1200, UsageKnown: true},
	})
	r.ready(sessionOne)
	r.open("s1", 1)
	r.store.loadPlan()
	r.settle()
	r.want("进行中的目标")
	r.want("让 MyGo 替代 Electron")
	r.want("1200 / 5000 tokens")
	r.want("实现项目预览")
	r.want("1/2")
	r.want("接通 Git 提交")
	r.want("完善 MyGo")
	r.want("(0/2)")
	r.want("补齐 Git 面板")
	r.want("等待验收授权 · b")
	r.want("工作目录：/work/server")

	r.click("暂停目标")
	lastMutation := func() (string, map[string]any) {
		calls := r.backend.named("runtimeMutation")
		if len(calls) == 0 {
			t.Fatal("没有调用 runtimeMutation")
		}
		args := calls[len(calls)-1].Args
		payload, _ := args[2].(map[string]any)
		return args[1].(string), payload
	}
	if op, payload := lastMutation(); op != "session.goal.pause" || payload["sessionId"] != "s1" {
		t.Fatalf("暂停目标 %s %v", op, payload)
	}
	_, payload := lastMutation()
	expected := payload["expected"].(map[string]any)
	if expected["goalId"] != "goal1" || expected["revision"] != float64(2) {
		t.Fatalf("目标版本 %v", expected)
	}
	r.click("确认并开始")
	op, payload := lastMutation()
	if op != "plan.start" || payload["graphId"] != "g1" || payload["revision"] != float64(7) {
		t.Fatalf("开始计划 %s %v", op, payload)
	}
	r.click("批准验收")
	op, payload = lastMutation()
	if op != "task.approve" || payload["taskRunId"] != "t1" || payload["approvalId"] != "ap1" {
		t.Fatalf("批准验收 %s %v", op, payload)
	}
}

func intPtr(value int) *int { return &value }

func TestPlanGroupingAndFeedback(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.backend.set("planProjection", PlanProjection{
		SessionID: "s1",
		Plans: []Plan{{
			GraphID: "g2", Objective: "分组计划", Status: "running", Revision: json.RawMessage(`8`),
			Nodes: []PlanNode{
				{NodeID: "n1", Key: "a", Title: "实现 A", Status: "running", Block: &PlanBlock{TaskKey: "a", Title: "任务 A", Kind: "implementation"}},
				{NodeID: "n2", Key: "b", Title: "任务 B", Status: "pending", Dependencies: []string{"a"}, Block: &PlanBlock{TaskKey: "b", Title: "任务 B", Kind: "implementation"}},
				{NodeID: "n3", Key: "a:review", Title: "评审 A", Status: "pending", Dependencies: []string{"a"}, Block: &PlanBlock{TaskKey: "a", Title: "任务 A", Kind: "review"}, Report: json.RawMessage(`{"review":{"verdict":"needs_changes"}}`)},
			},
		}},
		Goal: &SessionGoal{GoalID: "goal2", Revision: 1, SessionID: "s1", Objective: "检查分组", Status: "paused", UsageKnown: false},
	})
	r.ready(sessionOne)
	r.open("s1", 1)
	r.store.loadPlan()
	r.settle()
	for _, text := range []string{"任务 A", "实现 A", "评审 A", "任务 B", "先做 a", "评审 a:review 要求返工", "用量不完整"} {
		r.want(text)
	}
}

func showPlan(r *rig, projection PlanProjection) {
	r.t.Helper()
	projection.SessionID = "s1"
	r.backend.set("planProjection", projection)
	r.store.loadPlan()
	r.settle()
}

// 返工安排好之后，修复步骤没有 replacesNodeId，只有 rework 标记。修复完成前要一直说明原因。
func TestPlanReworkAndStates(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.ready(sessionOne)
	r.open("s1", 1)
	plan := Plan{GraphID: "g3", Objective: "登录改造", Status: "running", Nodes: []PlanNode{
		{NodeID: "n1", Key: "a", Title: "实现登录", Status: "completed", CompletionBasis: "verification", Block: &PlanBlock{TaskKey: "a", Title: "登录", Kind: "implementation"}},
		{NodeID: "n2", Key: "a:review", Title: "检查登录", Status: "blocked", Dependencies: []string{"a"}, Block: &PlanBlock{TaskKey: "a", Title: "登录", Kind: "review"}, Report: json.RawMessage(`{"review":{"verdict":"needs_changes"}}`)},
		{NodeID: "n3", Key: "a:repair-1", Title: "修复登录", Status: "running", Block: &PlanBlock{TaskKey: "a", Title: "登录", Kind: "implementation", Rework: true}},
		{NodeID: "n4", Key: "a:review:retry-1", Title: "再次检查", Status: "pending", Dependencies: []string{"a:repair-1"}, ReplacesNodeID: "n2", Block: &PlanBlock{TaskKey: "a", Title: "登录", Kind: "review", Rework: true}},
		{NodeID: "n5", Key: "b", Title: "梳理接口", Status: "completed", CompletionBasis: "report", Block: &PlanBlock{TaskKey: "b", Title: "调研", Kind: "report"}},
		{NodeID: "n6", Key: "c", Title: "迁移数据", Status: "failed", Block: &PlanBlock{TaskKey: "c", Title: "迁移", Kind: "implementation"}},
	}}
	plan.Replans.Used, plan.Replans.Max = 1, 3
	showPlan(r, PlanProjection{Plans: []Plan{plan}})
	r.want("评审 a:review 要求返工", "登录 · 实施：执行中", "登录 · 独立评审：等待依赖", "调研 · 只读分析：报告已产出（未独立验证）", "未独立验证", "迁移 · 实施：失败", "1/3")
	r.shot("plan-rework")
	r.click("执行计划")
	r.Advance(time.Second)
	r.want("正在返工 a:review 的评审反馈")
	r.wantNo("修复登录")
	// 返工还在进行时收起状态要保留，全部完成后恢复默认的收起。
	plan.Nodes[2].Status = "completed"
	showPlan(r, PlanProjection{Plans: []Plan{plan}})
	r.wantNo("要求返工")
	r.wantNo("修复登录")
	plan.Nodes[3].Status, plan.Nodes[5].Status = "completed", "completed"
	showPlan(r, PlanProjection{Plans: []Plan{plan}})
	r.want("(5/5)")
	r.wantNo("修复登录")
	r.click("执行计划")
	r.want("修复登录")
}

func TestFinishedTodosCanBeReopened(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.ready(sessionOne)
	r.open("s1", 1)
	todos := []TodoItem{{Content: "整理需求", Status: "completed"}, {Content: "写测试", Status: "in_progress"}}
	showPlan(r, PlanProjection{Todos: todos})
	r.want("整理需求")
	r.click("任务进度")
	r.Advance(time.Second)
	r.wantNo("整理需求")
	todos[1].Status = "completed"
	showPlan(r, PlanProjection{Todos: todos})
	r.want("任务已完成")
	r.wantNo("整理需求")
	r.click("任务进度")
	r.want("整理需求", "写测试")
}

// 步骤多时列表在卡片里滚动，跟着当前步骤走，翻看时不抢。
func TestLongTodosFollowCurrentStep(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.ready(sessionOne)
	r.open("s1", 1)
	step := func(i int) string { return fmt.Sprintf("第 %d 步", i+1) }
	show := func(current int) {
		todos := make([]TodoItem, 60)
		for i := range todos {
			todos[i] = TodoItem{Content: step(i), Status: "pending"}
			if i < current {
				todos[i].Status = "completed"
			} else if i == current {
				todos[i].Status = "in_progress"
			}
		}
		showPlan(r, PlanProjection{Todos: todos})
		r.Advance(time.Second)
		r.settle()
	}
	inside := func(i int) bool {
		list := r.bounds("会话进度")
		row, ok := r.Find(step(i))
		if !ok {
			t.Fatalf("没有找到%s", step(i))
		}
		return row.Y >= list.Y && row.Y+row.H <= list.Y+list.H+1
	}
	show(40)
	r.shot("todos-follow")
	if !inside(42) || inside(2) || r.bounds("任务进度").Y < r.bounds("会话进度").Y {
		t.Fatal("没有滚到当前步骤")
	}
	show(50)
	if !inside(52) {
		t.Fatal("换步骤后没有跟上")
	}
	list := r.bounds("会话进度")
	r.MoveTo(ui.Point{X: list.X + list.W/2, Y: list.Y + list.H/2})
	r.settle()
	show(5)
	if inside(7) {
		t.Fatal("正在翻看时被滚走了")
	}
}

func TestGoalEditDialog(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.backend.set("planProjection", PlanProjection{
		SessionID: "s1",
		Goal:      &SessionGoal{GoalID: "goal1", Revision: 3, SessionID: "s1", Objective: "旧目标", Status: "active", UsageKnown: true},
	})
	r.ready(sessionOne)
	r.open("s1", 1)
	r.store.loadPlan()
	r.settle()
	r.click("编辑目标")
	r.want("编辑目标")
	r.want("目标正文")
	if err := r.Focus("编辑目标正文"); err != nil {
		t.Fatal(err)
	}
	r.Command("selectAll")
	r.Key(0, ui.KeyBackspace)
	r.settle()
	r.click("保存目标")
	r.want("目标不能为空。")
	r.Focus("编辑目标正文")
	r.Type("新目标")
	r.settle()
	r.click("保存目标")
	calls := r.backend.named("runtimeMutation")
	if len(calls) != 1 {
		t.Fatalf("runtimeMutation 调用 %d 次", len(calls))
	}
	args := calls[0].Args
	if args[1] != "session.goal.set" {
		t.Fatal(args)
	}
	payload := args[2].(map[string]any)
	if payload["objective"] != "新目标" || payload["sessionId"] != "s1" {
		t.Fatal(payload)
	}
	expected := payload["expected"].(map[string]any)
	if expected["goalId"] != "goal1" || expected["revision"] != float64(3) {
		t.Fatal(expected)
	}
	r.wantNo("目标正文")
}

func TestGoalFullDetails(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.backend.set("planProjection", PlanProjection{
		SessionID: "s1",
		Goal: &SessionGoal{GoalID: "goal1", Revision: 1, SessionID: "s1", Objective: "完整目标正文", Status: "active", UsageKnown: true,
			Evidence: &struct {
				Summary string `json:"summary"`
			}{Summary: "这是证据摘要"}},
	})
	r.ready(sessionOne)
	r.open("s1", 1)
	r.store.loadPlan()
	r.settle()
	r.click("查看完整目标")
	r.want("目标正文")
	r.want("证据")
	r.want("这是证据摘要")
}

func TestPlanIgnoresOutdatedReadAndDuplicateActions(t *testing.T) {
	r := started(t)
	r.backend.holdOp("planProjection")
	r.backend.holdOp("runtimeMutation")
	r.open("s1", 1)
	r.store.loadPlan()
	r.settle()
	r.store.loadPlan()
	r.settle()
	current := PlanProjection{SessionID: "s1", Plans: []Plan{{GraphID: "g", Objective: "新计划", Revision: json.RawMessage("1"), Status: "draft", Nodes: []PlanNode{{Key: "step"}}}}}
	r.answer("planProjection", 1, current, nil)
	r.answer("planProjection", 0, PlanProjection{SessionID: "s1"}, nil)
	r.want("新计划")
	r.state("s1", func(state *SessionState) { state.Busy = true })
	_ = r.Click("确认并开始")
	r.settle()
	if len(r.backend.named("runtimeMutation")) != 0 {
		t.Fatal("回合进行中不应启动计划")
	}
	r.state("s1", func(*SessionState) {})
	r.click("确认并开始")
	_ = r.Click("确认并开始")
	r.settle()
	if len(r.backend.named("runtimeMutation")) != 1 {
		t.Fatal("重复启动计划")
	}
}

func TestPlanRefreshCoalescesCurrentSessionEvents(t *testing.T) {
	r := started(t)
	r.open("s1", 1, RowData{Kind: "assistant", Key: "reply", Text: "text"})
	r.store.cancelPlanTimer()
	r.timeline("s1", 1, 2, params{"append": []params{{"key": "reply", "text": "..."}}})
	r.event(params{"type": "plan", "projectId": "p1", "sessionId": "s2"})
	if r.store.planTimer != nil {
		t.Fatal("文本增量和其他会话不应触发计划查询")
	}
	event := params{"type": "plan", "projectId": "p1", "sessionId": "s1"}
	r.event(event)
	timer := r.store.planTimer
	r.event(event)
	if timer == nil || timer != r.store.planTimer {
		t.Fatal("同一会话的连续计划事件应合并查询")
	}
}
