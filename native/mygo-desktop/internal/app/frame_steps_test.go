package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// 回合结束时状态行换成操作栏、随后补上消息编号，正文在每一帧都不能上下跳。
func TestTurnEndHoldsReplyInPlace(t *testing.T) {
	r := started(t)
	rows := append(longHistory(6), userRow("m1", "最后一个问题"),
		RowData{Key: "m1/t0", Kind: "assistant", Turn: "m1", Text: "最后一段回答"},
		RowData{Key: "m1/status", Kind: "status", Turn: "m1", Text: "继续推进中", Orb: "working", Following: true, Suppressed: true})
	r.open("s1", 1, rows...)
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run-1" })
	r.Advance(time.Second)
	start, ok := r.Find("最后一段回答")
	if !ok {
		t.Fatal("没有显示正在输出的回答")
	}
	seen := []float32{start.Y}
	watch := func() {
		for range 40 {
			r.Advance(16 * time.Millisecond)
			now, ok := r.Find("最后一段回答")
			if !ok {
				t.Fatalf("回答消失了：%q", r.Texts())
			}
			if now.Y != seen[len(seen)-1] {
				seen = append(seen, now.Y)
			}
		}
	}
	r.state("s1", func(*SessionState) {})
	watch()
	var order []string
	for _, row := range rows[:len(rows)-1] {
		order = append(order, row.Key)
	}
	r.timeline("s1", 1, 2, map[string]any{"order": append(order, "m1/actions"), "rows": []RowData{
		{Key: "m1/t0", Kind: "assistant", Turn: "m1", Text: "最后一段回答", Done: true},
		{Key: "m1/actions", Kind: "actions", Turn: "m1", Done: true},
	}})
	watch()
	r.timeline("s1", 1, 3, map[string]any{"order": append(order, "m1/reactions", "m1/actions"), "rows": []RowData{
		{Key: "m1/t0", Kind: "assistant", Turn: "m1", MessageID: "a1", Text: "最后一段回答", Done: true},
		{Key: "m1/reactions", Kind: "reactions", Turn: "m1", MessageID: "a1"},
		{Key: "m1/actions", Kind: "actions", Turn: "m1", MessageID: "a1", Done: true},
	}})
	watch()
	for i := 2; i < len(seen); i++ {
		if (seen[i]-seen[i-1])*(seen[i-1]-seen[i-2]) < 0 {
			t.Fatalf("回答来回跳动：%v", seen)
		}
	}
	if moved := seen[len(seen)-1] - start.Y; moved > 12 || moved < -12 {
		t.Fatalf("回合结束后回答移动了 %v：%v", moved, seen)
	}
}

// 打字时弹出审批，焦点留在输入框，回车仍是发送，不会替用户做决定。
func TestApprovalDoesNotStealTyping(t *testing.T) {
	r := started(t)
	r.open("s1", 1, userRow("m1", "写文件"))
	r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run-1" })
	r.typeMessage("正在写")
	r.timeline("s1", 1, 2, map[string]any{"rows": []RowData{permissionRow(false)}})
	r.settle()
	r.want("写入文件")
	r.Type("下一条")
	r.settle()
	if !r.Focused("任务输入") || r.input() != "正在写下一条" {
		t.Fatalf("审批抢走了输入：%q", r.input())
	}
	r.Key(0, ui.KeyEnter)
	r.settle()
	if calls := r.backend.named("permission.resolve"); len(calls) != 0 {
		t.Fatalf("回车误触了审批：%v", calls)
	}
	if calls := r.backend.named("send"); len(calls) != 1 || calls[0].Params["text"] != "正在写下一条" {
		t.Fatalf("回车没有发送输入的内容：%v", calls)
	}
}

func TestPasteAddsOneAttachment(t *testing.T) {
	for _, session := range []string{"", "s1"} {
		t.Run("会话"+session, func(t *testing.T) {
			r := started(t)
			if session != "" {
				r.open(session, 1)
				r.state(session, func(*SessionState) {})
			}
			r.backend.set("attachment.add", Attachment{Name: "图.png", Path: "/data/p.png", MimeType: "image/png"})
			r.click("任务输入")
			r.SetClipboardData(transfer.New(transfer.NewItem(transfer.Bytes(transfer.PNG, []byte("\x89PNG")))))
			r.Key(ui.Cmd, ui.KeyV)
			for range 5 {
				r.settle()
			}
			if calls, files := len(r.backend.named("attachment.add")), len(r.store.currentComposer().files.Peek()); calls != 1 || files != 1 {
				t.Fatalf("粘贴一次上传了 %d 次，加了 %d 个附件", calls, files)
			}
		})
	}
}

// 超长会话只构建可见部分，逐帧输出的开销不随历史长度增长。
func TestVeryLongHistoryStaysLight(t *testing.T) {
	cost := func(turns int) (time.Duration, int) {
		r := started(t)
		r.open("s1", 1, longHistory(turns)...)
		r.state("s1", func(s *SessionState) { s.Busy, s.RunID = true, "run-1" })
		r.timeline("s1", 1, 2, map[string]any{"rows": []RowData{userRow("new", "新问题"), {Key: "new/t0", Kind: "assistant", Turn: "new", Text: "开始"}}})
		r.Advance(time.Second)
		begin := time.Now()
		for seq := 3; seq < 103; seq++ {
			r.timeline("s1", 1, seq, map[string]any{"append": []map[string]any{{"key": "new/t0", "text": "增量"}}})
		}
		return time.Since(begin), len(r.Texts())
	}
	small, _ := cost(50)
	large, shown := cost(3000)
	t.Logf("100 次增量：50 轮 %v，3000 轮 %v", small, large)
	if shown > 200 {
		t.Fatalf("一次构建了 %d 段文字", shown)
	}
	// 门槛留得很宽，只拦住随历史长度线性变慢的情况。
	if large > 10*small+500*time.Millisecond {
		t.Fatalf("历史变长后输出明显变慢：%v → %v", small, large)
	}
}

func TestModelFailureOffersSettings(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.state("s1", func(*SessionState) {})
	r.timeline("s1", 1, 2, map[string]any{"rows": []any{userRow("m1", "问题"), map[string]any{"key": "m1/end", "kind": "outcome", "turn": "m1", "outcome": map[string]any{
		"text": "API Key 无效或已过期，请检查模型设置。\nIncorrect API key provided", "canContinue": false, "retry": "m1", "settings": true,
	}}}})
	r.settle()
	r.want("API Key 无效或已过期", "重试")
	r.wantNo("继续执行")
	r.click("检查模型设置")
	if !r.store.settings.IsOpen() {
		t.Fatal("没有打开设置")
	}
}
