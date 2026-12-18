package app

import (
	"errors"
	"testing"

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
	r.want("查看子代理")
	r.click("查看子代理")
	for _, text := range []string{"子代理任务", "已完成", "完成检查", "读取 README.md", "代理间消息", "检查 README"} {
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
	r.click("关闭")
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
	r.want("查看子代理")
	r.click("查看子代理")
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
