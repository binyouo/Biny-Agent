package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func contains(text, part string) bool { return strings.Contains(text, part) }

func TestMessageReferenceAndCopyMenus(t *testing.T) {
	r := started(t)
	r.open("s1", 1,
		RowData{Key: "u/user", Kind: "user", Turn: "u", MessageID: "u1", Text: "用户原话"},
		RowData{Key: "u/text", Kind: "assistant", Turn: "u", Text: "回复正文", Done: true},
		RowData{Key: "u/actions", Kind: "actions", Turn: "u", MessageID: "a1"},
	)
	r.state("s1", func(*SessionState) {})
	r.backend.set("referenceForMessage", reference{Kind: "message", Label: "用户原话", URI: "biny://thread/s1/message/u1", ProjectID: "p1"})
	r.backend.set("referenceBacklinks", []params{{"sourceUri": "biny://thread/s2/message/u2"}})
	r.backend.set("referenceResolve", reference{Kind: "message", Label: "来自另一条会话", URI: "biny://thread/s2/message/u2", Content: "引用的正文", ProjectID: "p1"})

	r.click("更多消息操作")
	r.click("复制为 Markdown")
	if got := r.Clipboard(); got != "用户原话" {
		t.Fatalf("user clipboard: %q", got)
	}
	r.click("更多消息操作")
	r.click("引用消息")
	calls := r.backend.named("referenceForMessage")
	if len(calls) != 1 || calls[0].Args[0] != "p1" || calls[0].Args[1] != "s1" || calls[0].Args[2] != "u1" {
		t.Fatalf("reference request: %#v", calls)
	}
	if got := r.input(); got == "" || !contains(got, "@用户原话") {
		t.Fatalf("reference not inserted: %q", got)
	}

	r.click("更多消息操作")
	r.click("查看引用来源")
	if got := r.backend.named("referenceBacklinks"); len(got) != 1 || got[0].Args[1] != "biny://thread/s1/message/u1" {
		t.Fatal(got)
	}
	if got := r.backend.named("referenceResolve"); len(got) != 1 || got[0].Args[1] != "biny://thread/s2/message/u2" {
		t.Fatalf("resolve request: %#v", got)
	}
	r.shot("mygo-backlinks")
	r.click("来自另一条会话")
	r.Advance(time.Second)
	r.want("引用的正文")
	if got := r.backend.named("referenceResolve"); len(got) != 1 {
		t.Fatalf("预览重复解析引用 %#v", got)
	}

	r.click("回复操作")
	r.want("复制为 Markdown")
	r.click("复制为纯文本")
	if len(r.backend.named("turn.text")) == 0 {
		t.Fatal("assistant copy did not request plain text")
	}
}

func TestMessageSelectionQuote(t *testing.T) {
	got := selectedQuoteText([]ui.SelectedText{{Text: "第一段内容", Start: 1, End: 4}, {Text: "second", Start: 0, End: 3}})
	if got != "一段内\nsec" {
		t.Fatalf("quote text: %q", got)
	}
	r := started(t)
	r.open("s1", 1,
		RowData{Key: "u/text", Kind: "assistant", Turn: "u", Text: "Hello world", Done: true},
		RowData{Key: "u/actions", Kind: "actions", Turn: "u", MessageID: "a1"},
	)
	r.state("s1", func(*SessionState) {})
	r.backend.set("referenceForMessage", reference{Kind: "message", Label: "消息", URI: "biny://thread/s1/message/a1", ProjectID: "p1"})
	r.backend.set("referenceCaptureSelectionQuote", reference{Kind: "snippet", Label: "选中的文字", URI: "biny://snippet/quote", ProjectID: "p1"})
	box, ok := r.Find("Hello world")
	if !ok {
		t.Fatal("missing selectable text")
	}
	actionsBefore, ok := r.AccessNamed("回复操作")
	if !ok {
		t.Fatal("missing assistant actions row")
	}
	from := ui.Point{X: box.X + 1, Y: box.Y + box.H/2}
	to := ui.Point{X: box.X + box.W - 1, Y: box.Y + box.H/2}
	r.PressButton(from, 0, 1)
	r.MoveTo(to)
	r.ReleaseButton(to, 0)
	r.settle()
	r.want("引用所选文字")
	// 选区操作栏悬浮显示，不得撑开下方消息行导致抖动。
	actionsDuring, _ := r.AccessNamed("回复操作")
	if actionsDuring.Bounds.Y != actionsBefore.Bounds.Y {
		t.Fatalf("selection bar shifted layout: before=%.1f during=%.1f", actionsBefore.Bounds.Y, actionsDuring.Bounds.Y)
	}
	r.shot("mygo-selection")
	r.click("引用所选文字")
	r.Advance(200 * time.Millisecond)
	r.wantNo("引用所选文字")
	calls := r.backend.named("referenceCaptureSelectionQuote")
	if len(calls) != 1 || calls[0].Args[0] != "p1" || calls[0].Args[1] != "biny://thread/s1/message/a1" || calls[0].Args[2] == "" {
		t.Fatalf("quote request: %#v", calls)
	}
	if got := r.input(); got == "" || !contains(got, "@选中的文字") {
		t.Fatalf("quote reference not inserted: %q", got)
	}

	// 再次框选后焦点移到输入框时，浮条必须自动消失（避免幽灵引用栏）。
	r.PressButton(from, 0, 1)
	r.MoveTo(to)
	r.ReleaseButton(to, 0)
	r.settle()
	r.want("引用所选文字")
	r.store.FocusInput()
	r.Advance(200 * time.Millisecond)
	r.wantNo("引用所选文字")

	r.store.quoteMessage("a1", "直接引用")
	r.settle()
	calls = r.backend.named("referenceCaptureSelectionQuote")
	if len(calls) == 0 || calls[len(calls)-1].Args[2] != "直接引用" {
		t.Fatalf("quote method request: %#v", calls)
	}
}

func TestReadAloudAction(t *testing.T) {
	r := started(t)
	var finishes []func()
	stops := 0
	r.store.platform.Speak = func(text string, done func()) func() {
		if text != "朗读这段回复" {
			t.Fatal(text)
		}
		finishes = append(finishes, done)
		return func() { stops++ }
	}
	r.open("s1", 1,
		RowData{Key: "u/text", Kind: "assistant", Turn: "u", Text: "朗读这段回复", Done: true},
		RowData{Key: "u/actions", Kind: "actions", Turn: "u", MessageID: "a1"},
	)
	r.state("s1", func(*SessionState) {})
	r.want("朗读回复")
	r.click("朗读回复")
	r.want("停止朗读")
	r.click("停止朗读")
	r.want("朗读回复")
	r.click("朗读回复")
	finishes[0]() // 旧进程晚于同一条消息的第二次朗读结束。
	r.settle()
	r.want("停止朗读")
	finishes[1]()
	r.settle()
	r.want("朗读回复")
	r.click("朗读回复")
	r.store.resetTimeline()
	r.settle()
	if stops != 2 || r.store.speakingKey.Peek() != "" {
		t.Fatalf("停止次数 %d，当前朗读 %q", stops, r.store.speakingKey.Peek())
	}
}

func TestChatImagePreviewControlsAndSave(t *testing.T) {
	r := mediaRig(t, "![图例](./A.png)")
	r.answer("readInlineImage", 0, mediaTestImage, nil)
	r.click("预览图片 图例")
	r.Advance(time.Second)
	for _, label := range []string{"缩小图片", "放大图片", "适应窗口", "向左旋转图片", "向右旋转图片", "下载图片"} {
		if _, ok := r.AccessNamed(label); !ok {
			t.Fatalf("image preview missing %s", label)
		}
	}
	r.click("放大图片")
	r.want("125%")
	r.click("向左旋转图片")
	r.click("适应窗口")
	r.want("100%")

	path := filepath.Join(t.TempDir(), "A.png")
	r.store.platform.Window = func(action string, body json.RawMessage, done func(any, error)) {
		if action != "dialog.save" {
			t.Fatalf("dialog action: %s", action)
		}
		done(map[string]any{"filePath": path}, nil)
	}
	r.click("下载图片")
	r.settle()
	if data, err := os.ReadFile(path); err != nil || len(data) == 0 {
		t.Fatalf("saved image: %v %d", err, len(data))
	}
}

func TestChatSentReferenceOpensWithoutExposingURI(t *testing.T) {
	r := started(t)
	uri := "biny://thread/s1/message/a1"
	r.backend.set("referenceResolve", reference{ProjectID: "p1", URI: uri, Label: "上次回答", Content: "链接预览正文"})
	r.open("s1", 1, RowData{Key: "u/user", Turn: "u", Kind: "user", MessageID: "u", Text: "请接着 @[上次回答](" + uri + ") 继续。"})
	r.state("s1", func(*SessionState) {})
	r.wantNo(uri)
	box, ok := r.Find("请接着 @上次回答 继续。")
	if !ok {
		t.Fatal(r.Texts())
	}
	checked := len(r.backend.named("referenceResolve"))
	r.ClickAt(ui.Point{X: box.X + 78, Y: box.Y + box.H/2})
	r.settle()
	r.want("链接预览正文")
	if got := r.backend.named("referenceResolve"); len(got) != checked+1 {
		t.Fatalf("预览重复解析引用 %#v", got)
	}
}

func TestResolvedEmptyReferenceDoesNotStartAnotherLookup(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	ref := reference{Kind: "message", Label: "空消息", URI: "biny://thread/s1/message/empty", ProjectID: "p1"}
	r.backend.set("referenceResolve", ref)
	r.store.openLink(ref.URI)
	r.settle()
	r.Advance(time.Second)
	r.want("此引用没有可显示的内容。")
	r.wantNo("message")
	if calls := r.backend.named("referenceResolve"); len(calls) != 1 {
		t.Fatal(calls)
	}
}

func TestUserReactionsAlignRightAndActionOrderMatchesSpec(t *testing.T) {
	r := started(t)
	r.store.platform.Speak = func(string, func()) func() { return func() {} }
	r.open("s1", 1)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{
		{"key": "u/user", "turn": "u", "kind": "user", "user": params{"text": "帮我优化界面", "messageId": "u1", "retry": "a1", "time": "2026-12-20T02:50:00Z"}},
		{"key": "u/text", "turn": "u", "kind": "assistant", "text": "好的，马上处理。", "done": true, "messageId": "a1"},
		{"key": "u/reactions", "turn": "u", "kind": "reactions", "messageId": "a1"},
		{"key": "u/actions", "turn": "u", "kind": "actions", "actions": params{"messageId": "a1", "retry": "a1", "hasContent": true, "duration": "Worked for 2s"}},
	}})
	r.state("s1", func(s *SessionState) {
		s.Reactions = map[string][]Reaction{
			"u1": {{Emoji: "👀", By: "assistant"}},
			"a1": {{Emoji: "👍", By: "user"}},
		}
	})
	r.settle()

	userText, ok := r.Find("帮我优化界面")
	if !ok {
		t.Fatal("missing user bubble")
	}
	userReact, ok := r.AccessNamed("移除回应 👀")
	if !ok {
		t.Fatal("missing user reaction button")
	}
	assistantReact, ok := r.AccessNamed("移除回应 👍")
	if !ok {
		t.Fatal("missing assistant reaction button")
	}
	// 用户气泡的表情回应必须右对齐到气泡下方，而不能掉到对话区最左侧。
	if userReact.Bounds.X <= assistantReact.Bounds.X+200 {
		t.Fatalf("user reaction not right-aligned: user=%+v assistant=%+v bubble=%+v", userReact.Bounds, assistantReact.Bounds, userText)
	}
	if userReact.Bounds.Y < userText.Y {
		t.Fatalf("user reaction should appear below bubble: react=%+v bubble=%+v", userReact.Bounds, userText)
	}

	// 验证助手操作栏顺序：添加回应 → 复制回复 → 朗读回复 → 重新生成 → 回复操作。
	wantOrder := []string{"添加回应", "复制回复", "朗读回复", "重新生成", "回复操作"}
	var prevX float32 = -1
	var assistantReactTrigger ui.Rect
	for _, label := range wantOrder {
		var box ui.Rect
		found := false
		for _, node := range r.AccessAll() {
			if node.Name == label && node.Bounds.Y > assistantReact.Bounds.Y {
				box, found = node.Bounds, true
				break
			}
		}
		if !found {
			t.Fatalf("missing assistant action %q", label)
		}
		if label == "添加回应" {
			assistantReactTrigger = box
		}
		if box.X <= prevX {
			t.Fatalf("assistant action %q out of order: x=%.1f <= prev=%.1f", label, box.X, prevX)
		}
		prevX = box.X
	}

	// 打开表情网格选择器并添加一个表情，验证触发 message.react。
	r.ClickAt(ui.Point{X: assistantReactTrigger.X + assistantReactTrigger.W/2, Y: assistantReactTrigger.Y + assistantReactTrigger.H/2})
	r.Advance(300 * time.Millisecond)
	r.want("表情回应")
	r.click("添加 🔥 厉害")
	if calls := r.backend.named("message.react"); len(calls) != 1 || calls[0].Params["emoji"] != "🔥" || calls[0].Params["messageId"] != "a1" {
		t.Fatalf("reaction picker call mismatch: %#v", calls)
	}

	// 验证用户操作栏顺序：添加回应 → 复制消息 → 重新生成此消息的回复 → 编辑消息 → 更多消息操作。
	userOrder := []string{"添加回应", "复制消息", "重新生成此消息的回复", "编辑消息", "更多消息操作"}
	prevX = -1
	for _, label := range userOrder {
		var box ui.Rect
		found := false
		for _, node := range r.AccessAll() {
			if node.Name == label && node.Bounds.Y < assistantReact.Bounds.Y {
				box, found = node.Bounds, true
				break
			}
		}
		if !found {
			t.Fatalf("missing user action %q", label)
		}
		if box.X <= prevX {
			t.Fatalf("user action %q out of order: x=%.1f <= prev=%.1f", label, box.X, prevX)
		}
		prevX = box.X
	}
}

func TestRunStatusPreservesOrbAndFollowing(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{{
		"key": "m/status", "turn": "m", "kind": "status",
		"status": params{"label": "正在检索记忆", "orb": "searching", "following": true, "suppressed": false},
	}}})
	r.settle()
	r.want("正在检索记忆")
	rows := r.store.rows.Peek()
	if len(rows) != 1 || rows[0].data.Peek().Orb != "searching" || !rows[0].data.Peek().Following {
		t.Fatalf("status orb/following not preserved: %+v", rows[0].data.Peek())
	}
}

// 一轮的总用时是一条分隔线：先思考或调用工具、再以正文收尾时画在收尾正文之前，只有正文时画在末尾；
// 只有 LLM 用时的旧记录不画分隔线。
func TestWorkedForSeparatesWorkFromAnswer(t *testing.T) {
	r := newRig(t, 900, 1000)
	r.ready(demoSessions()...)
	r.open("s1", 1,
		RowData{Key: "a/user", Kind: "user", Turn: "a", MessageID: "a", Text: "hi", Time: "2026-12-20T06:51:00Z"},
		RowData{Key: "a/act", Kind: "activity", Turn: "a", Items: []ActivityItem{{ID: "r1", Type: "reasoning", Verb: "思考", Object: "先打个招呼。", Status: "success", Duration: "不足 0.1 秒", Revision: "1"}}},
		RowData{Key: "a/text", Kind: "assistant", Turn: "a", Text: "hey, what's up?", Done: true},
		RowData{Key: "a/actions", Kind: "actions", Turn: "a", MessageID: "a1", Time: "2026-12-20T06:51:03Z", Duration: "Worked for 2.7s", CanRetry: true},
		RowData{Key: "b/user", Kind: "user", Turn: "b", MessageID: "b", Text: "再说一次"},
		RowData{Key: "b/text", Kind: "assistant", Turn: "b", Text: "好的。", Done: true},
		RowData{Key: "b/actions", Kind: "actions", Turn: "b", MessageID: "b1", Duration: "Worked for 1s"},
		RowData{Key: "c/user", Kind: "user", Turn: "c", MessageID: "c", Text: "旧记录"},
		RowData{Key: "c/text", Kind: "assistant", Turn: "c", Text: "旧回复。", Done: true},
		RowData{Key: "c/actions", Kind: "actions", Turn: "c", MessageID: "c1", Duration: "LLM 1.2s"},
	)
	r.settle()

	worked, ok := r.Find("Worked for 2.7s")
	answer, found := r.Find("hey, what's up?")
	if !ok || !found || worked.Y+worked.H > answer.Y {
		t.Fatalf("先思考再回答时，用时应在回答之前：worked=%+v answer=%+v", worked, answer)
	}
	second, ok := r.Find("Worked for 1s")
	reply, found := r.Find("好的。")
	if !ok || !found || second.Y < reply.Y+reply.H {
		t.Fatalf("只有正文时，用时应在正文之后：worked=%+v reply=%+v", second, reply)
	}
	r.wantNo("LLM 1.2s")

	r.MoveTo(ui.Point{X: answer.X + answer.W/2, Y: answer.Y + answer.H/2})
	r.Advance(300 * time.Millisecond)
	r.shot("chat-reply-hover")
	bubble, _ := r.Find("hi")
	r.MoveTo(ui.Point{X: bubble.X + bubble.W/2, Y: bubble.Y + bubble.H/2})
	r.Advance(300 * time.Millisecond)
	r.shot("chat-user-hover")
	r.SetDark(true)
	r.shot("chat-user-hover-dark")
}

func TestReplyMemories(t *testing.T) {
	r := started(t)
	r.open("s1", 1)
	r.timeline("s1", 1, 2, params{"reset": true, "rows": []params{
		{"key": "u/text", "turn": "u", "kind": "assistant", "text": "以后都用中文回复。", "done": true, "messageId": "a1"},
		{"key": "u/actions", "turn": "u", "kind": "actions", "actions": params{"messageId": "a1", "hasContent": true, "usedMemories": []string{"项目使用 pnpm"}}},
		{"key": "v/text", "turn": "v", "kind": "assistant", "text": "好的。", "done": true, "messageId": "a2"},
		{"key": "v/actions", "turn": "v", "kind": "actions", "actions": params{"messageId": "a2", "hasContent": true}},
	}})
	r.settle()
	button, ok := r.AccessNamed("记忆")
	if !ok {
		t.Fatal("用到记忆的回复缺少记忆按钮")
	}
	r.MoveTo(ui.Point{X: button.Bounds.X + button.Bounds.W/2, Y: button.Bounds.Y + button.Bounds.H/2})
	r.Advance(time.Second)
	r.settle()
	r.want("使用的记忆", "项目使用 pnpm")
	r.wantNo("创建的记忆")
	// 提取在回复结束后才完成，打开着的卡片接着补上。
	r.state("s1", func(s *SessionState) {
		s.Memories = map[string]MessageMemories{"a1": {Created: []string{"偏好中文回复"}, Deleted: []string{"偏好英文回复"}}}
	})
	r.settle()
	r.want("创建的记忆", "偏好中文回复", "删除的记忆", "偏好英文回复")
	r.shot("reply-memories")
	r.MoveTo(ui.Point{X: 2, Y: 2})
	r.Advance(time.Second)
	r.settle()
	r.wantNo("使用的记忆")
}
