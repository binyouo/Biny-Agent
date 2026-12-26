package app

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/egoist/mygo/ui"
)

func activityRow(running bool, title, detail string, phases ...params) params {
	header := params{"title": title, "detail": detail, "live": running}
	for _, phase := range phases {
		if phase["waiting"] == true {
			header["waiting"] = true
		}
	}
	return params{"key": "m/a0", "turn": "m", "kind": "activity", "activity": params{"running": running, "toolCount": len(phases), "phases": phases, "header": header}}
}

func toolPhase(id, tool, verb, object, status string, extra params) params {
	call := params{"id": id, "tool": tool, "verb": verb, "object": object, "status": status, "revision": status}
	for key, value := range extra {
		call[key] = value
	}
	return params{"id": id, "kind": "running", "tools": []params{call}}
}

func (r *rig) showActivity(seq int, row params) {
	r.timeline("s1", 1, seq, params{"reset": seq == 2, "rows": []params{{"key": "m/u", "turn": "m", "kind": "user", "user": params{"text": "切换模型后草稿会丢，修一下", "messageId": "m"}}, row}})
	r.settle()
	r.Advance(600 * time.Millisecond)
}

func TestLiveStepFoldsWhenNextStarts(t *testing.T) {
	r := newRig(t, 1180, 820)
	r.ready(sessionOne)
	r.open("s1", 1)
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "r" })
	r.backend.set("item.detail", params{"id": "x", "blocks": []params{{"kind": "command", "command": "go test ./...", "running": true, "output": "ok  internal/kit"}}})
	thought := params{"id": "t", "kind": "thinking", "rest": "2 秒", "preview": "先看草稿按什么取。\n\n再看切换模型时换了哪个键。"}
	r.showActivity(2, activityRow(true, "执行中", "1 条命令", thought, toolPhase("a", "Bash", "正在运行", "go test", "running", nil)))
	r.want("ok  internal/kit", "先看草稿按什么取")
	r.wantNo("再看切换模型时换了哪个键")
	r.shot("chat-live")
	// 下一步开始后，上一步的输出收成一行。
	r.showActivity(3, activityRow(true, "探索中", "1 个文件", thought, toolPhase("a", "Bash", "运行", "go test", "success", nil), toolPhase("b", "Read", "正在读取", "composer.go", "running", nil)))
	r.wantNo("ok  internal/kit")
	r.want("正在读取")
	// 收起的思考点开后显示全文。
	r.click("已思考")
	r.Advance(600 * time.Millisecond)
	r.want("再看切换模型时换了哪个键")
}

func TestFailedStepStaysOpenUntilRetryPasses(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.backend.set("item.detail", params{"id": "x", "blocks": []params{{"kind": "command", "exitCode": 1, "output": "FAIL TestDraft"}}})
	failed := toolPhase("a", "Bash", "运行", "go test", "failed", nil)
	r.showActivity(2, activityRow(true, "修改中", "1 个文件", failed, toolPhase("b", "Read", "正在读取", "composer.go", "running", nil)))
	r.want("FAIL TestDraft")
	r.shot("chat-failed")
	r.showActivity(3, activityRow(true, "探索中", "1 个文件", failed, toolPhase("c", "Bash", "运行", "go test", "success", nil), toolPhase("d", "Read", "正在读取", "store.go", "running", nil)))
	r.wantNo("FAIL TestDraft")
}

func TestEarlierLiveStepsFold(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	phases := func(status string) []params {
		var out []params
		for i := range 9 {
			out = append(out, toolPhase(fmt.Sprint("s", i), "Read", "读取", fmt.Sprintf("file%d.go", i), "success", nil))
		}
		return append(out, toolPhase("last", "Read", "正在读取", "last.go", status, nil))
	}
	r.showActivity(2, activityRow(true, "探索中", "10 个文件", phases("running")...))
	r.want("前面还有 6 步", "file8.go", "last.go")
	r.wantNo("file5.go")
	r.shot("chat-long")
	r.click("前面还有 6 步")
	r.Advance(600 * time.Millisecond)
	r.want("file0.go")
	r.wantNo("前面还有")

	// 仍在进行的较早步骤不收起。
	mixed := phases("running")
	mixed[2] = toolPhase("s2", "Read", "正在读取", "file2.go", "running", nil)
	d := RowData{Live: true}
	for i := range mixed {
		d.Items = append(d.Items, ActivityItem{ID: fmt.Sprint(i), Running: i == 2 || i == 9})
	}
	if got := earlierSteps(d); got != 2 {
		t.Fatalf("应当只收起前 2 步，实际 %d", got)
	}
}

func TestApprovalSitsInsideItsStep(t *testing.T) {
	r := newRig(t, 1180, 820)
	r.ready(sessionOne)
	r.open("s1", 1)
	ask := func(status string, resolved bool) params {
		phase := toolPhase("push", "Bash", "运行", "git push", status, params{"permissions": []params{{
			"requestId": "p1", "title": "推送到远端", "tool": "Bash", "command": "git push origin fix/draft", "canRemember": true, "rememberScope": "git push", "resolved": resolved, "approved": resolved, "action": "allow_once",
		}}})
		if !resolved {
			phase["waiting"] = true
		}
		return phase
	}
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "r" })
	before := toolPhase("read", "Read", "读取", "composer.go", "success", nil)
	after := toolPhase("next", "Read", "正在读取", "store.go", "running", nil)
	r.showActivity(2, activityRow(true, "等待你批准", "", before, ask("waiting", false)))
	r.want("Biny 想要", "推送到远端", "等你同意", "允许一次")
	r.shot("chat-approval")
	r.click("允许一次")
	if calls := r.backend.named("permission.resolve"); len(calls) != 1 || calls[0].Params["decision"] != "once" {
		t.Fatal(calls)
	}
	r.showActivity(3, activityRow(true, "探索中", "1 个文件", before, ask("success", true), after))
	r.wantNo("Biny 想要")
	r.want("已允许一次")
	receipt, _ := r.Find("已允许一次")
	next, _ := r.Find("store.go")
	if receipt.Y >= next.Y {
		t.Fatalf("回执应当留在它那一步下面：%v %v", receipt, next)
	}
}

// 步骤多到换成可滚动的列表时，等待同意的卡片不能落在画面外。
func TestApprovalStaysVisibleInLongTimeline(t *testing.T) {
	r := newRig(t, 1180, 820)
	r.ready(sessionOne)
	r.open("s1", 1)
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "r" })
	// 较早的失败一直没有解决，后面的步骤都不收起。
	phases := []params{toolPhase("s0", "WebFetch", "读取", "page0", "failed", nil)}
	for i := range 39 {
		phases = append(phases, toolPhase(fmt.Sprint("s", i+1), "Read", "读取", fmt.Sprintf("file%d.go", i+1), "success", nil))
	}
	push := toolPhase("push", "Bash", "运行", "git push", "waiting", params{"permissions": []params{{"requestId": "p1", "title": "推送到远端", "tool": "Bash", "command": "git push"}}})
	push["waiting"] = true
	r.showActivity(2, activityRow(true, "等待你批准", "", append(phases, push)...))
	if n := r.countText("推送到远端"); n != 1 {
		t.Fatalf("授权卡片应当只出现一次，实际 %d 处", n)
	}
	r.click("允许一次")
	if calls := r.backend.named("permission.resolve"); len(calls) != 1 || calls[0].Params["decision"] != "once" {
		t.Fatal(calls)
	}
}

func TestChangedFilesGroup(t *testing.T) {
	r := newRig(t, 1180, 820)
	r.ready(sessionOne)
	r.open("s1", 1)
	var files []params
	for i := range 6 {
		files = append(files, params{"path": fmt.Sprintf("app/file%d.go", i), "description": "更新文件", "add": 3, "del": i})
	}
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{
		{"key": "m/t", "turn": "m", "kind": "assistant", "text": "切换模型后草稿会留着了。", "done": true},
		{"key": "m/files", "turn": "m", "kind": "files", "files": files},
	}})
	r.settle()
	r.want("6 个文件已更改", "+18", "−15", "file3.go", "查看全部 6 个文件")
	r.wantNo("file4.go")
	r.shot("chat-files")
	r.click("收起改动文件")
	r.Advance(600 * time.Millisecond)
	r.wantNo("file3.go")
	r.click("展开改动文件")
	r.Advance(600 * time.Millisecond)
	r.click("预览 app/file0.go")
}

func TestFavoriteModels(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	open := func() {
		r.click("演示模型 A")
		r.Advance(600 * time.Millisecond)
	}
	open()
	r.wantNo("取消收藏")
	r.click("收藏 演示模型 B")
	r.Advance(600 * time.Millisecond)
	if got := r.store.prefs.Get(favoriteModelsPref); got != "mock/b" {
		t.Fatalf("收藏没有保存：%q", got)
	}
	if len(r.backend.named("switchModel")) != 0 {
		t.Fatal("收藏不应切换模型")
	}
	if n := r.countText("演示模型 B"); n != 2 {
		t.Fatalf("收藏的模型应同时出现在收藏和原分组，实际 %d 处", n)
	}
	if item, ok := r.Find("演示模型 B"); ok {
		r.MoveTo(item.Center())
	}
	r.shot("composer-models")
	// 停在模型上会出现说明气泡，Esc 会先关气泡，所以先移开鼠标。
	r.MoveTo(ui.Point{X: 1, Y: 1})
	r.Advance(600 * time.Millisecond)
	r.Key(0, ui.KeyEscape)
	r.Advance(time.Second)
	button, _ := r.AccessNamed("推理强度 高")
	center := button.Bounds.Center()
	r.MoveTo(ui.Point{X: center.X - 4, Y: center.Y})
	r.MoveTo(center)
	r.Advance(100 * time.Millisecond)
	r.Advance(600 * time.Millisecond)
	r.want("深度推理，适合复杂任务")
	r.shot("composer-thinking")
}

func TestFastSwitchLivesInThinkingCard(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	workspace := r.store.workspace.Peek()
	models := append([]desk.Model(nil), workspace.PickerModels...)
	if len(models) == 0 {
		models = append(models, workspace.Models...)
	}
	for i := range models {
		models[i].Capabilities.ServiceTiers = []string{"priority"}
	}
	workspace.PickerModels = models
	r.store.workspace.Set(workspace)
	r.settle()
	r.click("推理强度 高")
	r.Advance(600 * time.Millisecond)
	r.click("快速")
	r.want("推理强度 高，快速")
	r.shot("composer-fast")
}

// 列表停在末尾时展开内容，点击的那一行留在鼠标下面，不跟着末尾滚走。
func TestExpandingKeepsClickedLineInPlace(t *testing.T) {
	// 窄窗口里展开标题就会超出底部，高窗口里要到展开输出时才超出。
	for _, height := range []float32{440, 560, 700} {
		r := newRig(t, 1180, height)
		r.ready(sessionOne)
		r.open("s1", 1)
		r.backend.set("item.detail", params{"id": "x", "blocks": []params{{"kind": "command", "command": "go test ./...", "output": strings.Repeat("ok  internal/kit\n", 12)}}})
		var phases []params
		for i := range 6 {
			phases = append(phases, toolPhase(fmt.Sprint("s", i), "Bash", "运行", fmt.Sprintf("go test %d", i), "success", nil))
		}
		r.showActivity(2, activityRow(false, "用了 6 个工具", "", phases...))
		for _, label := range []string{"用了 6 个工具", "go test 0"} {
			before, ok := r.Find(label)
			if !ok {
				t.Fatalf("缺少「%s」", label)
			}
			r.ClickAt(before.Center())
			r.settle()
			r.Advance(time.Second)
			if after, ok := r.Find(label); !ok || after.Y < before.Y-1 || after.Y > before.Y+1 {
				t.Errorf("窗口高 %v：展开「%s」后从 %v 移到 %v", height, label, before.Y, after.Y)
			}
		}
		r.want("ok  internal/kit")
	}
}
