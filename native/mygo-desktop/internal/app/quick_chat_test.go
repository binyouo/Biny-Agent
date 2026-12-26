package app

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// quickRig 是主窗口加快速对话浮窗，两边共用同一个后台和任务队列。
type quickRig struct {
	*rig
	main    *rig
	quick   *QuickChat
	hidden  int
	raised  int
	through bool
	// picked 结束浮窗里打开的文件面板。
	picked func([]string)
}

func newQuickRig(t *testing.T) *quickRig {
	t.Helper()
	main := newRig(t, 1100, 800)
	main.backend.set("quickChatSettings", QuickSettings{InjectScreenContext: true})
	main.backend.set("quickChatRecaptureContext", frontApp("PROMPT"))
	main.ready(sessionOne, sessionTwo)
	q := &quickRig{main: main}
	q.quick = NewQuickChat(main.store, main.backend, QuickWindow{
		Hide: func() { q.hidden++ }, ShowMain: func() { q.raised++ }, SetClickThrough: func(on bool) { q.through = on },
		ChooseFiles: func(done func([]string)) { q.picked = done },
	})
	q.rig = &rig{t: t, posts: main.posts, backend: main.backend, store: q.quick.chat, Tester: ui.NewTester(q.quick.View, 600, 460)}
	t.Cleanup(func() { q.quick.Close(); q.Tester.Close() })
	q.quick.Opened()
	q.settle()
	return q
}

func frontApp(prompt string) params {
	return params{"frontApp": params{"pid": 42, "appName": "Safari", "windowTitle": "示例网页", "url": "https://example.com/a"}, "promptContext": prompt}
}

func (q *quickRig) push(value any) {
	body, _ := json.Marshal(value)
	event := DecodeEvent(body)
	q.main.store.OnEvent(event)
	q.quick.OnEvent(event)
	q.Frame()
	q.main.Frame()
}

func (q *quickRig) send(message string) {
	q.store.currentComposer().Prefill(message)
	q.settle()
	q.store.currentComposer().Send("")
	q.settle()
}

func TestQuickChatConversation(t *testing.T) {
	q := newQuickRig(t)
	q.want("Safari")
	q.want("example.com")
	q.want("在「示例项目」里回答")
	q.shot("quick-empty")
	q.main.open("s1", 1, RowData{Key: "m", Kind: "assistant", Text: "主窗口内容", Turn: "t", Done: true})

	q.backend.set("send", params{"sessionId": "s9", "runId": "r9"})
	q.send("这页讲了什么")
	sent := q.backend.named("send")
	if len(sent) != 1 || sent[0].Params["promptContext"] != "PROMPT" || sent[0].Params["window"] != "quick" || sent[0].Params["projectId"] != "p1" || sent[0].Params["sessionId"] != nil {
		t.Fatalf("发送内容不对：%#v", sent[0].Params)
	}
	opened := q.backend.named("session.open")
	if last := opened[len(opened)-1].Params; last["sessionId"] != "s9" || last["window"] != "quick" {
		t.Fatalf("浮窗应以自己的身份打开会话：%#v", last)
	}
	q.push(map[string]any{"type": "timeline", "projectId": "p1", "sessionId": "s9", "view": 2, "seq": 1, "reset": true, "rows": []RowData{
		{Key: sent[0].Params["messageId"].(string) + "/user", MessageID: sent[0].Params["messageId"].(string), Kind: "user", Text: "这页讲了什么", Turn: "t9"}, {Key: "a", Kind: "assistant", Text: "这是一份说明", Turn: "t9", Done: true},
	}})
	q.want("这是一份说明", "已附带前台上下文")
	q.shot("quick-answer")
	// 两个窗口各看各的会话。
	if q.main.has("这是一份说明") || !q.main.has("主窗口内容") {
		t.Error("快速对话的内容不应出现在主窗口")
	}
	if drafts := q.backend.named("draft.save"); len(drafts) != 0 {
		t.Errorf("快速对话不应写出草稿：%#v", drafts)
	}

	q.click("新建快速对话")
	closed := q.backend.named("session.close")
	if len(closed) != 1 || closed[0].Params["window"] != "quick" || closed[0].Params["sessionId"] != "s9" {
		t.Fatalf("新建对话应离开原会话：%#v", closed)
	}
	q.want("在「示例项目」里回答")
}

func TestQuickChatContextToggle(t *testing.T) {
	q := newQuickRig(t)
	q.backend.set("setQuickChatSettings", errors.New("磁盘已满"))
	q.click("不附带前台上下文")
	q.want("磁盘已满")
	if saved := q.backend.named("setQuickChatSettings"); len(saved) != 1 || saved[0].Args[0].(map[string]any)["injectScreenContext"] != false {
		t.Fatalf("保存的设置不对：%#v", saved)
	}
	q.send("只看文字")
	if _, attached := q.backend.named("send")[0].Params["promptContext"]; attached {
		t.Error("关闭附带后不应再发送前台内容")
	}
	q.wantNo("已附带前台上下文")
}

func TestQuickChatWindowBehaviour(t *testing.T) {
	q := newQuickRig(t)
	q.quick.Blurred()
	if q.hidden != 0 || q.through {
		t.Error("默认设置下失焦应保持原样")
	}
	q.main.store.client.Emit("quickChatSettings", json.RawMessage(`{"clickThrough":true}`))
	q.quick.Blurred()
	if !q.through || !q.quick.ClickThrough() {
		t.Error("环境模式下失焦应转为点击穿透")
	}
	q.quick.Opened()
	if q.through {
		t.Error("重新唤起应恢复鼠标操作")
	}
	q.main.store.client.Emit("quickChatSettings", json.RawMessage(`{"autoHideOnBlur":true,"clickThrough":true}`))
	q.quick.Blurred()
	if q.hidden != 1 {
		t.Error("失焦时应自动隐藏")
	}

	q.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s2"})
	q.settle()
	q.push(map[string]any{"type": "timeline", "projectId": "p1", "sessionId": "s2", "view": 3, "seq": 1, "reset": true, "rows": []RowData{}})
	q.click("在主窗口打开")
	opened := q.backend.named("session.open")
	last := opened[len(opened)-1].Params
	if q.raised != 1 || last["sessionId"] != "s2" || last["window"] != nil {
		t.Fatalf("应由主窗口打开同一个会话：%#v", last)
	}
}

// 文件面板会拿走浮窗的键盘。选文件期间不能按失焦收起，否则面板也一起消失。
func TestQuickChatFilePicker(t *testing.T) {
	q := newQuickRig(t)
	q.main.store.client.Emit("quickChatSettings", json.RawMessage(`{"autoHideOnBlur":true}`))
	q.backend.set("attachment.add", Attachment{Name: "a.txt", Path: "/data/a.txt", MimeType: "text/plain", Size: 12})
	q.click("添加附件")
	q.quick.Blurred()
	if q.hidden != 0 {
		t.Error("选择文件时浮窗不应收起")
	}
	q.picked([]string{"/tmp/a.txt"})
	q.settle()
	q.want("a.txt")
	q.click("添加附件")
	q.picked(nil)
	q.quick.Blurred()
	if q.hidden != 1 {
		t.Error("取消选择后应恢复按失焦收起")
	}
}

// 换到另一个应用后重新唤起，识别完成前发送的消息不带上一个应用的内容。
func TestQuickChatReopenDropsOldContext(t *testing.T) {
	q := newQuickRig(t)
	q.want("Safari")
	q.backend.holdOp("quickChatRecaptureContext")
	q.quick.Opened()
	q.settle()
	q.wantNo("Safari")
	q.send("这是什么")
	if _, attached := q.backend.named("send")[0].Params["promptContext"]; attached {
		t.Error("不应附带上一次唤起时的内容")
	}
}
