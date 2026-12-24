package app

import (
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
	"github.com/egoist/mygo/ui"
)

func executionRig(t *testing.T) *rig {
	r := newRig(t, 1150, 1150)
	r.ready(desk.Session{ID: "s1", Title: "执行过程", Status: "completed"})
	r.open("s1", 1)
	return r
}

func (r *rig) executionDetail(seq int, blocks ...params) {
	r.t.Helper()
	r.backend.set("item.detail", params{"id": "e", "blocks": blocks})
	r.timeline("s1", 1, seq, params{"rows": []params{{"key": "execution", "turn": "u", "kind": "activity", "activity": params{
		"toolCount": 1, "phases": []params{{"id": "e", "kind": "tools", "tools": []params{
			{"id": "e", "tool": "exec", "verb": "执行", "object": "脚本", "status": "success", "revision": string(rune('a' + seq))},
		}}},
	}}}})
	if seq == 2 {
		r.click("展开活动")
		r.click("执行 脚本")
	}
	r.settle()
}

func TestSearchWithoutResults(t *testing.T) {
	r := executionRig(t)
	r.executionDetail(2, params{"kind": "search", "query": "冷门问题", "provider": "Brave", "running": "正在搜索网页…", "done": false, "results": []params{}})
	r.want("冷门问题", "正在搜索网页…")
	r.wantNo("没有找到搜索结果")
	r.executionDetail(3, params{"kind": "search", "query": "冷门问题", "provider": "Brave", "done": true, "results": []params{}})
	r.want("Brave · 0 条结果", "没有找到搜索结果")
}

// 一次改动涉及很多文件时，标题里放不下的文件收进菜单，仍然能逐个打开。
func TestDiffListsEveryFile(t *testing.T) {
	r := executionRig(t)
	r.backend.set("readWorkspaceFile", map[string]any{"path": "d.go", "content": "package d", "bytes": 9})
	r.executionDetail(2, params{"kind": "diff", "text": "+a", "files": []string{"a.go", "b.go", "src/c.go", "d.go"}, "additions": 1, "deletions": 0})
	r.want("预览 a.go", "预览 b.go")
	r.click("另 2 个文件")
	r.want("src/c.go")
	r.click("d.go")
	r.settle()
	if reads := r.backend.named("readWorkspaceFile"); len(reads) != 1 || !r.store.panels.Showing(panels.Files) {
		t.Fatalf("没有打开选中的文件：%+v", reads)
	}
}

// 定时任务和通知触发的回合没有用户消息，开头写明来源，悬停能看到提示词，也能一次展开全部过程。
func TestAutomatedTurnShowsPromptAndExpandsAll(t *testing.T) {
	r := executionRig(t)
	r.backend.set("item.detail", params{"id": "e", "blocks": []params{{"kind": "text", "title": "输出", "text": "完整输出"}}})
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{
		{"key": "u/auto", "turn": "u", "kind": "label", "text": "定时触发", "tip": "每天早上整理待办"},
		{"key": "u/a0", "turn": "u", "kind": "activity", "activity": params{"toolCount": 1, "header": params{"title": "用了 1 个工具"}, "phases": []params{
			{"id": "e", "kind": "tools", "tools": []params{{"id": "e", "tool": "Bash", "verb": "执行", "object": "go test", "status": "success", "revision": "a"}}},
		}}},
	}})
	r.settle()
	r.want("定时触发")
	r.wantNo("go test")
	source, _ := r.Find("定时触发")
	r.MoveTo(source.Center())
	r.Advance(time.Second)
	r.want("每天早上整理待办")
	r.click("展开全部")
	r.Advance(time.Second)
	r.want("go test", "收起全部")
	r.click("收起全部")
	r.Advance(time.Second)
	r.wantNo("go test")
}

func TestToolsPanelShowsSkillsAndCallDetails(t *testing.T) {
	r := executionRig(t)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{
		{"key": "u/a0", "turn": "u", "kind": "activity", "activity": params{"toolCount": 1, "header": params{"title": "用了 1 个工具"}, "phases": []params{
			{"id": "e", "kind": "tools", "tools": []params{{"id": "call_42", "tool": "Bash", "verb": "执行", "object": "go test", "status": "success", "revision": "a", "time": "2026-12-20T08:05:09Z"}}},
		}}},
		{"key": "u/actions", "turn": "u", "kind": "actions", "actions": params{"messageId": "m", "skills": []string{"review"}}},
	}})
	r.settle()
	// 等工具条滑进窗口再点。
	r.Advance(400 * time.Millisecond)
	r.click("工具")
	r.Advance(time.Second)
	started := time.Date(2026, 12, 20, 8, 5, 9, 0, time.UTC).Local().Format("15:04:05")
	r.want("review", "技能已加载", started+" 开始 · Bash · call_42")
}

func TestScriptDetails(t *testing.T) {
	r := executionRig(t)
	block := params{"kind": "script", "status": "failed", "error": "脚本异常", "saved": "~50 tokens saved",
		"stdout": params{"text": "日志内容"}, "value": params{"text": "42", "language": "json"},
		"calls": []params{
			{"id": "a", "tool": "Read", "status": "failed", "duration": "300ms", "args": params{"text": "demo.go"}, "error": "文件不存在"},
			{"id": "b", "tool": "Bash", "status": "success", "result": params{"text": "package main"}},
		}}
	r.executionDetail(2, params{"kind": "parameters", "fields": []params{{"name": "limit", "value": "100"}}}, block)
	for _, text := range []string{"limit", "100", "~50 tokens saved", "日志内容", "返回值", "42", "脚本异常"} {
		r.want(text)
	}
	r.wantNo("失败")
	r.wantNo("内部调用 Read")
	r.click("2 次工具调用")
	r.wantNo("文件不存在")
	r.wantNo("demo.go")
	r.want("300ms")
	r.click("内部调用 Read")
	r.want("文件不存在")
	r.want("demo.go")
	r.wantNo("package main")
	r.click("内部调用 Bash")
	for _, c := range []struct{ label, value string }{{"复制调用参数", "demo.go"}, {"复制调用结果", "package main"}, {"复制输出", "日志内容"}, {"复制返回值", "42"}, {"复制错误", "脚本异常"}} {
		r.click(c.label)
		if r.Clipboard() != c.value {
			t.Fatalf("%s: %q", c.label, r.Clipboard())
		}
	}
	block["stdout"] = params{"text": "更新日志"}
	r.executionDetail(3, block)
	r.want("更新日志")
	r.wantNo("日志内容")
	r.want("package main")
	r.want("demo.go")
	if err := r.Focus("内部调用 Bash"); err != nil {
		t.Fatal(err)
	}
	r.KeyPress(0, ui.KeyEscape)
	r.settle()
	r.wantNo("package main")
	r.want("demo.go")
	r.click("2 次工具调用")
	r.wantNo("demo.go")
	r.executionDetail(4, params{"kind": "parameters"}, params{"kind": "script", "status": "success", "callCount": 3, "empty": "已完成，无输出"})
	r.want("无参数")
	r.want("已完成，无输出")
	r.click("3 次工具调用")
	r.want("当前记录未保存内部调用详情")
}

func TestExecutionDiffSummary(t *testing.T) {
	r := executionRig(t)
	const diff = "diff --git a/demo.go b/demo.go\n--- a/demo.go\n+++ b/demo.go\n@@ -1 +1 @@\n--- old\n+++ new"
	r.executionDetail(2, params{"kind": "diff", "files": []string{"demo.go"}, "text": diff, "marks": "mmmhda", "additions": 1, "deletions": 1})
	for _, label := range []string{"文件变更", "预览 demo.go", "+1", "−1", "+++ new", "--- old"} {
		r.want(label)
	}
	r.click("复制文件变更")
	if r.Clipboard() != diff {
		t.Fatal("复制的补丁不完整")
	}
	if diffMark("+++ new", "mmmhda", 5) != 'a' || diffMark("--- old", "mmmhda", 4) != 'd' || diffMark("+++ b/demo.go", "mmmhda", 2) != 'm' {
		t.Fatal("行分类错误")
	}
}
