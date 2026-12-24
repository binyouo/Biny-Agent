package app

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// answer 答复第 index 次被测试扣住的请求。
func (r *rig) answer(op string, index int, value any, err error) {
	r.t.Helper()
	calls := r.backend.named(op)
	if index >= len(calls) {
		r.t.Fatalf("没有第 %d 次 %s 请求", index+1, op)
	}
	calls[index].reply <- response{value: value, err: err}
	r.settle()
}

func (r *rig) typeMessage(text string) {
	r.t.Helper()
	if err := r.Click("任务输入"); err != nil {
		r.t.Fatal(err)
	}
	r.Type(text)
	r.settle()
}

func (r *rig) input() string {
	r.t.Helper()
	field, ok := r.AccessByRole(ui.RoleTextField, "任务输入")
	if !ok {
		r.t.Fatal("找不到输入框")
	}
	return field.Value
}

func (r *rig) countText(text string) int {
	count := 0
	for _, shown := range r.Texts() {
		if shown == text {
			count++
		}
	}
	return count
}

func started(t *testing.T) *rig {
	r := newRig(t, 1000, 720)
	r.ready(desk.Session{ID: "s1", Title: "会话一", Status: "completed"}, desk.Session{ID: "s2", Title: "会话二", Status: "completed"})
	return r
}

func userRow(id, text string) RowData {
	return RowData{Key: id + "/user", Kind: "user", Turn: id, MessageID: id, Text: text}
}

func TestSendShowsOneMessageWhenEventArrivesBeforeReceipt(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.backend.holdOp("send")
	r.typeMessage("只发一次")
	r.Key(0, ui.KeyEnter)
	r.Key(0, ui.KeyEnter)
	_ = r.Click("发送消息")
	r.settle()
	sends := r.backend.named("send")
	if len(sends) != 1 {
		t.Fatalf("重复触发发出了 %d 次请求", len(sends))
	}
	if r.input() != "" || r.countText("只发一次") != 1 {
		t.Fatalf("发出后应清空输入并显示一条消息：%q", r.Texts())
	}
	id := sends[0].Params["messageId"].(string)
	r.timeline("s1", 1, 2, map[string]any{"rows": []RowData{userRow(id, "只发一次"), {Key: id + "/t0", Kind: "assistant", Turn: id, Text: "收到"}}})
	r.answer("send", 0, Receipt{SessionID: "s1"}, nil)
	if r.countText("只发一次") != 1 {
		t.Fatalf("回执之后出现了重复消息：%q", r.Texts())
	}
	r.want("收到")
}

func TestLostReceiptIsVerifiedInsteadOfResent(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.backend.holdOp("send")
	r.backend.holdOp("send.verify")
	r.typeMessage("回执会丢")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.answer("send", 0, nil, bridge.ErrDisconnected)
	r.want("正在核对 1 条消息是否已送达…")
	if r.input() != "" {
		t.Fatal("结果未知时不能把内容放回输入框")
	}
	r.answer("send.verify", 0, nil, bridge.ErrDisconnected)
	r.want("1 条消息不确定是否已送达，核对前不会重发")
	r.click("核对是否已送达")
	r.answer("send.verify", 1, map[string]any{"state": "accepted", "sessionId": "s1"}, nil)
	r.wantNo("不确定是否已送达，核对前不会重发")
	if len(r.backend.named("send")) != 1 {
		t.Fatal("核对期间重发了消息")
	}

	r.typeMessage("后台没收到")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.answer("send", 1, nil, bridge.ErrDisconnected)
	r.typeMessage("新写的内容")
	r.answer("send.verify", 2, map[string]any{"state": "missing"}, nil)
	r.want("1 条未发送消息")
	if r.input() != "新写的内容" {
		t.Fatalf("失败消息覆盖了新输入：%q", r.input())
	}
	if button, _ := r.AccessByRole(ui.RoleButton, "取回未发送消息"); !button.Disabled {
		t.Fatal("草稿不为空时不能取回，否则会覆盖正在写的内容")
	}
	r.store.currentComposer().draft.reset(draftText{})
	r.settle()
	r.click("取回未发送消息")
	if got := r.input(); got != "后台没收到" {
		t.Fatalf("取回后内容不对：%q", got)
	}
}

func TestRejectedSendRestoresDraftAndAttachments(t *testing.T) {
	r := started(t)
	r.backend.set("attachment.add", Attachment{Name: "a.txt", Path: "/data/a.txt", MimeType: "text/plain", Size: 12})
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.click("添加附件")
	if got := len(r.store.currentComposer().files.Peek()); got != 1 {
		t.Fatalf("重复附件应只保留一份，实际 %d", got)
	}
	r.backend.holdOp("send")
	r.typeMessage("带附件")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.answer("send", 0, nil, &bridge.Error{Code: "failed", Message: "后台正忙"})
	if r.input() != "带附件" || len(r.store.currentComposer().files.Peek()) != 1 {
		t.Fatal("明确失败后应恢复原文和附件")
	}
	if r.countText("带附件") > 1 {
		t.Fatalf("失败消息仍留在时间线：%q", r.Texts())
	}
}

func TestAttachmentsFromDropAndPaste(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.backend.holdOp("attachment.add")
	field, _ := r.AccessNamed("任务输入")
	over := ui.Point{X: field.Bounds.X + 20, Y: field.Bounds.Y + 10}
	r.DragFiles(over)
	r.want("松开以添加附件")
	if !r.DropFiles(over, "/tmp/一.txt", "/tmp/二.txt", "/tmp/三.txt") {
		t.Fatal("输入区没有接收拖入的文件")
	}
	r.settle()
	// 上传并发进行，请求顺序不固定，按文件找最近一次请求。
	finish := func(name string, size int64, err error) {
		t.Helper()
		calls := r.backend.named("attachment.add")
		for i := len(calls) - 1; i >= 0; i-- {
			if calls[i].Params["path"] == "/tmp/"+name {
				r.answer("attachment.add", i, Attachment{Name: name, Path: "/data/" + name, Size: size}, err)
				return
			}
		}
		t.Fatalf("没有「%s」的上传请求", name)
	}
	finish("一.txt", 1, nil)
	finish("二.txt", 0, &bridge.Error{Code: "failed", Message: "磁盘已满"})
	r.click("移除 三.txt")
	finish("三.txt", 3, nil)
	r.want("磁盘已满")
	r.click("发送消息")
	if len(r.backend.named("send")) != 0 {
		t.Fatal("有失败附件时不能发送")
	}
	r.click("移除 二.txt")
	var names []string
	for _, file := range r.store.currentComposer().files.Peek() {
		names = append(names, file.Name)
	}
	if strings.Join(names, " ") != "一.txt" || len(r.store.currentComposer().uploads.Peek()) != 0 {
		t.Fatalf("附件不符合预期：%q", names)
	}
	// 粘贴的图片先写入临时文件，适配器取走后临时目录随即删除。
	r.click("任务输入")
	r.SetClipboardData(transfer.New(transfer.NewItem(transfer.Bytes(transfer.PNG, []byte("\x89PNG")))))
	r.Key(ui.Cmd, ui.KeyV)
	r.settle()
	pasted, _ := r.backend.named("attachment.add")[3].Params["path"].(string)
	if _, err := os.Stat(pasted); err != nil || r.input() != "" {
		t.Fatalf("粘贴图片没有落到临时文件：%v", err)
	}
	r.answer("attachment.add", 3, Attachment{Name: "粘贴的图片.png", Path: "/data/p.png", MimeType: "image/png"}, nil)
	if _, err := os.Stat(filepath.Dir(pasted)); !os.IsNotExist(err) {
		t.Fatal("临时目录没有清理")
	}
}

func TestSwitchingSessionsKeepsDraftsAndLateResultsApart(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.typeMessage("会话一的草稿")
	r.open("s2", 2)
	r.state("s2", func(*SessionState) {})
	if r.input() != "" {
		t.Fatalf("草稿串到了另一个会话：%q", r.input())
	}
	r.backend.holdOp("send")
	r.backend.holdOp("attachment.add")
	r.click("添加附件")
	r.open("s1", 3, userRow("m1", "会话一的历史"))
	r.answer("attachment.add", 0, Attachment{Name: "a.txt", Path: "/data/a.txt"}, nil)
	if r.input() != "会话一的草稿" || len(r.store.currentComposer().files.Peek()) != 0 {
		t.Fatalf("切回后草稿丢失，或另一个会话的附件写了进来：%q", r.input())
	}
	r.open("s2", 4)
	r.state("s2", func(*SessionState) {})
	if len(r.store.currentComposer().files.Peek()) != 1 {
		t.Fatal("切走期间完成的附件没有归到原会话")
	}
	r.typeMessage("发完就切走")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.open("s1", 5, userRow("m1", "会话一的历史"))
	r.answer("send", 0, nil, &bridge.Error{Code: "failed", Message: "失败"})
	if r.input() != "会话一的草稿" || len(r.store.currentComposer().files.Peek()) != 0 {
		t.Fatal("迟到的结果写进了当前会话")
	}
	r.wantNo("发完就切走")
	// 旧会话的迟到事件也不能进入当前时间线。
	r.timeline("s2", 2, 2, map[string]any{"rows": []RowData{userRow("x", "串场消息")}})
	r.wantNo("串场消息")
	r.open("s2", 6)
	if r.input() != "发完就切走" || len(r.store.currentComposer().files.Peek()) != 1 {
		t.Fatalf("失败内容没有回到原会话：%q", r.input())
	}
}

func TestNewSessionFollowsReceiptOnlyWhileStillVisible(t *testing.T) {
	r := started(t)
	r.click("新建任务")
	r.backend.holdOp("send")
	r.typeMessage("第一条")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.typeMessage("等待时继续写")
	r.answer("send", 0, Receipt{SessionID: "s9"}, nil)
	if r.store.session.Peek() != "s9" || r.input() != "等待时继续写" {
		t.Fatalf("新会话没有接上：%q %q", r.store.session.Peek(), r.input())
	}
	if r.countText("第一条") != 1 {
		t.Fatalf("首条消息应保留一条：%q", r.Texts())
	}
	r.click("新建任务")
	if r.input() != "" {
		t.Fatalf("下一个新会话带着旧草稿：%q", r.input())
	}
	r.typeMessage("第二条")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.open("s1", 5)
	r.answer("send", 1, Receipt{SessionID: "s10"}, nil)
	if r.store.session.Peek() != "s1" {
		t.Fatal("回执把用户从正在看的会话拉走了")
	}
}

func TestInspectorShortcutRestoresLastPanel(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	p := r.store.panels
	p.OpenFiles()
	r.KeyPress(ui.Cmd|ui.Alt, ui.KeyB)
	if p.Open() {
		t.Fatal("检查器未收起")
	}
	r.KeyPress(ui.Cmd|ui.Alt, ui.KeyB)
	if !p.Showing(panels.Files) {
		t.Fatal("检查器未恢复文件面板")
	}
	r.KeyPress(ui.Cmd, ui.KeyT)
	if !p.Showing(panels.Browser) {
		t.Fatal("浏览器快捷键失效")
	}
}

func TestComposerKeys(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	if err := r.Click("任务输入"); err != nil {
		t.Fatal(err)
	}
	r.Compose("ni hao", 6)
	r.Key(0, ui.KeyEnter)
	r.settle()
	if len(r.backend.named("send")) != 0 {
		t.Fatal("输入法选词的回车触发了发送")
	}
	r.Type("你好")
	r.Key(ui.Shift, ui.KeyEnter)
	r.Type("第二行")
	r.settle()
	if r.input() != "你好\n第二行" {
		t.Fatalf("换行不正确：%q", r.input())
	}
	r.Key(ui.Cmd, ui.KeyZ)
	if r.input() == "你好\n第二行" {
		t.Fatal("撤销没有生效")
	}
	r.Key(ui.Cmd|ui.Shift, ui.KeyZ)
	if r.input() != "你好\n第二行" {
		t.Fatalf("重做不正确：%q", r.input())
	}
	r.Key(0, ui.KeyEnter)
	r.settle()
	if sends := r.backend.named("send"); len(sends) != 1 || sends[0].Params["text"] != "你好\n第二行" || sends[0].Params["delivery"] != nil {
		t.Fatalf("空闲发送的参数不正确：%v", sends)
	}
}

func TestRunningSessionQueuesSteersAndStopsCurrentRun(t *testing.T) {
	r := started(t)
	r.open("s1", 1, userRow("m1", "开始"))
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run-1" })
	r.typeMessage("排队的")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.typeMessage("插话的")
	r.Key(ui.Cmd, ui.KeyEnter)
	r.settle()
	sends := r.backend.named("send")
	if len(sends) != 2 || sends[0].Params["delivery"] != "queue" || sends[1].Params["delivery"] != "steer" || sends[1].Params["expectedRunId"] != "run-1" {
		t.Fatalf("排队或插话参数不正确：%v %v", sends[0].Params, sends[1].Params)
	}
	r.backend.holdOp("run.stop")
	r.click("暂停生成")
	r.store.Stop()
	r.settle()
	if stops := r.backend.named("run.stop"); len(stops) != 1 || stops[0].Params["runId"] != "run-1" {
		t.Fatalf("停止请求不正确：%v", stops)
	}
	// 上一轮已经结束、下一轮开始后，旧停止的结果不能影响新一轮的按钮。
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run-2" })
	r.answer("run.stop", 0, nil, &bridge.Error{Code: "stale", Message: "这一轮已经结束"})
	if button, ok := r.AccessByRole(ui.RoleButton, "暂停生成"); !ok || button.Disabled {
		t.Fatal("新一轮无法停止")
	}

	r.state("s1", func(s *SessionState) {
		s.Busy, s.RunID, s.Queued = true, "run-2", []QueuedMessage{{MessageID: "q1", Text: "排队的"}}
	})
	r.want("1 条待发送消息")
	if err := r.Focus("任务输入"); err != nil {
		t.Fatal(err)
	}
	r.Key(0, ui.KeyUp)
	r.settle()
	if !r.Focused("编辑待发送消息") || r.input() != "" {
		t.Fatal("空输入时按 ↑ 应就地编辑最后一条排队消息")
	}
	r.Type("，改过")
	r.Key(0, ui.KeyEnter)
	r.settle()
	if edits := r.backend.named("mutateQueuedMessage"); len(edits) != 1 || edits[0].Args[2] != "update" || edits[0].Args[3].(map[string]any)["input"] != "排队的，改过" {
		t.Fatalf("没有保存排队消息的修改：%v", edits)
	}
	if !r.Focused("任务输入") {
		t.Fatal("保存后焦点没有回到输入框")
	}
}

func permissionRow(resolved bool) RowData {
	return RowData{Key: "m1/p", Kind: "permission", Turn: "m1", Permission: &Permission{
		RequestID: "req-1", Tool: "Write", Title: "写入文件", Path: "note.txt", CanRemember: true, RememberScope: "note.txt", Resolved: resolved, Approved: resolved,
	}}
}

func TestApprovalSubmitsOnceAndSurvivesSwitching(t *testing.T) {
	r := started(t)
	r.open("s1", 1, userRow("m1", "写文件"), permissionRow(false))
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run-1" })
	r.shot("permission-light")
	r.click("拒绝并说明理由")
	if !r.Focused("拒绝理由") {
		t.Fatal("理由输入框没有得到焦点")
	}
	r.Type("先别写")
	r.settle()
	r.open("s2", 2)
	r.open("s1", 3, userRow("m1", "写文件"), permissionRow(false))
	if field, ok := r.AccessByRole(ui.RoleTextField, "拒绝理由"); !ok || field.Value != "先别写" {
		t.Fatal("切换会话后丢失了拒绝理由")
	}
	r.backend.holdOp("permission.resolve")
	r.click("提交拒绝理由")
	r.store.Resolve(*permissionRow(false).Permission, "once")
	r.settle()
	calls := r.backend.named("permission.resolve")
	if len(calls) != 1 || calls[0].Params["decision"] != "deny" || calls[0].Params["message"] != "先别写" || calls[0].Params["requestId"] != "req-1" {
		t.Fatalf("审批请求不正确：%v", calls)
	}
	r.answer("permission.resolve", 0, nil, &bridge.Error{Code: "failed", Message: "连接中断"})
	r.want("连接中断")
	r.click("取消")
	r.click("允许一次")
	r.answer("permission.resolve", 1, map[string]any{}, nil)
	if button, ok := r.AccessByRole(ui.RoleButton, "允许一次"); ok && !button.Disabled {
		t.Fatal("提交成功后按钮仍可再次点击")
	}
	r.timeline("s1", 3, 2, map[string]any{"rows": []RowData{permissionRow(true)}})
	r.want("已允许")
	if _, ok := r.AccessByRole(ui.RoleButton, "允许一次"); ok {
		t.Fatal("已处理的审批仍显示按钮")
	}
}

func TestQuestionAnswersSkipsAndRetries(t *testing.T) {
	r := started(t)
	question := &Question{RunID: "run-1", ToolCallID: "call-1", State: "pending", Questions: []QuestionItem{
		{ID: "q1", Question: "用哪种方案？", Options: []QuestionOption{{Label: "方案 A", Description: "改动小"}, {Label: "方案 B"}}},
		{ID: "q2", Question: "还有什么要求？"},
	}}
	row := RowData{Key: "m1/q", Kind: "question", Turn: "m1", Question: question}
	r.open("s1", 1, userRow("m1", "提问"), row)
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run-1" })
	r.shot("question-light")
	if button, _ := r.AccessByRole(ui.RoleButton, "提交回答"); !button.Disabled {
		t.Fatal("没有填完时不应能提交")
	}
	r.click("方案 A")
	r.click("方案 B")
	if err := r.Click("你的回答"); err != nil {
		t.Fatal(err)
	}
	r.Type("保持简单")
	r.settle()
	r.backend.holdOp("question.answer")
	r.click("提交回答")
	r.store.Answer(*question, true)
	r.settle()
	calls := r.backend.named("question.answer")
	if len(calls) != 1 || calls[0].Params["runId"] != "run-1" || calls[0].Params["toolCallId"] != "call-1" {
		t.Fatalf("回答请求不正确：%v", calls)
	}
	if got := fmt.Sprint(calls[0].Params["response"]); !strings.Contains(got, "[方案 B]") || strings.Contains(got, "方案 A") || !strings.Contains(got, "保持简单") {
		t.Fatalf("回答内容不正确：%s", got)
	}
	r.answer("question.answer", 0, nil, &bridge.Error{Code: "failed", Message: "没有送达"})
	r.want("没有送达")
	r.click("跳过")
	if calls = r.backend.named("question.answer"); len(calls) != 2 || fmt.Sprint(calls[1].Params["response"]) != "map[status:skipped]" {
		t.Fatalf("跳过请求不正确：%v", calls)
	}
}

func TestStreamingRecoversFromGapWithoutDuplicates(t *testing.T) {
	r := started(t)
	live := RowData{Key: "m1/t0", Kind: "assistant", Turn: "m1", Text: "```ts\nconst a"}
	r.open("s1", 7, userRow("m1", "流式"), live)
	r.timeline("s1", 7, 2, map[string]any{"append": []map[string]any{{"key": "m1/t0", "text": " = 1;\n"}}})
	r.Advance(time.Second)
	r.want("const a = 1;")
	// 丢了第 3 帧：只请求一次完整快照，期间的增量全部忽略。
	r.timeline("s1", 7, 4, map[string]any{"append": []map[string]any{{"key": "m1/t0", "text": "错位"}}})
	r.timeline("s1", 7, 5, map[string]any{"append": []map[string]any{{"key": "m1/t0", "text": "错位"}}})
	r.settle()
	if len(r.backend.named("session.resync")) != 1 {
		t.Fatalf("应只请求一次重新同步，实际 %d 次", len(r.backend.named("session.resync")))
	}
	r.wantNo("错位")
	done := live
	done.Text, done.Done = "```ts\nconst a = 1;\nconst b = 2;\n```\n完成", true
	r.timeline("s1", 8, 1, map[string]any{"reset": true, "rows": []RowData{userRow("m1", "流式"), done}})
	// 旧视图的迟到帧不再生效。
	r.timeline("s1", 7, 6, map[string]any{"append": []map[string]any{{"key": "m1/t0", "text": "迟到"}}})
	r.settle()
	r.Advance(time.Second)
	r.want("const b = 2;")
	r.want("完成")
	r.wantNo("迟到")
}

func longHistory(count int) []RowData {
	var rows []RowData
	for i := range count {
		id := fmt.Sprintf("h%d", i)
		rows = append(rows, userRow(id, fmt.Sprintf("第 %d 个问题", i)), RowData{Key: id + "/t0", Kind: "assistant", Turn: id, Text: fmt.Sprintf("第 %d 个回答\n\n%s", i, strings.Repeat("这是一段用来撑开高度的正文。", 20)), Done: true})
	}
	return rows
}

func TestLongHistoryKeepsReadingPosition(t *testing.T) {
	r := started(t)
	r.open("s1", 1, longHistory(300)...)
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	r.want("第 299 个回答")
	if shown := len(r.Texts()); shown > 200 {
		t.Fatalf("长历史没有虚拟化：一次构建了 %d 段文字", shown)
	}
	center := ui.Point{X: 600, Y: 300}
	r.Scroll(center, 0, -3000)
	r.Advance(time.Second)
	r.wantNo("第 299 个回答")
	anchor := ""
	for _, text := range r.Texts() {
		if strings.HasSuffix(text, "个问题") {
			anchor = text
			break
		}
	}
	before, _ := r.Find(anchor)
	r.timeline("s1", 1, 2, map[string]any{"rows": []RowData{userRow("new", "底部的新消息"), {Key: "new/t0", Kind: "assistant", Turn: "new", Text: "正在输出"}}})
	for seq := 3; seq < 60; seq++ {
		r.timeline("s1", 1, seq, map[string]any{"append": []map[string]any{{"key": "new/t0", "text": "一段很长的增量内容\n\n"}}})
	}
	r.Advance(time.Second)
	after, ok := r.Find(anchor)
	if !ok || after.Y != before.Y {
		t.Fatalf("阅读位置移动了：%v → %v", before, after)
	}
	// 入口贴着输入区上方，不能挡在正文中间。
	button, _ := r.AccessNamed("回到底部")
	strip, _ := r.AccessByRole(ui.RoleGroup, "执行位置")
	if gap := strip.Bounds.Y - (button.Bounds.Y + button.Bounds.H); gap < 0 || gap > 40 {
		t.Fatalf("回到底部的位置不对：按钮 %v，信息条 %v", button.Bounds, strip.Bounds)
	}
	r.click("回到底部")
	r.Advance(time.Second)
	r.want("一段很长的增量内容")
	r.shot("history-light")
	// 在上方阅读时发送，视图回到末尾并继续跟随自己的消息。
	r.Scroll(center, 0, -3000)
	r.Advance(time.Second)
	r.wantNo("一段很长的增量内容")
	r.state("s1", func(*SessionState) {})
	r.click("任务输入")
	r.Type("翻看历史时发送")
	r.Key(0, ui.KeyEnter)
	r.settle()
	r.Advance(time.Second)
	r.want("翻看历史时发送")
	if _, ok := r.AccessNamed("回到底部"); ok {
		t.Fatal("发送后没有回到底部")
	}
}

func TestEarlierHistoryKeepsAnchor(t *testing.T) {
	r := started(t)
	all := longHistory(60)
	r.open("s1", 1, all[60:]...)
	r.state("s1", func(*SessionState) {})
	r.timeline("s1", 1, 2, map[string]any{"hasEarlier": true})
	r.Scroll(ui.Point{X: 600, Y: 300}, 0, -100_000)
	r.Advance(time.Second)
	before, ok := r.Find("第 30 个问题")
	if !ok {
		t.Fatalf("没有滚到顶部：%q", r.Texts())
	}
	r.click("显示更早的消息")
	if len(r.backend.named("session.earlier")) != 1 {
		t.Fatal("没有请求更早的消息")
	}
	r.timeline("s1", 2, 1, map[string]any{"reset": true, "rows": all, "hasEarlier": false})
	r.Advance(time.Second)
	after, ok := r.Find("第 30 个问题")
	if !ok || after.Y < before.Y-40 || after.Y > before.Y+40 {
		t.Fatalf("加载更早的消息后位置跳动：%v → %v（%v）", before, after, ok)
	}
}

func TestMenusStayAnchoredWhenFontIsEnlarged(t *testing.T) {
	for _, c := range []struct {
		name          string
		font          float32
		zoom          float32
		width, height float32
	}{{"默认", 13, 1, 1000, 720}, {"放大字号", 20, 1, 1000, 720}, {"窄窗口放大", 20, 1, 800, 600}, {"缩放", 13, 1.5, 1000, 720}} {
		t.Run(c.name, func(t *testing.T) {
			r := newRig(t, c.width, c.height)
			r.SetSystemMenus(false)
			r.ready(desk.Session{ID: "s1", Title: "会话一", Status: "completed"})
			r.open("s1", 1, demoRows()...)
			r.state("s1", func(*SessionState) {})
			r.store.setFontSize(c.font)
			r.SetZoom(c.zoom)
			r.settle()
			r.Advance(time.Second)
			for _, menu := range []struct{ button, item string }{{"演示模型 A", "演示模型 B"}, {"推理强度 High", "Off"}} {
				anchor, ok := r.AccessNamed(menu.button)
				if !ok {
					t.Fatalf("缺少按钮「%s」", menu.button)
				}
				r.click(menu.button)
				r.Advance(time.Second)
				if c.font > 13 && menu.button == "演示模型 A" {
					r.shot("menu-large-" + fmt.Sprint(int(c.width)))
				}
				item, ok := r.Find(menu.item)
				if !ok {
					t.Fatalf("菜单「%s」没有打开：%q", menu.button, r.Texts())
				}
				if item.X < 0 || item.Y < 0 || item.X+item.W > c.width || item.Y+item.H > c.height {
					t.Errorf("菜单项超出窗口：%v", item)
				}
				if item.Y+item.H > anchor.Bounds.Y || item.X > anchor.Bounds.X+anchor.Bounds.W+40 {
					t.Errorf("菜单「%s」偏离按钮：菜单项 %v，按钮 %v", menu.button, item, anchor.Bounds)
				}
				r.Key(0, ui.KeyEscape)
				r.Advance(time.Second)
				if _, open := r.Find(menu.item); open {
					t.Fatalf("Esc 没有关闭菜单「%s」", menu.button)
				}
				if !r.Focused(menu.button) {
					t.Errorf("关闭后焦点没有回到「%s」", menu.button)
				}
			}
			r.click("演示模型 A")
			r.Advance(time.Second)
			r.click("演示模型 B")
			if calls := r.backend.named("switchModel"); len(calls) != 1 || calls[0].Args[1] != "mock/b" {
				t.Fatalf("点击没有命中菜单项：%v", calls)
			}
		})
	}
}

// 右键菜单以指针为锚点，提示层以控件为锚点；两者在放大字号、缩放和 1x/2x 屏幕上都不能偏位或出界。
func TestContextMenusAndTooltipsStayAnchored(t *testing.T) {
	for _, c := range []struct {
		name          string
		font          float32
		zoom, scale   float32
		width, height float32
	}{{"默认", 13, 1, 1, 1000, 720}, {"放大字号", 20, 1, 1, 1000, 720}, {"高分屏放大", 20, 1, 2, 1000, 720}, {"矮窗口放大", 20, 1, 2, 800, 600}, {"缩放", 13, 1.5, 2, 1500, 900}} {
		t.Run(c.name, func(t *testing.T) {
			r := newRig(t, c.width, c.height)
			r.SetSystemMenus(false)
			sessions := []desk.Session{}
			for i := range 30 {
				sessions = append(sessions, desk.Session{ID: fmt.Sprint("s", i), Title: fmt.Sprint("会话", i), Status: "completed"})
			}
			r.ready(sessions...)
			r.open("s0", 1, demoRows()...)
			r.state("s0", func(*SessionState) {})
			r.store.setFontSize(c.font)
			r.SetZoom(c.zoom)
			r.SetScale(c.scale)
			r.settle()
			r.Advance(time.Second)

			inside := func(what string, b ui.Rect) {
				t.Helper()
				if b.X < 0 || b.Y < 0 || b.X+b.W > c.width || b.Y+b.H > c.height {
					t.Errorf("%s超出窗口：%v", what, b)
				}
			}
			// 取仍在窗口内的最后一个会话，菜单必须向上避让。
			var target ui.AccessInfo
			for _, info := range r.AccessAll() {
				if strings.HasPrefix(info.Name, "会话") && info.Role == ui.RoleButton && info.Bounds.Y > target.Bounds.Y && info.Bounds.Y+info.Bounds.H < c.height-60*c.zoom {
					target = info
				}
			}
			if target.Name == "" {
				t.Fatal("侧栏没有可见会话")
			}
			at := ui.Point{X: target.Bounds.X + target.Bounds.W/2, Y: target.Bounds.Y + target.Bounds.H/2}
			r.RightClickAt(at)
			r.Advance(time.Second)
			first, ok := r.Find("重命名")
			// 菜单放不下时可以滚动，末项要能滚进来。
			r.Key(0, ui.KeyEnd)
			r.Advance(time.Second)
			last, ok2 := r.Find("删除")
			if !ok || !ok2 {
				t.Fatalf("右键菜单没有打开：%q", r.Texts())
			}
			inside("菜单首项", first)
			inside("菜单末项", last)
			if first.X > at.X+48*c.zoom || first.X+first.W < at.X-240*c.zoom || first.Y > at.Y+48*c.zoom || last.Y+last.H < at.Y-48*c.zoom {
				t.Errorf("右键菜单偏离指针 %v：首项 %v，末项 %v", at, first, last)
			}
			r.Key(0, ui.KeyEscape)
			r.Advance(time.Second)
			if r.HasText("重命名") {
				t.Fatal("Esc 没有关闭右键菜单")
			}
			r.RightClickAt(at)
			r.Advance(time.Second)
			r.click("置顶")
			calls := r.backend.named("pinSession")
			if want := "s" + strings.TrimPrefix(target.Name, "会话"); len(calls) != 1 || calls[0].Args[1] != want {
				t.Fatalf("菜单点击没有命中「%s」：%v", target.Name, calls)
			}

			for _, name := range []string{"收起侧栏", "搜索", "添加附件"} {
				button, ok := r.AccessNamed(name)
				if !ok {
					continue // 窄窗口会收起部分入口。
				}
				b := button.Bounds
				r.MoveTo(ui.Point{X: b.X + b.W/2, Y: b.Y + b.H/2})
				r.Advance(2 * time.Second)
				if !slices.Contains(r.Texts(), name) {
					t.Fatalf("「%s」没有提示层：%q", name, r.Texts())
				}
				tip, _ := r.Find(name) // 浮层先于正文匹配，这里取到的是提示层而不是按钮。
				inside("提示层「"+name+"」", tip)
				if gap := max(b.Y-(tip.Y+tip.H), tip.Y-(b.Y+b.H)); gap > 24*c.zoom || tip.X > b.X+b.W || tip.X+tip.W < b.X {
					t.Errorf("提示层「%s」偏离按钮：提示 %v，按钮 %v", name, tip, b)
				}
				r.MoveTo(ui.Point{X: c.width / 2, Y: c.height / 2})
				r.Advance(time.Second)
			}
		})
	}
}

// 系统要求减少动态效果时，文字出现的那一帧就是最终画面，没有渐显过程。
func TestReduceMotionShowsTextWithoutFading(t *testing.T) {
	for _, reduce := range []bool{false, true} {
		r := started(t)
		r.SetReduceMotion(reduce)
		r.open("s1", 1, userRow("m1", "流式"), RowData{Key: "m1/t0", Kind: "assistant", Turn: "m1", Text: "开头"})
		r.Advance(time.Second)
		r.timeline("s1", 1, 2, map[string]any{"append": []map[string]any{{"key": "m1/t0", "text": "，后续增量"}}})
		for frame := 0; !r.HasText("开头，后续增量"); frame++ {
			if frame > 60 {
				t.Fatalf("增量没有显示：%q", r.Texts())
			}
			r.Frame()
		}
		// 只比较正文一行：输入框的光标一直在闪。
		line, _ := r.Find("开头，后续增量")
		picture := func() []byte {
			img := r.Image()
			return img.Pix[int(line.Y)*img.Stride : int(line.Y+line.H)*img.Stride]
		}
		shown := picture()
		r.Advance(time.Second)
		if settled := bytes.Equal(shown, picture()); settled != reduce {
			t.Errorf("减少动态效果=%v 时，文字出现即为最终画面=%v", reduce, settled)
		}
	}
}

func TestSlowStartExplainsTheWait(t *testing.T) {
	previous := slowStart
	defer func() { slowStart = previous }()
	r := newRig(t, 1000, 700)
	slowStart = time.Hour
	r.store.OnPhase(bridge.Starting, nil)
	r.settle()
	if r.countText("正在启动后台…") != 0 {
		t.Fatal("刚开始启动就显示了提示")
	}
	slowStart = 0
	r.store.OnPhase(bridge.Starting, nil)
	for deadline := time.Now().Add(5 * time.Second); r.countText("正在启动后台…") == 0; r.settle() {
		if time.Now().After(deadline) {
			t.Fatal("等得久了也没有说明正在启动")
		}
	}
	r.store.OnPhase(bridge.Restarting, bridge.ErrDisconnected)
	r.settle()
	r.want("连接中断，正在重新连接…")
	r.ready(sessionOne)
	r.Advance(time.Second)
	if r.countText("连接中断，正在重新连接…") != 0 || r.countText("正在启动后台…") != 0 {
		t.Fatal("就绪后提示没有消失")
	}
}

func TestReconnectKeepsDraftAndReopensOnce(t *testing.T) {
	r := started(t)
	r.open("s1", 1, userRow("m1", "断线前"))
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run-1" })
	r.typeMessage("没写完")
	opens := len(r.backend.named("session.open"))
	r.store.OnPhase(bridge.Restarting, bridge.ErrDisconnected)
	r.settle()
	r.want("断线前")
	r.Key(0, ui.KeyEnter)
	r.settle()
	if len(r.backend.named("send")) != 0 || r.input() != "没写完" {
		t.Fatal("断线时应保留草稿且不发送")
	}
	r.store.OnPhase(bridge.Ready, nil)
	r.settle()
	if got := len(r.backend.named("session.open")) - opens; got != 1 {
		t.Fatalf("重连应重新打开一次会话，实际 %d 次", got)
	}
	r.timeline("s1", 1, 1, map[string]any{"reset": true, "rows": []RowData{userRow("m1", "断线前"), {Key: "m1/t0", Kind: "assistant", Turn: "m1", Text: "断线期间完成", Done: true}}})
	r.state("s1", func(*SessionState) {})
	r.want("断线期间完成")
	if r.countText("断线前") != 1 || r.input() != "没写完" {
		t.Fatal("重连后内容重复或草稿丢失")
	}
}

// 会话和弹层反复切换、关窗后仍有结果返回时，不应更新已卸载的视图，也不应留下协程。
func TestLateResultsAfterCloseAreDropped(t *testing.T) {
	before := runtime.NumGoroutine()
	for range 20 {
		r := started(t)
		r.backend.holdOp("item.detail")
		r.backend.holdOp("session.open")
		r.backend.holdOp("send")
		for round := range 10 {
			r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: fmt.Sprintf("s%d", round%2+1)})
			r.store.OpenSettings("")
			r.Frame()
			r.store.settings.RequestClose(func(bool) {})
			r.Frame()
		}
		r.store.currentComposer().text.Set("关窗前发送")
		r.store.currentComposer().Send("")
		r.settle()
		r.Tester.Close()
		for _, c := range r.backend.named("session.open") {
			c.reply <- response{}
		}
		r.store.Close()
		r.store.Close()
		for _, c := range r.backend.named("send") {
			c.reply <- response{err: bridge.ErrDisconnected}
		}
		for {
			select {
			case fn := <-r.posts:
				fn()
				continue
			case <-time.After(5 * time.Millisecond):
			}
			break
		}
	}
	deadline := time.Now().Add(3 * time.Second)
	for runtime.NumGoroutine() > before+3 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if now := runtime.NumGoroutine(); now > before+3 {
		t.Fatalf("协程数从 %d 增长到 %d", before, now)
	}
}

func TestReopenedStreamShowsExistingTextAtOnce(t *testing.T) {
	r := started(t)
	r.open("s1", 1, userRow("m1", "流式"), RowData{Key: "m1/t0", Kind: "assistant", Turn: "m1", Text: "开头\n\n" + strings.Repeat("已经输出的内容。", 30) + "\n\n结尾"})
	r.want("开头")
	r.want("结尾")
	r.Advance(100 * time.Millisecond)
	r.timeline("s1", 1, 2, map[string]any{"append": []map[string]any{{"key": "m1/t0", "text": "，后续增量"}}})
	r.Advance(time.Second)
	r.want("结尾，后续增量")
}
