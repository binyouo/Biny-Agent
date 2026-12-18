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
	from := ui.Point{X: box.X + 1, Y: box.Y + box.H/2}
	to := ui.Point{X: box.X + box.W - 1, Y: box.Y + box.H/2}
	r.PressButton(from, 0, 1)
	r.MoveTo(to)
	r.ReleaseButton(to, 0)
	r.settle()
	r.want("引用所选文字")
	r.shot("mygo-selection")
	r.click("引用所选文字")
	calls := r.backend.named("referenceCaptureSelectionQuote")
	if len(calls) != 1 || calls[0].Args[0] != "p1" || calls[0].Args[1] != "biny://thread/s1/message/a1" || calls[0].Args[2] == "" {
		t.Fatalf("quote request: %#v", calls)
	}
	if got := r.input(); got == "" || !contains(got, "@选中的文字") {
		t.Fatalf("quote reference not inserted: %q", got)
	}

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
	r.ClickAt(ui.Point{X: box.X + 78, Y: box.Y + box.H/2})
	r.settle()
	r.want("链接预览正文")
	if got := r.backend.named("referenceResolve"); len(got) != 1 {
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
