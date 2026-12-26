package app

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
)

const testLink = "biny://connect?v=1&relay=wss%3A%2F%2Frelay.example&code=SECRET"

// remoteRig 是主窗口加一个远程窗口，两边共用同一个后台和任务队列。
type remoteRig struct {
	*rig
	main    *rig
	clients *RemoteClients
	remote  *RemoteClient
	titles  []string
	full    []bool
	focused int
	seq     int
}

func newRemoteRig(t *testing.T) *remoteRig {
	t.Helper()
	main := newRig(t, 1100, 800)
	q := &remoteRig{main: main}
	q.clients = NewRemoteClients(main.store, main.backend, func(client *RemoteClient) RemoteWindow {
		q.remote = client
		return RemoteWindow{Focus: func() { q.focused++ }, SetTitle: func(title string) { q.titles = append(q.titles, title) }, SetFullScreen: func(on bool) {
			q.full = append(q.full, on)
			client.FullScreenChanged(on)
		}}
	})
	main.ready(sessionOne)
	q.push(map[string]any{"type": "desktop", "method": "remoteClientWindow", "payload": params{"link": testLink}})
	q.rig = &rig{t: t, posts: main.posts, backend: main.backend, store: q.remote.chat, Tester: ui.NewTester(q.remote.View, 460, 760)}
	t.Cleanup(func() { q.clients.Close(); q.Tester.Close() })
	q.settle()
	return q
}

func (q *remoteRig) push(value any) {
	body, _ := json.Marshal(value)
	event := DecodeEvent(body)
	q.main.store.OnEvent(event)
	q.clients.OnEvent(event)
	q.main.Frame()
	if q.rig != nil {
		q.settle()
	}
}

func (q *remoteRig) event(kind string, extra params) {
	event := params{"type": "remote", "window": q.remote.id, "kind": kind}
	for key, value := range extra {
		event[key] = value
	}
	q.push(event)
}

// respond 让 remote.request 按方法给出不同结果。
func (q *remoteRig) requests(method string) []map[string]any {
	var found []map[string]any
	for _, call := range q.backend.named("remote.request") {
		if input := call.Params["input"].(map[string]any); input["method"] == method {
			found = append(found, input)
		}
	}
	return found
}

func (q *remoteRig) connect(rtc bool) {
	q.backend.set("remote.request", params{"items": []params{{"id": "p1", "name": "Demo", "path": "/work/demo"}}})
	q.event("connected", params{"hostName": "Studio Mac", "relay": "relay.example", "screenRtc": rtc})
}

func (q *remoteRig) chat(rows ...RowData) {
	q.backend.set("remote.request", params{"items": []params{{"id": "s1", "title": "Earlier work"}}, "nextCursor": "c2"})
	q.click("Demo")
	q.click("Earlier work")
	q.frame(rows...)
}

func (q *remoteRig) frame(rows ...RowData) {
	q.seq++
	q.push(map[string]any{"type": "timeline", "projectId": q.remote.projectID("p1"), "sessionId": "s1", "view": 1, "seq": 1, "reset": true, "stored": true, "rows": rows})
}

func (q *remoteRig) session(busy bool) {
	state := params{"type": "session", "projectId": q.remote.projectID("p1"), "sessionId": "s1", "view": 1, "busy": busy, "externalAgent": true}
	if busy {
		state["runId"] = "r1"
	}
	q.push(state)
}

func (q *remoteRig) typeDraft(text string) {
	q.remote.draft.Set(text)
	q.settle()
}

var remoteTurn = []RowData{
	{Key: "m1/user", Kind: "user", Text: "Earlier question", MessageID: "m1", Turn: "m1"},
	{Key: "a1", Kind: "assistant", Text: "Earlier answer", MessageID: "a1", Turn: "m1", Done: true},
	{Key: "f1", Kind: "footer", MessageID: "a1", Turn: "m1", CanRetry: true, Done: true},
}

func TestRemoteWindowConversation(t *testing.T) {
	q := newRemoteRig(t)
	// 链接只进入连接请求，不显示在窗口里。
	if sent := q.backend.named("remote.connect"); len(sent) != 1 || sent[0].Params["link"] != testLink || sent[0].Params["window"] != q.remote.id {
		t.Fatalf("应当立即用链接连接：%#v", sent)
	}
	q.want("连接到 Biny")
	q.connect(false)
	q.want("Demo")
	q.want("/work/demo")
	q.want("Studio Mac · relay.example · 端到端加密")
	if !slices.Contains(q.titles, "Biny 远程 · Studio Mac") {
		t.Errorf("窗口标题：%q", q.titles)
	}
	q.shot("remote-projects")

	q.chat(remoteTurn...)
	q.want("Earlier answer")
	q.shot("remote-chat")
	if q.main.has("Earlier answer") {
		t.Error("远程会话不应出现在主窗口")
	}
	for _, label := range []string{"添加回应", "编辑消息", "重新生成", "引用消息"} {
		q.wantNo(label)
	}
	q.click("回复操作")
	q.want("复制为 Markdown")
	for _, label := range []string{"执行详情", "复制整个会话", "引用消息", "查看引用来源"} {
		q.wantNo(label)
	}
	q.Key(0, ui.KeyEscape)
	q.settle()

	q.click("显示更早的消息")
	if sent := q.backend.named("session.earlier"); len(sent) != 1 || sent[0].Params["projectId"] != q.remote.projectID("p1") {
		t.Fatalf("更早消息：%#v", sent)
	}

	q.backend.holdOp("send")
	q.typeDraft("Run checks")
	q.click("发送")
	sent := q.backend.named("send")
	if len(sent) != 1 || sent[0].Params["text"] != "Run checks" || sent[0].Params["messageId"] == "" || sent[0].Params["sessionId"] != "s1" {
		t.Fatalf("发送内容不对：%#v", sent)
	}
	if q.remote.draft.Peek() != "Run checks" {
		t.Error("主机收下之前应保留草稿")
	}
	q.remote.send()
	q.settle()
	if len(q.backend.named("send")) != 1 {
		t.Error("等待回执时不应重复发送")
	}
	sent[0].reply <- response{err: errors.New("暂时无法确认这条消息是否送达")}
	q.settle()
	q.want("暂时无法确认这条消息是否送达")
	if q.remote.draft.Peek() != "Run checks" {
		t.Error("失败后应保留草稿")
	}
	q.remote.send()
	q.settle()
	q.backend.named("send")[1].reply <- response{value: params{"accepted": true}}
	q.settle()
	if q.remote.draft.Peek() != "" {
		t.Error("主机收下后应清空草稿")
	}
	q.wantNo("暂时无法确认这条消息是否送达")

	q.session(true)
	q.typeDraft("Later")
	q.remote.send()
	q.settle()
	if len(q.backend.named("send")) != 2 || q.remote.draft.Peek() != "Later" {
		t.Error("运行中只能提前编辑，不能发送")
	}
	q.click("停止")
	if stops := q.backend.named("run.stop"); len(stops) != 1 || stops[0].Params["runId"] != "r1" {
		t.Fatalf("停止请求：%#v", stops)
	}

	q.click("返回")
	q.want("新建会话")
	if closed := q.backend.named("session.close"); len(closed) != 1 {
		t.Fatalf("离开会话应关闭订阅：%#v", closed)
	}
	q.backend.set("remote.request", params{"items": []params{{"id": "s1", "title": "Earlier work"}, {"id": "s2", "title": "Second"}}})
	q.click("加载更多")
	if pages := q.requests("sessions"); pages[len(pages)-1]["cursor"] != "c2" {
		t.Fatalf("下一页：%#v", pages)
	}
	if items := q.remote.sessions.items.Peek(); len(items) != 2 {
		t.Fatalf("重复的会话应只保留一条：%#v", items)
	}
	q.backend.set("remote.request", params{"sessionId": "s9"})
	q.click("新建会话")
	if created := q.requests("create"); len(created) != 1 || created[0]["projectId"] != "p1" {
		t.Fatalf("新建会话：%#v", created)
	}
	if page := q.remote.page.Peek(); page.sessionID != "s9" {
		t.Fatalf("应打开新会话：%#v", page)
	}
	// 本机的读取和操作不会对着远程会话发出。
	for _, op := range []string{"composer.catalog", "planProjection", "recipeSuggestions", "session.open"} {
		for _, call := range q.backend.named(op) {
			project, _ := call.Params["projectId"].(string)
			if len(call.Args) > 0 {
				project, _ = call.Args[0].(string)
			}
			if op != "session.open" && strings.HasPrefix(project, "remote:") {
				t.Errorf("%s 不应发往远程会话", op)
			}
		}
	}
}

// 离开会话后才失败的发送要有提示，写好的文字留在那个会话里。
func TestRemoteWindowKeepsDraftsPerSession(t *testing.T) {
	q := newRemoteRig(t)
	q.connect(false)
	q.chat(remoteTurn...)
	q.backend.holdOp("send")
	q.typeDraft("Unsent work")
	q.click("发送")
	q.click("返回")
	q.want("新建会话")
	q.backend.named("send")[0].reply <- response{err: errors.New("主机拒绝了这条消息")}
	q.settle()
	q.want("主机拒绝了这条消息")
	if q.remote.draft.Peek() == "Unsent work" && q.remote.page.Peek().kind == remoteChat {
		t.Fatal("应停留在会话列表")
	}
	q.backend.set("remote.request", params{"items": []params{{"id": "s1", "title": "Earlier work"}, {"id": "s2", "title": "Second"}}})
	q.click("Earlier work")
	if q.remote.draft.Peek() != "Unsent work" {
		t.Fatalf("回到会话后草稿丢失：%q", q.remote.draft.Peek())
	}
}

// 新建会话的答复迟到时，不能把已经离开的用户拉进别的项目。
func TestRemoteWindowIgnoresLateNewSession(t *testing.T) {
	q := newRemoteRig(t)
	q.connect(false)
	q.backend.set("remote.request", params{"items": []params{{"id": "s1", "title": "Earlier work"}}})
	q.click("Demo")
	q.backend.holdOp("remote.request")
	q.click("新建会话")
	creating := q.backend.named("remote.request")
	q.remote.back()
	q.settle()
	creating[len(creating)-1].reply <- response{value: params{"sessionId": "s9"}}
	q.settle()
	if page := q.remote.page.Peek(); page.kind != remoteProjects {
		t.Fatalf("不应打开已经放弃的新会话：%+v", page)
	}
}

func TestRemoteWindowReconnect(t *testing.T) {
	saved := remoteRetryDelays
	remoteRetryDelays = []time.Duration{time.Hour, time.Hour}
	defer func() { remoteRetryDelays = saved }()
	q := newRemoteRig(t)
	q.connect(false)
	q.chat(remoteTurn...)
	opens := len(q.backend.named("session.open"))
	q.typeDraft("保留的草稿")
	q.event("closed", params{"reason": "中继断开了连接。"})
	q.want("中继断开了连接。 未完成的操作不会自动重发。正在准备自动重连…")
	q.want("Earlier answer")
	q.shot("remote-offline")
	q.remote.send()
	q.settle()
	if len(q.backend.named("send")) != 0 {
		t.Error("断线时不能发送")
	}
	q.backend.set("remote.connect", errors.New("连接主机超时"))
	q.click("重新连接")
	q.want("连接主机超时")
	q.wantNo("正在准备自动重连…")
	q.remote.connect(2)
	q.settle()
	q.want("正在准备自动重连…")
	q.remote.connect(3)
	q.settle()
	q.wantNo("正在准备自动重连…")

	q.connect(false)
	q.wantNo("连接主机超时")
	if got := len(q.backend.named("session.open")); got != opens+1 {
		t.Errorf("重连后应重新打开会话：%d → %d", opens, got)
	}
	if q.remote.draft.Peek() != "保留的草稿" || len(q.backend.named("send")) != 0 {
		t.Error("重连后保留草稿，不自动发送")
	}

	// 后台重启后自动接回原来的电脑，同一条链接不会再开一个窗口。
	connects := len(q.backend.named("remote.connect"))
	q.backend.set("remote.connect", nil)
	q.main.store.OnPhase(bridge.Restarting, nil)
	q.clients.OnPhase(bridge.Restarting)
	q.settle()
	q.want("后台正在重启")
	q.main.store.OnPhase(bridge.Ready, nil)
	q.clients.OnPhase(bridge.Ready)
	q.settle()
	if got := len(q.backend.named("remote.connect")); got != connects+1 {
		t.Errorf("后台就绪后应重新连接：%d → %d", connects, got)
	}
	q.push(map[string]any{"type": "desktop", "method": "remoteClientWindow", "payload": params{"link": testLink}})
	if len(q.clients.windows) != 1 || q.focused != 1 {
		t.Errorf("应复用已有窗口：%d 个，聚焦 %d 次", len(q.clients.windows), q.focused)
	}

	q.click("断开")
	q.click("取消")
	q.wantNo("确认断开")
	q.click("断开")
	q.click("确认断开")
	q.want("连接到 Biny")
	if len(q.backend.named("remote.disconnect")) != 1 {
		t.Error("应通知后台断开")
	}
	q.event("connected", params{"hostName": "迟到的主机"})
	q.want("连接到 Biny")
	if q.remote.input.Peek() != "" {
		t.Error("断开后不应留着配对链接")
	}
}

func TestRemoteWindowPairingFailure(t *testing.T) {
	q := newRemoteRig(t)
	q.backend.set("remote.connect", errors.New("配对链接无效。"))
	q.remote.connect(0)
	q.settle()
	q.want("配对链接无效。")
	q.shot("remote-pair")
	q.backend.set("remote.connect", nil)
	q.click("连接")
	q.connect(false)
	q.want("Demo")
	q.clients.Close()
	q.settle()
	if len(q.clients.windows) != 0 || len(q.backend.named("remote.disconnect")) != 1 {
		t.Error("关窗应断开连接")
	}
}

func (q *remoteRig) screenRequests() []map[string]any {
	var inputs []map[string]any
	for _, call := range q.backend.named("remote.screen") {
		for _, item := range call.Params["requests"].([]any) {
			request := item.(map[string]any)
			input := request["input"].(map[string]any)
			if key, ok := request["key"]; ok {
				input["key"] = key
			}
			inputs = append(inputs, input)
		}
	}
	return inputs
}

func TestRemoteScreen(t *testing.T) {
	q := newRemoteRig(t)
	q.connect(true)
	q.click("电脑画面")
	q.want("此窗口无法显示电脑画面。")
	screen := q.remote.screen.Peek()
	var commands []screenCommand
	screen.failure.Set("")
	screen.tell = func(command screenCommand) { commands = append(commands, command) }
	post := func(messages ...screenMessage) {
		screen.receive(messages)
		q.settle()
	}
	post(screenMessage{Type: "ready"})
	q.want("需要电脑上允许")
	q.shot("remote-screen-idle")

	q.click("开始")
	q.want("正在等电脑上允许远程控制…")
	start := q.screenRequests()[0]
	if start["method"] != "screen.start" || start["target"] != "desktop" || start["quality"] != "hd" || start["rtc"].(map[string]any)["audio"] != false {
		t.Fatalf("开始请求：%#v", start)
	}
	// 上一次开始的迟到回复不影响这一次。
	q.event("reply", params{"key": -1, "method": "screen.start", "error": "旧的失败"})
	q.wantNo("旧的失败")
	q.event("reply", params{"key": start["key"], "method": "screen.start", "result": params{"label": "整个桌面 1"}})
	if last := commands[len(commands)-1]; last.Type != "control" || !last.Control {
		t.Fatalf("开始后应允许操作：%#v", commands)
	}
	q.event("screen", params{"push": params{"t": "screen", "seq": 1, "image": params{"mimeType": "image/jpeg", "dataBase64": "AQID"}}})
	if last := commands[len(commands)-1]; last.Type != "push" || !strings.Contains(string(last.Push), "AQID") {
		t.Fatalf("截图应交给画面区：%#v", last)
	}
	post(screenMessage{Type: "picture", Shown: true})
	q.want("逐帧截图")
	q.want("点画面后可直接打字")

	// 前一批交到后台之前，后面的操作排队等待。
	q.backend.holdOp("remote.screen")
	before := len(q.backend.named("remote.screen"))
	post(screenMessage{Type: "request", Input: json.RawMessage(`{"method":"screen.input","event":{"kind":"text","text":"a"}}`)})
	post(screenMessage{Type: "request", Input: json.RawMessage(`{"method":"screen.input","event":{"kind":"text","text":"b"}}`)}, screenMessage{Type: "view", View: json.RawMessage(`{"w":800,"h":600}`)})
	held := q.backend.named("remote.screen")
	if len(held) != before+1 {
		t.Fatalf("应逐批发送：%d → %d", before, len(held))
	}
	q.backend.mu.Lock()
	q.backend.hold["remote.screen"] = false
	q.backend.mu.Unlock()
	held[before].reply <- response{}
	q.settle()
	sent := q.screenRequests()
	if tail := sent[len(sent)-2:]; tail[0]["event"].(map[string]any)["text"] != "b" || tail[1]["method"] != "screen.update" {
		t.Fatalf("顺序不对：%#v", tail)
	}

	q.event("reply", params{"method": "screen.input", "error": "电脑这边有人正在使用"})
	q.want("电脑这边有人正在使用")
	post(screenMessage{Type: "picture", Shown: true, Live: true})
	q.event("screen", params{"push": params{"t": "rtc", "kind": "stats", "stats": params{"codec": "H265", "fps": 30, "kbps": 4200, "rttMs": 12, "width": 1920, "height": 1080}}})
	q.want("整个桌面 1 · 1920×1080 · 30 帧 · 4.2 Mbps · H265 · 12 ms")
	q.shot("remote-screen-live")

	q.click("全屏")
	q.want("退出全屏")
	q.wantNo("重新开始")
	q.click("退出全屏")
	q.click("电脑声音")
	if commands[len(commands)-1].Type != "still" {
		t.Error("换声音期间应退回截图")
	}

	// 看着时换目标立即重新开始，只看窗口时不能操作。
	q.click("Biny 的窗口")
	sent = q.screenRequests()
	if last := sent[len(sent)-1]; last["method"] != "screen.start" || last["target"] != "agent" || last["view"].(map[string]any)["w"] != 800.0 || last["rtc"].(map[string]any)["audio"] != true {
		t.Fatalf("换目标：%#v", last)
	}
	q.event("reply", params{"key": sent[len(sent)-1]["key"], "method": "screen.start", "result": params{"label": "Safari"}})
	if last := commands[len(commands)-1]; last.Type != "control" || last.Control {
		t.Fatalf("查看窗口时不能操作：%#v", last)
	}
	q.event("screen", params{"push": params{"t": "screen.end", "reason": "agent_window_gone"}})
	q.want("Biny 已经不再操作这个窗口。")
	q.want("重新开始")

	q.click("重新开始")
	q.connect(true)
	q.want("与电脑的连接断开了。")
	q.click("重新开始")
	q.click("返回")
	q.want("Demo")
	sent = q.screenRequests()
	if sent[len(sent)-1]["method"] != "screen.stop" {
		t.Fatalf("离开时应结束画面：%#v", sent[len(sent)-1])
	}
}
