package app

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func TestSubagentTaskDetail(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.backend.set("task.read", map[string]any{
		"revision": "r1",
		"view": map[string]any{
			"title":       "子代理任务",
			"running":     false,
			"statusLabel": "已完成",
			"model":       map[string]any{"provider": "mock", "id": "demo"},
			"attempts":    []any{map[string]any{"id": "att1", "label": "第 1 次 · 已完成"}},
			"rows": []any{
				map[string]any{"key": "a1", "turn": "t", "kind": "assistant", "text": "完成检查", "done": true},
				map[string]any{"key": "a2", "turn": "t", "kind": "activity", "activity": map[string]any{
					"running": false, "toolCount": 1,
					"phases": []any{map[string]any{
						"id": "p1", "kind": "tool", "verb": "读取", "rest": "README.md",
						"tools": []any{map[string]any{"id": "i1", "tool": "Read", "status": "completed", "verb": "读取", "object": "README.md", "duration": "12ms"}},
					}},
				}},
			},
			"messages": []any{map[string]any{"id": "m1", "label": "父代理 → 子代理", "text": "检查 README"}},
		},
	})
	r.ready(sessionOne)
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
	r.settle()
	r.timeline("s1", 1, 1, map[string]any{"reset": true, "rows": []map[string]any{{
		"key": "task1", "kind": "task", "turn": "t1",
		"task": map[string]any{"id": "tool1", "taskRunId": "tr1", "title": "子代理任务", "name": "worker", "status": "running", "statusLabel": "运行中"},
	}}})
	r.settle()
	r.wantNo("检查 README")
	r.click("父子代理消息 · 1")
	r.click("展开活动")
	for _, text := range []string{"子代理任务", "已完成", "完成检查", "读取 README.md", "父子代理消息", "检查 README"} {
		r.want(text)
	}
	calls := r.backend.named("task.read")
	if len(calls) != 1 {
		t.Fatalf("task.read 调用次数 %d", len(calls))
	}
	r.backend.set("item.detail", map[string]any{"id": "i1", "blocks": []map[string]any{{"kind": "file", "path": "README.md", "text": "只在子代理中可见"}}})
	r.click("读取 README.md")
	r.want("只在子代理中可见")
	if got := r.backend.named("item.detail"); len(got) != 1 || got[0].Params["task"] != "tr1" || got[0].Params["itemId"] != "i1" {
		t.Fatal(got)
	}
	params := calls[0].Params
	if params["projectId"] != "p1" || params["sessionId"] != "s1" || params["taskRunId"] != "tr1" || params["name"] != "worker" {
		t.Fatalf("task.read 参数 %v", params)
	}
	r.click("子代理任务 · 已完成")
	r.wantNo("完成检查")
}

func openTaskRow(t *testing.T, r *rig) {
	t.Helper()
	r.ready(sessionOne)
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
	r.settle()
	r.timeline("s1", 1, 1, map[string]any{"reset": true, "rows": []map[string]any{{
		"key": "task1", "kind": "task", "turn": "t1",
		"task": map[string]any{"id": "tool1", "taskRunId": "tr1", "title": "子代理任务", "name": "worker", "status": "running", "statusLabel": "运行中"},
	}}})
	r.settle()
}

func TestSubagentRetryAfterError(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.backend.set("task.read", errors.New("读取失败"))
	openTaskRow(t, r)
	r.want("读取失败")
	r.want("重新读取")
	r.backend.set("task.read", map[string]any{
		"revision": "r1",
		"view":     map[string]any{"title": "子代理任务", "statusLabel": "已完成", "rows": []any{map[string]any{"key": "a1", "turn": "t", "kind": "assistant", "text": "重试成功", "done": true}}},
	})
	r.click("重新读取")
	r.want("重试成功")
}

func TestSubagentAttemptSwitchClearsOldRows(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.backend.set("task.read", map[string]any{
		"revision": "r1",
		"view": map[string]any{
			"title": "子代理任务", "statusLabel": "已完成", "attemptId": "att1",
			"attempts": []any{map[string]any{"id": "att1", "label": "第 1 次 · 已完成"}, map[string]any{"id": "att2", "label": "第 2 次 · 已完成"}},
			"rows":     []any{map[string]any{"key": "a1", "turn": "t", "kind": "assistant", "text": "第一次内容", "done": true}},
		},
	})
	openTaskRow(t, r)
	r.want("第一次内容")
	r.backend.holdOp("task.read")
	r.click("选择子代理执行记录：当前执行")
	r.click("第 2 次 · 已完成")
	r.wantNo("第一次内容")
	r.answer("task.read", 1, map[string]any{
		"revision": "r2",
		"view": map[string]any{
			"title": "子代理任务", "statusLabel": "已完成", "attemptId": "att2",
			"attempts": []any{map[string]any{"id": "att1", "label": "第 1 次 · 已完成"}, map[string]any{"id": "att2", "label": "第 2 次 · 已完成"}},
			"rows":     []any{map[string]any{"key": "a2", "turn": "t", "kind": "assistant", "text": "第二次内容", "done": true}},
		},
	}, nil)
	r.want("第二次内容")
}

func TestSubagentFollowCurrentAndIgnoreLateAttempt(t *testing.T) {
	r := newRig(t, 1180, 900)
	r.backend.holdOp("task.read")
	openTaskRow(t, r)
	view := func(id, text string, running bool) params {
		return params{"revision": id, "view": params{"title": "核对记录", "statusLabel": "执行中", "attemptId": id, "running": running, "attempts": []params{{"id": "old", "label": "第 1 次 · 失败"}, {"id": "new", "label": "第 2 次 · 执行中"}}, "rows": []params{{"kind": "assistant", "key": "answer", "text": text}}}}
	}
	r.answer("task.read", 0, view("old", "初次执行", true), nil)
	r.Advance(1100 * time.Millisecond)
	r.settle()
	calls := r.backend.named("task.read")
	if len(calls) != 2 || calls[1].Params["attemptId"] != nil || calls[1].Params["revision"] != "old" {
		t.Fatalf("没有跟随当前尝试 %+v", calls)
	}
	r.answer("task.read", 1, view("new", "最新内容", true), nil)
	r.wantNo("初次执行")
	r.want("最新内容")
	r.click("选择子代理执行记录：当前执行")
	r.click("第 1 次 · 失败")
	r.wantNo("最新内容")
	r.click("选择子代理执行记录：第 1 次 · 失败")
	r.click("当前执行")
	r.answer("task.read", 3, view("new", "已经返回", false), nil)
	r.answer("task.read", 2, view("old", "过时回答", false), nil)
	r.want("已经返回")
	r.wantNo("过时回答")
	r.Advance(3 * time.Second)
	r.settle()
	if calls := r.backend.named("task.read"); len(calls) != 4 || calls[2].Params["attemptId"] != "old" || calls[3].Params["attemptId"] != nil {
		t.Fatal("过期轮询仍在运行", len(calls))
	}
}

func TestSubagentNestedExecution(t *testing.T) {
	r := newRig(t, 1180, 940)
	r.backend.holdOp("task.read")
	openTaskRow(t, r)
	nested := func(id string) params {
		return params{"key": "nested", "kind": "task", "task": params{"taskRunId": id, "title": "核对文档", "name": "复核助手", "status": "completed", "statusLabel": "已完成"}}
	}
	r.answer("task.read", 0, params{"view": params{"title": "父任务", "statusLabel": "已完成", "rows": []params{nested("tr2")}}}, nil)
	r.settle()
	if c := r.backend.named("task.read"); len(c) != 2 || c[1].Params["taskRunId"] != "tr2" {
		t.Fatal(c)
	}
	r.answer("task.read", 1, params{"view": params{"title": "核对文档", "status": "failed", "statusLabel": "失败", "failure": "文件已移动", "rows": []params{nested("tr1")}, "messages": []params{{"id": "m", "label": "父代理 → 子代理", "text": "核对 **版本编号**"}}}}, nil)
	r.want("文件已移动")
	r.want("已在上层显示此子代理")
	r.wantNo("版本编号")
	r.click("父子代理消息 · 1")
	r.want("版本编号")
	r.wantNo("**版本编号**")
	r.click("核对文档 · 失败")
	r.wantNo("文件已移动")
	r.want("父任务")
	if got := len(r.backend.named("task.read")); got != 2 {
		t.Fatalf("递归读取 %d", got)
	}
}

func TestSubagentScrollAndResume(t *testing.T) {
	r := newRig(t, 1180, 960)
	rows := []params{}
	for i := range 32 {
		rows = append(rows, params{"key": fmt.Sprint(i), "kind": "assistant", "text": fmt.Sprintf("执行步骤 %02d", i)})
	}
	r.backend.set("task.read", params{"revision": "1", "view": params{"title": "长记录", "statusLabel": "执行中", "running": true, "rows": rows}})
	openTaskRow(t, r)
	r.Advance(250 * time.Millisecond)
	r.wantNo("回到最新")
	body, ok := r.AccessByRole(ui.RoleGroup, "子代理执行正文")
	if !ok || body.Bounds.H > 577 {
		t.Fatal("执行正文没有限制高度", body.Bounds)
	}
	r.Scroll(ui.Point{X: body.Bounds.X + 120, Y: body.Bounds.Y + 140}, 0, -340)
	r.Advance(300 * time.Millisecond)
	r.want("回到最新")
	rows = append(rows, params{"key": "tail", "kind": "assistant", "text": "最新结论"})
	r.backend.set("task.read", params{"revision": "2", "view": params{"title": "长记录", "statusLabel": "已完成", "rows": rows}})
	r.Advance(1200 * time.Millisecond)
	r.settle()
	r.want("回到最新")
	r.click("回到最新")
	r.Advance(300 * time.Millisecond)
	r.wantNo("回到最新")
	r.want("最新结论")
}

func TestSubagentCollapsedSummaryAndReopen(t *testing.T) {
	r := newRig(t, 1180, 900)
	r.backend.holdOp("task.read")
	openTaskRow(t, r)
	view := func(text string, running bool) params {
		v := params{"title": "读取文件", "attemptId": "a", "statusLabel": "执行中", "running": running}
		if text != "" {
			v["rows"] = []params{{"kind": "assistant", "key": "a", "text": text}}
		}
		return params{"view": v}
	}
	r.answer("task.read", 0, view("开始核对", true), nil)
	r.click("读取文件 · 执行中")
	r.wantNo("开始核对")
	if calls := r.backend.named("task.read"); len(calls) != 2 || calls[1].Params["summary"] != true {
		t.Fatal(calls)
	}
	r.answer("task.read", 1, view("", true), nil)
	r.Advance(1200 * time.Millisecond)
	r.settle()
	if len(r.backend.named("task.read")) != 2 {
		t.Fatal("折叠后仍按展开频率轮询")
	}
	r.Advance(1500 * time.Millisecond)
	r.settle()
	r.click("读取文件 · 执行中")
	if calls := r.backend.named("task.read"); len(calls) != 4 || calls[2].Params["summary"] != true || calls[3].Params["summary"] != nil {
		t.Fatal(calls)
	}
	r.answer("task.read", 3, view("核对完成", false), nil)
	r.answer("task.read", 2, view("", true), nil)
	r.want("核对完成")
	r.Advance(3 * time.Second)
	r.settle()
	if len(r.backend.named("task.read")) != 4 {
		t.Fatal("过期摘要重新启动了轮询")
	}
}

func TestSubagentIndependentCardsAndDeferredHistory(t *testing.T) {
	r := newRig(t, 1180, 1100)
	r.backend.holdOp("task.read")
	r.ready(sessionOne)
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
	r.settle()
	card := func(key string, task params) params {
		return params{"kind": "task", "key": key, "turn": "t", "task": task}
	}
	r.timeline("s1", 1, 1, params{"reset": true, "rows": []params{
		card("old", params{"title": "旧消息", "recorded": "**已保存的结论**"}),
		card("waiting", params{"title": "等待授权", "taskRunId": "pending", "deferred": true}),
		card("a", params{"title": "检查前端", "taskRunId": "a"}),
		card("b", params{"title": "检查后端", "taskRunId": "b"}),
	}})
	r.settle()
	r.want("已保存的结论")
	r.wantNo("**已保存的结论**")
	r.want("等待子代理启动")
	calls := r.backend.named("task.read")
	if len(calls) != 2 {
		t.Fatal(calls)
	}
	for i := len(calls) - 1; i >= 0; i-- {
		id := calls[i].Params["taskRunId"].(string)
		r.answer("task.read", i, params{"view": params{"statusLabel": "已完成", "rows": []params{{"kind": "assistant", "key": "same", "text": "核对结果" + id}}}}, nil)
	}
	r.want("核对结果a")
	r.want("核对结果b")
	r.click("检查前端 · 已完成")
	r.wantNo("核对结果a")
	r.want("核对结果b")
}

func TestSubagentBulkStateBeforeFirstRead(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.holdOp("task.read")
	apply := func(version int, id string) {
		r.timeline("s1", 1, version, params{"reset": true, "rows": []params{
			{"key": "m/user", "turn": "m", "kind": "user", "user": params{"text": "检查界面", "messageId": "m"}},
			{"key": "m/task", "turn": "m", "kind": "task", "task": params{"id": "a", "title": "核对", "taskRunId": id, "statusLabel": "执行中"}},
		}})
		r.settle()
	}
	apply(2, "")
	r.click("展开全部")
	r.click("收起全部")
	apply(3, "first")
	if calls := r.backend.named("task.read"); len(calls) != 1 || calls[0].Params["summary"] != true {
		t.Fatalf("折叠的任务只能读取摘要：%v", calls)
	}
	r.click("核对 · 执行中")
	apply(4, "second")
	if calls := r.backend.named("task.read"); len(calls) != 3 || calls[2].Params["summary"] != nil || calls[2].Params["taskRunId"] != "second" {
		t.Fatalf("手动展开后新尝试应直接读取正文：%v", calls)
	}
}
