package app

import (
	"encoding/json"
	"testing"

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
			PendingApprovals: []PlanApproval{{NodeID: "n2", Key: "b", ApprovalID: "ap1", TaskRunID: "t1", Reason: "需要运行测试", Command: "go test ./..."}},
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
	if expected, _ := lastMutation(); true {
		_ = expected
	}
	calls := r.backend.named("runtimeMutation")
	payload := calls[len(calls)-1].Args[2].(map[string]any)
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
