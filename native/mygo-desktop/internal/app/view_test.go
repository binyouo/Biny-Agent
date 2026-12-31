package app

import (
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const mixedMarkdown = "先看入口 `src/desktop/bridge/main.ts:12`，再核对 **Runtime Host** 的协议版本。\n\n1. 读取历史只走磁盘，不启动模型。\n2. 发送时带上 `messageId`，断线后按它核对。\n\n```ts\nexport async function send(input: SendInput): Promise<Receipt> {\n  // 回执丢失时只核对，不重发\n  return await host.call(\"send\", { ...input, messageId });\n}\n```\n\n| 状态 | 归属 |\n| --- | --- |\n| 运行 | Host |\n| 草稿 | 界面 |\n\n参考 [文档](https://example.com/docs)。"

func demoRows() []RowData {
	return []RowData{
		{Key: "m1/user", Kind: "user", Turn: "m1", MessageID: "m1", Text: "帮我检查 bridge 的 send 流程，说明 messageId 是怎么用的。"},
		{Key: "m1/a0", Kind: "activity", Turn: "m1", Title: "已探索 2 个文件", Items: []ActivityItem{
			{ID: "r1", Type: "reasoning", Verb: "思考", Status: "success", Duration: "2s", Revision: "1"},
			{ID: "t1", Type: "tool", Verb: "读取", Object: "src/desktop/bridge/main.ts", Status: "success", Duration: "12ms", Revision: "1"},
			{ID: "t2", Type: "tool", Verb: "编辑", Object: "src/desktop/bridge/server.ts", Status: "success", Plus: 12, Minus: 3, Revision: "1"},
		}},
		{Key: "m1/t0", Kind: "assistant", Turn: "m1", Text: mixedMarkdown, Done: true},
		{Key: "m1/footer", Kind: "footer", Turn: "m1", MessageID: "m1", Model: "演示模型 A", Duration: "8.2s", Tokens: "1204 入 · 356 出", CanRetry: true, Files: []ChangedFile{{Path: "src/desktop/bridge/server.ts", Operation: "edit"}}},
	}
}

func demoSessions() []desk.Session {
	return []desk.Session{
		{ID: "s1", Title: "检查 bridge 发送流程", Status: "completed"},
		{ID: "s2", Title: "修复窄窗口下输入区跳动", Status: "running"},
		{ID: "s3", Title: "等待确认的写入任务", Status: "waiting_permission"},
		{ID: "s4", Title: "一个名字特别长的会话用来检查侧栏的截断效果是否正常", Status: "completed", Unread: true},
		{ID: "s5", Title: "置顶的记录", Status: "completed", Pinned: true},
	}
}

func TestConversationRendersAndLinksStaySafe(t *testing.T) {
	r := newRig(t, 1180, 920)
	r.ready(demoSessions()...)
	r.shot("empty-light")
	r.open("s1", 1, demoRows()...)
	r.state("s1", func(*SessionState) {})
	r.want("已探索 2 个文件")
	r.want("帮我检查 bridge")
	r.shot("chat-light")
	r.click("展开活动")
	r.backend.set("item.detail", ItemDetail{ID: "t2", Sections: []DetailSection{{Title: "src/desktop/bridge/server.ts", Kind: "diff", Text: "@@ -1,3 +1,3 @@\n import x\n-const a = 1;\n+const a = 2;\n 中文注释"}}})
	r.click("编辑 src/desktop/bridge/server.ts")
	r.want("+const a = 2;")
	r.shot("tools-light")
	r.SetDark(true)
	r.shot("tools-dark")

	r.store.openLink("javascript:alert(1)")
	r.store.openLink("file:///etc/passwd")
	r.store.openLink("../../secret")
	if len(r.opened) != 0 || len(r.backend.named("readWorkspaceFile")) != 0 {
		t.Fatalf("不安全的链接被打开：%v", r.opened)
	}
	r.store.openLink("https://example.com/docs")
	if len(r.opened) != 1 {
		t.Fatal("网页链接没有交给浏览器")
	}
	if u := r.Untracked(); len(u) > 0 {
		t.Errorf("未追踪的读取：%s", strings.Join(u, "\n"))
	}
	if w := r.OwnedWrites(); len(w) > 0 {
		t.Errorf("绑定内写入：%s", strings.Join(w, "\n"))
	}
}

// 侧栏收起后，指针贴近左缘会临时浮出，离开后收回；固定后主区域才让出位置。
func TestSidebarCollapsePeekAndPin(t *testing.T) {
	r := newRig(t, 800, 600)
	r.ready(demoSessions()...)
	r.open("s1", 1, demoRows()...)
	r.state("s1", func(*SessionState) {})
	r.shot("chat-narrow")
	composer := func() float32 { info, _ := r.AccessNamed("任务输入"); return info.Bounds.X }
	expanded := composer()
	r.click("收起侧栏")
	r.Advance(time.Second)
	collapsed := composer()
	if collapsed > expanded-200 {
		t.Fatalf("收起后输入区没有展开：%v → %v", expanded, collapsed)
	}
	r.shot("sidebar-collapsed")
	r.MoveTo(ui.Point{X: 5, Y: 300})
	r.Advance(time.Second)
	if composer() != collapsed || r.store.side.layout.phase.Peek() != peekOpen {
		t.Fatal("临时浮出时不应推动主区域")
	}
	r.shot("sidebar-peek")
	r.MoveTo(ui.Point{X: 600, Y: 300})
	r.Advance(time.Second)
	if r.store.side.layout.phase.Peek() != peekIdle {
		t.Fatal("指针离开后侧栏没有收回")
	}
	r.MoveTo(ui.Point{X: 5, Y: 300})
	r.Advance(time.Second)
	r.store.ToggleSidebar()
	r.Advance(2 * time.Second)
	if composer() != expanded || r.store.side.layout.collapsed.Peek() {
		t.Fatalf("固定后主区域位置不对：%v", composer())
	}
}

func TestActivityFollowsChatColumnAtEveryFontSize(t *testing.T) {
	for _, size := range []float32{10, 13, 32} {
		r := newRig(t, 1180, 760)
		t.Cleanup(func() { kit.FontSize.Set(13) })
		r.ready(sessionOne)
		kit.FontSize.Set(size)
		r.open("s1", 1,
			RowData{Key: "label", Kind: "label", Text: "消息", Turn: "u"},
			RowData{Key: "a", Kind: "activity", Turn: "u", Title: "已探索 2 个文件", Items: []ActivityItem{{ID: "r1", Type: "reasoning", Verb: "思考", Revision: "1"}}},
		)
		r.state("s1", func(*SessionState) {})
		info, ok := r.AccessByRole(ui.RoleGroup, "思考与工具调用")
		if !ok {
			t.Fatal("activity header missing")
		}
		column, ok := r.AccessByRole(ui.RoleGroup, "消息来源")
		if !ok || column.Bounds.W <= 0 || column.Bounds.X != info.Bounds.X {
			t.Fatalf("font %.0f: column=%v activity=%v", size, column.Bounds, info.Bounds)
		}
		want := column.Bounds.W
		if diff := info.Bounds.W - want; diff < -1 || diff > 1 {
			t.Fatalf("font %.0f: activity width %.1f, want %.1f bounds=%+v", size, info.Bounds.W, want, info.Bounds)
		}
	}
}

// 每档聊天宽度下，输入框都与对话列对齐；窗口窄时两者一起按窗口收窄。
func TestChatColumnWidth(t *testing.T) {
	size := kit.FontSize.Peek()
	t.Cleanup(func() { kit.ChatWidth.Set(kit.DefaultChatWidth); kit.FontSize.Set(size) })
	// 最后一项把字号加倍：栏宽跟着加倍，每行字数不变。
	for _, tc := range []struct {
		width              string
		font, window, want float32
	}{{"standard", 13, 1800, 736}, {"standard", 13, 1000, 660}, {"narrow", 13, 1800, 640}, {"wide", 13, 1800, 928}, {"full", 13, 1800, 0}, {"standard", 26, 2400, 1472}} {
		kit.ChatWidth.Set(tc.width)
		r := newRig(t, tc.window, 760)
		r.ready(sessionOne)
		r.open("s1", 1, RowData{Key: "label", Kind: "label", Text: "消息", Turn: "m"})
		r.state("s1", func(*SessionState) {})
		// 载入工作区时会套用保存的字号，之后再改。
		kit.FontSize.Set(tc.font)
		r.settle()
		r.Advance(time.Second)
		info, ok := r.AccessByRole(ui.RoleGroup, "消息来源")
		if tc.want == 0 {
			// 全宽时不设上限，对话列随主区域铺开。
			if tc.want = info.Bounds.W; tc.want <= 960 {
				t.Fatalf("full width: column %.1f should exceed the widest preset", tc.want)
			}
		}
		if !ok || info.Bounds.W != tc.want {
			t.Fatalf("window %.0f: column %.1f, want %.1f", tc.window, info.Bounds.W, tc.want)
		}
		// 输入框外框（内边距 14 + 边框 1）应与对话列左右精确对齐。
		input, ok := r.AccessNamed("任务输入")
		if !ok {
			t.Fatalf("window %.0f: missing composer input", tc.window)
		}
		compLeft := input.Bounds.X - 15
		compRight := input.Bounds.X + input.Bounds.W + 15
		chatLeft := info.Bounds.X
		chatRight := info.Bounds.X + info.Bounds.W
		if diff := compLeft - chatLeft; diff < -1 || diff > 1 {
			t.Fatalf("window %.0f: composer left %.1f != chat left %.1f", tc.window, compLeft, chatLeft)
		}
		if diff := compRight - chatRight; diff < -1 || diff > 1 {
			t.Fatalf("window %.0f: composer right %.1f != chat right %.1f", tc.window, compRight, chatRight)
		}
	}
}
