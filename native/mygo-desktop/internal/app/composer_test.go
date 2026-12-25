package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/egoist/mygo/ui"
)

var demoCatalog = map[string]any{
	"tools": []map[string]any{
		{"name": "Bash", "label": "终端", "detail": "在工作区执行命令", "group": "shell"}, {"name": "Read", "label": "读取文件", "detail": "读取工作区文件", "group": "workspace"},
		{"name": "Edit", "label": "编辑文件", "detail": "修改工作区文件", "group": "workspace"}, {"name": "mcp__docs__search", "label": "search", "detail": "搜索文档", "server": "docs"},
	},
	"skills": []map[string]any{{"ref": "project:review", "name": "review", "description": "审查改动", "group": "project"}},
}

func chatting(t *testing.T, change func(*SessionState)) *rig {
	r := newRig(t, 1240, 820)
	r.SetSystemMenus(false)
	r.backend.set("composer.catalog", demoCatalog)
	r.backend.set("mcpSnapshot", map[string]any{"servers": []mcpServer{{Name: "docs", Enabled: true, State: "connected"}, {Name: "坏的", Enabled: true, State: "disconnected", LastError: "连接被拒绝"}, {Name: "关掉的"}}})
	r.ready(sessionOne, sessionTwo)
	r.open("s1", 1, userRow("m1", "开始"))
	r.state("s1", change)
	return r
}

func TestCompletionInsertsCommandsAndReferences(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	r.typeMessage("/rev")
	r.want("/skills:review")
	r.shot("composer-slash")
	r.Key(0, ui.KeyDown)
	r.Key(0, ui.KeyTab)
	r.settle()
	if r.input() != "/skills:review " {
		t.Fatalf("没有插入技能：%q", r.input())
	}
	r.wantNo("没有匹配的命令或技能")
	r.backend.set("referenceSearch", []reference{{Kind: "file", Label: "src/a.ts", URI: fileURI, ProjectID: "p1"}})
	r.Type("@a")
	r.settle()
	r.want("正在查找引用…")
	r.Advance(200 * time.Millisecond)
	r.settle()
	r.want("匹配的文件")
	r.shot("composer-reference")
	r.Key(0, ui.KeyEnter)
	r.settle()
	if r.input() != "/skills:review @a.ts " {
		t.Fatalf("没有插入引用：%q", r.input())
	}
	r.shot("composer-tokens")
	// 一次退格移除整个引用，撤销后仍是引用。
	r.Key(0, ui.KeyBackspace)
	r.settle()
	if r.input() != "/skills:review " {
		t.Fatalf("退格没有移除整个引用：%q", r.input())
	}
	r.Key(ui.Cmd, ui.KeyZ)
	r.settle()
	r.Key(0, ui.KeyEnter)
	r.settle()
	sends := r.backend.named("send")
	if len(sends) != 1 || sends[0].Params["text"] != "/skills:review @[a.ts]("+fileURI+")" {
		t.Fatalf("撤销后发出的引用不对：%q", sends[0].Params["text"])
	}
}

func TestCompletionEscapeKeepsTextAndStaleResultsOut(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	r.backend.holdOp("referenceSearch")
	r.typeMessage("@a")
	r.Advance(200 * time.Millisecond)
	r.settle()
	r.Type("b")
	r.settle()
	r.answer("referenceSearch", 0, []reference{{Kind: "file", Label: "旧结果.ts", URI: fileURI}}, nil)
	r.wantNo("旧结果.ts")
	r.Key(0, ui.KeyEscape)
	r.settle()
	r.wantNo("正在查找引用…")
	if r.input() != "@ab" {
		t.Fatalf("关闭补全改动了文字：%q", r.input())
	}
}

func TestCapabilityMenuWritesSelection(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	r.click("工具与技能")
	r.Advance(time.Second)
	r.settle()
	if !r.Focused("搜索工具与技能") {
		t.Fatal("点击打开后焦点应在搜索框")
	}
	r.shot("composer-tools")
	r.click("终端")
	calls := r.backend.named("setSessionToolSelection")
	if len(calls) != 1 {
		t.Fatalf("没有保存工具选择：%v", calls)
	}
	body, _ := json.Marshal(calls[0].Args[2])
	if want := `{"mcpServers":[],"tools":["Bash"]}`; string(body) != want {
		t.Fatalf("保存内容不对：%s", body)
	}
	r.click("技能")
	r.want("AI 自动选择相关技能")
	r.click("工具")
	r.click("MCP 服务器")
	r.Advance(time.Second)
	r.want("坏的")
	r.wantNo("关掉的")
	r.shot("composer-tools-mcp")
	r.Key(0, ui.KeyEscape)
	r.Advance(time.Second)
	r.wantNo("选择要为此对话启用的 MCP 服务器。")
	// 再次打开时列表仍是展开的，要直接看到服务而不是一直转圈。
	r.click("工具与技能")
	r.Advance(time.Second)
	r.settle()
	r.want("坏的")
	reads := len(r.backend.named("mcpSnapshot"))
	r.state("s1", func(state *SessionState) { state.ResourceRevision = 7 })
	r.settle()
	if got := len(r.backend.named("mcpSnapshot")); got != reads+1 {
		t.Errorf("服务变化后应重新读取一次：%d → %d", reads, got)
	}
}

func TestHoverMenusOpenAndCloseWithDelay(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	button, ok := r.AccessNamed("推理强度 High")
	if !ok {
		t.Fatal("缺少推理强度按钮")
	}
	r.MoveTo(button.Bounds.Center())
	r.Advance(20 * time.Millisecond)
	r.wantNo("选择推理强度")
	r.Advance(80 * time.Millisecond)
	r.want("选择推理强度")
	r.MoveTo(ui.Point{X: 700, Y: 200})
	r.Advance(100 * time.Millisecond)
	r.want("选择推理强度")
	r.Advance(time.Second)
	r.wantNo("选择推理强度")
}

func TestComposerMenusClickPinsAndToggles(t *testing.T) {
	r := chatting(t, func(s *SessionState) {
		s.Usage = &Usage{
			CapacityUnknown: true,
			Used:            "43,600",
			CompactUsed:     "43.6K",
			CacheHitRate:    "0.0%",
		}
	})
	away := ui.Point{X: 700, Y: 200}

	// 工具与技能：悬停展开后点击应固定打开且移入焦点，移开鼠标不收起，再点一次关闭。
	toolsBtn, ok := r.AccessNamed("工具与技能")
	if !ok {
		t.Fatal("缺少工具与技能按钮")
	}
	r.MoveTo(toolsBtn.Bounds.Center())
	r.Advance(120 * time.Millisecond)
	r.want("搜索工具与技能")
	r.ClickAt(toolsBtn.Bounds.Center())
	r.settle()
	r.want("搜索工具与技能")
	if !r.Focused("搜索工具与技能") {
		t.Fatal("悬停展开后点击工具与技能应把焦点移进搜索框")
	}
	r.MoveTo(away)
	r.Advance(500 * time.Millisecond)
	r.want("搜索工具与技能")
	r.ClickAt(toolsBtn.Bounds.Center())
	r.Advance(500 * time.Millisecond)
	r.wantNo("搜索工具与技能")

	// 推理强度：直接点击打开后移开鼠标不收起，再次点击关闭。
	thinkBtn, ok := r.AccessNamed("推理强度 High")
	if !ok {
		t.Fatal("缺少推理强度按钮")
	}
	r.ClickAt(thinkBtn.Bounds.Center())
	r.settle()
	r.want("选择推理强度")
	r.MoveTo(away)
	r.Advance(500 * time.Millisecond)
	r.want("选择推理强度")
	r.ClickAt(thinkBtn.Bounds.Center())
	r.Advance(500 * time.Millisecond)
	r.wantNo("选择推理强度")

	// 上下文占用：点击即可固定打开组成明细，移开鼠标不收起，再次点击关闭。
	usageBtn, ok := r.AccessNamed("模型容量未知，最近请求输入 43,600 tokens")
	if !ok {
		t.Fatal("缺少上下文占用按钮")
	}
	r.ClickAt(usageBtn.Bounds.Center())
	r.settle()
	r.want("平均缓存命中率")
	r.MoveTo(away)
	r.Advance(500 * time.Millisecond)
	r.want("平均缓存命中率")
	r.ClickAt(usageBtn.Bounds.Center())
	r.Advance(500 * time.Millisecond)
	r.wantNo("平均缓存命中率")
}

func TestQueueRowsReorderEditAndSteer(t *testing.T) {
	r := chatting(t, func(s *SessionState) {
		s.Busy, s.RunID = true, "run-1"
		s.Queued = []QueuedMessage{{MessageID: "q1", Text: "第一条"}, {MessageID: "q2", Text: "第二条"}, {MessageID: "q3", Attachments: 2}}
	})
	r.want("[2 个文件]")
	r.shot("composer-queue")
	if err := r.Focus("第二条"); err != nil {
		t.Fatal(err)
	}
	r.Key(ui.Alt, ui.KeyUp)
	r.settle()
	moves := r.backend.named("mutateQueuedMessage")
	if len(moves) != 1 || fmt.Sprintf("%v %v", moves[0].Args[2], moves[0].Args[3]) != "move map[messageId:q2 placeAfter:false targetMessageId:q1]" {
		t.Fatalf("调整顺序的参数不对：%v", moves[0].Args)
	}
	r.click("第一条")
	r.Key(0, ui.KeyEscape)
	r.settle()
	if len(r.backend.named("mutateQueuedMessage")) != 1 || !r.Focused("任务输入") {
		t.Fatal("取消编辑不应保存，焦点应回到输入框")
	}
	r.click("第一条")
	r.Type("改了没保存")
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run-1" })
	r.want("原消息已离开队列，修改未发送。")
}

func TestBackgroundBarReadsLogsAndStops(t *testing.T) {
	started := time.Now().Add(-65 * time.Second)
	r := chatting(t, func(s *SessionState) {
		s.Processes = []Process{{ID: "b1", Command: "pnpm dev", Description: "开发服务器", State: "running", StartedAt: started, URL: "http://127.0.0.1:3000"}}
	})
	r.want("1 个后台任务运行中")
	r.backend.set("readBackgroundProcessOutput", map[string]any{"output": map[string]any{"content": "ready on 3000", "nextOffset": 14}, "process": map[string]any{"state": "running"}})
	r.click("1 个后台任务运行中")
	r.Advance(300 * time.Millisecond)
	r.settle()
	r.want("ready on 3000")
	r.shot("composer-background")
	r.Advance(time.Second)
	r.settle()
	reads := r.backend.named("readBackgroundProcessOutput")
	if len(reads) < 2 || fmt.Sprint(reads[0].Args[3]) != "map[fromEnd:true maxBytes:32768]" || fmt.Sprint(reads[1].Args[3]) != "map[maxBytes:32768 offset:14]" {
		t.Fatalf("读取日志的参数不对：%v", reads)
	}
	r.click("停止 开发服务器")
	if stops := r.backend.named("stopBackgroundProcess"); len(stops) != 1 || stops[0].Args[2] != "b1" {
		t.Fatalf("停止请求不对：%v", stops)
	}
	r.state("s1", func(s *SessionState) {
		s.Processes = []Process{{ID: "b1", Command: "pnpm dev", State: "stopped", StartedAt: started}}
	})
	r.Key(0, ui.KeyEscape)
	r.Advance(time.Second)
	r.click("收起后台任务提示")
	r.wantNo("1 个后台任务已结束")
}

func TestEditingMessageKeepsDraft(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	r.typeMessage("原来的草稿")
	r.click("编辑消息")
	r.settle()
	r.want("编辑消息「开始」 · 发送后重新生成回复")
	if r.input() != "开始" {
		t.Fatalf("没有载入要编辑的消息：%q", r.input())
	}
	r.Key(0, ui.KeyEscape)
	r.settle()
	if r.input() != "原来的草稿" {
		t.Fatalf("取消编辑后草稿丢失：%q", r.input())
	}
}

// 任务运行时也能改已发送的消息，提交后停止当前任务。重新生成仍要等任务结束。
func TestEditDuringRun(t *testing.T) {
	r := chatting(t, func(state *SessionState) { state.Busy, state.RunID = true, "run-1" })
	r.backend.set("run.edit", Receipt{SessionID: "s1"})
	r.wantNo("重新生成此消息的回复")
	r.click("编辑消息")
	r.settle()
	r.want("保存并重新生成")
	r.store.currentComposer().edit.Peek().text.Set("改过的问题")
	r.settle()
	r.Key(0, ui.KeyEnter)
	r.settle()
	if calls := r.backend.named("run.edit"); len(calls) != 1 || calls[0].Params["messageId"] != "m1" {
		t.Fatalf("运行中没有提交编辑：%v", calls)
	}
}

func TestWindowCloseAndPauseBeforeQuit(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	r.store.WindowClosed()
	r.settle()
	if len(r.backend.named("window.closed")) != 1 {
		t.Error("关闭窗口后没有通知后台")
	}
	paused := []bool{}
	done := func(ok bool) { paused = append(paused, ok) }
	r.store.PauseTasks(done)
	r.settle()
	r.backend.set("tasks.pause", errors.New("后台没有响应"))
	r.store.PauseTasks(done)
	r.settle()
	if !slices.Equal(paused, []bool{true, false}) {
		t.Errorf("暂停结果不对：%v", paused)
	}
	r.want("任务没有全部暂停：后台没有响应")

	// 在后台辅助程序的菜单里退出时，同样走应用自己的退出流程。
	r.event(params{"type": "desktop", "method": "quitRequested", "payload": nil})
	if r.quits != 1 {
		t.Errorf("退出请求执行了 %d 次", r.quits)
	}
}

func TestEditUsesBridgeAndRestoresDraft(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	r.backend.set("run.edit", Receipt{SessionID: "s1"})
	r.typeMessage("原草稿")
	r.click("编辑消息")
	r.settle()
	r.store.currentComposer().edit.Peek().text.Set("改过的问题")
	r.settle()
	r.Key(0, ui.KeyEnter)
	r.settle()
	calls := r.backend.named("run.edit")
	if len(calls) != 1 || calls[0].Params["messageId"] != "m1" || calls[0].Params["text"] != "改过的问题" || calls[0].Params["sessionId"] != "s1" || calls[0].Params["requestKey"] == "" {
		t.Fatalf("编辑请求不正确 %v", calls)
	}
	if r.input() != "原草稿" {
		t.Fatalf("提交后草稿丢失 %q", r.input())
	}
}

func TestRestoredDraftUsesWorkspaceNoneSkillDefault(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.SetSystemMenus(false)
	proj := desk.Project{ID: "p1", Name: "示例项目", Path: "/tmp/p1"}
	ws := &desk.Workspace{Project: proj, Sessions: []desk.Session{sessionOne}}
	ws.CapabilityDefaults.Tools = "auto"
	ws.CapabilityDefaults.Skills = "none"
	r.backend.set("composer.catalog", demoCatalog)
	r.backend.set("bootstrap", Bootstrap{
		Bootstrap: desk.Bootstrap{
			Projects:          []desk.Project{proj},
			Workspace:         ws,
			SelectedSessionID: "s1",
		},
		Drafts: map[string]Draft{
			draftKey("p1", "s1"): {Text: "已恢复草稿"},
		},
	})
	r.store.OnPhase(bridge.Ready, nil)
	r.settle()
	c := r.store.composer(draftKey("p1", "s1"))
	got := ui.Untrack(c.skillSelection)
	if got.Mode != "" || len(got.Names) != 0 {
		t.Fatalf("恢复草稿应遵循默认不用技能，得到 %+v", got)
	}
}

func TestSavedDraftMergesUnsureOrderAndPrefillPreserves(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	c := r.store.currentComposer()
	c.draft.reset(draftText{Value: "当前草稿"})
	c.files.Set([]Attachment{{Name: "cur.png", Path: "/tmp/cur.png"}})
	c.rejected.Set([]outgoing{
		{Draft: draftText{Value: "第一条失败"}, Attachments: []Attachment{{Name: "r1.png", Path: "/tmp/r1.png"}}},
		{Draft: draftText{Value: "第二条失败"}},
	})
	c.unsure.Set([]outgoing{
		{Draft: draftText{Value: "不确定消息"}, Attachments: []Attachment{{Name: "u1.png", Path: "/tmp/u1.png"}}},
	})
	saved := c.saved()["draft"].(Draft)
	wantOrder := "第一条失败\n\n第二条失败\n\n可能已发送：\n不确定消息\n\n当前草稿"
	if saved.Text != wantOrder {
		t.Fatalf("合并草稿顺序或内容不对：\ngot:  %q\nwant: %q", saved.Text, wantOrder)
	}
	if len(saved.Attachments) != 3 || saved.Attachments[0].Name != "cur.png" {
		t.Fatalf("当前草稿附件应排在最前：%#v", saved.Attachments)
	}
	c.Prefill("追加提示")
	if got := c.draft.text.Peek(); !strings.Contains(got, "当前草稿") || !strings.Contains(got, "追加提示") {
		t.Fatalf("Prefill 不应覆盖正在写的草稿：%q", got)
	}
}

func TestUploadingAttachmentDoesNotLockTyping(t *testing.T) {
	r := chatting(t, func(*SessionState) {})
	c := r.store.currentComposer()
	c.uploads.Set([]upload{{ID: "u1", Name: "big.png", Path: "/tmp/big.png"}})
	if ui.Untrack(c.locked) {
		t.Fatal("附件上传期间不应锁定输入框")
	}
	if reason := ui.Untrack(c.addBlocked); reason != "" {
		t.Fatalf("附件上传期间不应禁止继续添加文件：%q", reason)
	}
}
