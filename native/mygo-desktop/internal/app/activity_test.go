package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func sendActivity(r *rig, seq int, running bool, phases ...params) {
	r.timeline("s1", 1, seq, params{"reset": seq == 2, "rows": []params{{"key": "m/a0", "turn": "m", "kind": "activity", "activity": params{
		"running": running, "toolCount": 1, "phases": phases,
	}}}})
	r.settle()
}

func TestActivityLiveOutputAndCompletion(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	thought := params{"id": "think", "kind": "thinking", "verb": "已思考", "rest": "1 秒", "summary": "检查文件", "expandable": true, "revision": "r1"}
	tool := params{"id": "cmd", "tool": "Bash", "verb": "执行", "object": "go test", "status": "running", "revision": "v1"}
	phase := params{"id": "cmd", "kind": "running", "live": true, "verb": "执行中", "rest": "1 条命令", "tools": []params{tool}}
	sendActivity(r, 2, true, thought, phase)
	r.want("执行中 1 条命令")
	r.want("检查文件")
	r.wantNo("展开活动")
	r.backend.set("item.detail", params{"id": "cmd", "blocks": []params{{"kind": "command", "running": true, "empty": "等待输出…"}}})
	r.click("执行 go test，进行中")
	r.want("等待输出…")
	tool["revision"] = "v2"
	r.backend.set("item.detail", params{"id": "cmd", "blocks": []params{{"kind": "command", "running": true, "output": "执行第一组"}}})
	sendActivity(r, 3, true, thought, phase)
	r.want("执行第一组")
	tool["status"], tool["revision"], phase["live"], phase["verb"] = "failed", "v3", false, "已执行"
	r.backend.set("item.detail", params{"id": "cmd", "blocks": []params{{"kind": "command", "running": false, "exitCode": 2, "output": "末尾错误", "truncated": true}}})
	sendActivity(r, 4, false, thought, phase)
	r.want("用了 1 个工具")
	r.want("末尾错误")
	r.want("退出码 2")
	r.wantNo("执行第一组")
	r.backend.set("item.output", params{"text": "全部日志\n末尾错误"})
	r.click("复制完整命令输出")
	if got := r.Clipboard(); got != "全部日志\n末尾错误" {
		t.Fatal(got)
	}
	if calls := r.backend.named("item.output"); len(calls) != 1 || calls[0].Params["itemId"] != "cmd" {
		t.Fatal(calls)
	}
	r.click("时间线视图")
	r.wantNo("检查文件")
	r.click("时间线视图")
	r.want("检查文件")
	r.click("收起活动")
	r.wantNo("执行时间线")
	r.store.collapseThinking.Set(false)
	r.settle()
	if calls := r.backend.named("item.detail"); len(calls) != 4 || calls[3].Params["itemId"] != "think" {
		t.Fatal(calls)
	}
	r.store.collapseThinking.Set(true)
	r.settle()
	r.wantNo("执行时间线")
}

func TestActivityPhaseSelectionUsesLastThinkingAndRendersMarkdown(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.store.collapseThinking.Set(false)
	r.backend.set("item.detail", params{"id": "last", "blocks": []params{{"kind": "thinking", "text": "**最终分析**\n\n需要重新读取。"}}})
	sendActivity(r, 2, false, params{"id": "first", "kind": "thinking", "verb": "已思考", "summary": "原始摘要"}, params{"id": "tool", "kind": "exploring", "verb": "已探索", "tools": []params{{"id": "tool", "tool": "Read", "verb": "读取", "object": "demo.go", "status": "success"}}}, params{"id": "last", "kind": "thinking", "verb": "已思考", "rest": "2 秒", "summary": "最终分析", "expandable": true})
	r.want("最终分析")
	r.want("需要重新读取。")
	r.wantNo("**最终分析**")
	r.wantNo("原始摘要")
	r.wantNo("demo.go")
	if calls := r.backend.named("item.detail"); len(calls) != 1 || calls[0].Params["itemId"] != "last" {
		t.Fatal(calls)
	}
	r.click("已探索")
	r.want("demo.go")
	r.wantNo("需要重新读取。")
	r.click("时间线视图")
	r.want("原始摘要")
	r.click("已思考 最终分析")
	r.want("需要重新读取。")
}

func TestActivityImagesAreVisibleWhileCollapsed(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.set("item.images", params{"images": []string{mediaTestImage, "https://example.com/image.png"}})
	r.timeline("s1", 1, 2, params{"rows": []params{{"key": "m/a0", "kind": "activity", "activity": params{"toolCount": 1, "images": []params{{"id": "img", "count": 2, "caption": "结果图片"}}}}}})
	r.settle()
	r.want("结果图片")
	r.want("预览图片 工具结果 1")
	r.wantNo("执行时间线")
	if len(r.opened) != 0 {
		t.Fatal("自动打开了远程图片")
	}
	r.click("打开外部图片")
	if len(r.opened) != 1 || r.opened[0] != "https://example.com/image.png" {
		t.Fatal(r.opened)
	}
}

func TestNarrowActivityBounds(t *testing.T) {
	r := newRig(t, 800, 690)
	r.ready(sessionOne)
	r.open("s1", 1)
	r.store.panels.OpenFiles()
	r.Advance(time.Second)
	sendActivity(r, 2, true, params{"id": "t", "kind": "thinking", "verb": "思考中", "summary": "仍在检查很长的路径和项目下的文件", "live": true})
	group, ok := r.AccessByRole(ui.RoleGroup, "思考与工具调用")
	panel, shown := r.AccessByRole(ui.RoleComplementary, "工作区工具")
	if !ok || !shown || group.Bounds.W <= 0 || group.Bounds.X+group.Bounds.W > panel.Bounds.X {
		t.Fatal(group.Bounds, panel.Bounds)
	}
	r.want("仍在检查")
}

func TestThinkingOnlyTimelineShowsEverySummary(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.store.collapseThinking.Set(false)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{{"key": "m/a0", "kind": "activity", "activity": params{
		"phases": []params{
			{"id": "first", "kind": "thinking", "verb": "已思考", "rest": "1 秒", "summary": "检查编号"},
			{"id": "last", "kind": "thinking", "verb": "已思考", "rest": "2 秒", "summary": "检查结果"},
		},
	}}}})
	r.settle()
	r.want("已思考 1 秒")
	r.want("检查编号")
	r.want("检查结果")
	r.wantNo("时间线视图")
	if calls := r.backend.named("item.detail"); len(calls) != 0 {
		t.Fatal(calls)
	}
	r.click("收起活动")
	r.wantNo("检查编号")
	r.wantNo("检查结果")
}
