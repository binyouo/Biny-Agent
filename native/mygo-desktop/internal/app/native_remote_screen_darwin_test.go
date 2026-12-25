package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

type screenBackend struct {
	document string
	requests chan string
}

func (b *screenBackend) Retry() {}

func (b *screenBackend) Call(_ context.Context, op string, in, out any) error {
	switch op {
	case "remote.page":
		body, _ := json.Marshal(params{"document": b.document})
		return json.Unmarshal(body, out)
	case "remote.screen":
		for _, request := range in.(params)["requests"].([]params) {
			body, _ := json.Marshal(request["input"])
			b.requests <- string(body)
		}
	}
	return nil
}

// 真实 WebKit 里的画面区：页面能找到所属窗口，截图能显示并确认，操作按顺序交回。
func TestNativeRemoteScreen(t *testing.T) {
	root := os.Getenv("BINY_MYGO_EMBED_ROOT")
	if root == "" {
		t.Skip("由 mygo-bridge-embeds.test.ts 提供离线文档")
	}
	document, err := os.ReadFile(filepath.Join(root, "remote-screen.html"))
	if err != nil {
		t.Fatal(err)
	}
	backend := &screenBackend{document: string(document), requests: make(chan string, 64)}
	var win *mygo.Window
	var client *RemoteClient
	post := func(fn func()) {
		mygo.RunOnMain(func() {
			if win != nil && !win.IsDestroyed() {
				win.Update(fn)
			} else {
				fn()
			}
		})
	}
	// read 在界面线程读取状态。
	read := func(get func() bool) bool {
		result := make(chan bool, 1)
		mygo.RunOnMain(func() { result <- get() })
		return <-result
	}
	wait := func(what string, done func() bool) {
		t.Helper()
		for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(30 * time.Millisecond) {
			if read(done) {
				return
			}
		}
		t.Fatalf("没有等到%s", what)
	}
	next := func() map[string]any {
		t.Helper()
		select {
		case body := <-backend.requests:
			var input map[string]any
			_ = json.Unmarshal([]byte(body), &input)
			return input
		case <-time.After(10 * time.Second):
			t.Fatal("没有等到请求")
			return nil
		}
	}
	mygo.RunOnMain(func() {
		main := NewStore(backend, desk.OpenPrefs(""), Platform{}, post)
		main.phase.Set(bridge.Ready)
		clients := NewRemoteClients(main, backend, func(opened *RemoteClient) RemoteWindow {
			client = opened
			win = mygo.NewWindow(mygo.WindowOptions{Title: "MyGo remote test", Width: 460, Height: 640, Hidden: true, Content: ui.View(opened.View)})
			return RemoteWindow{Focus: func() {}, SetTitle: func(string) {}, SetFullScreen: func(bool) {}, NewPage: win.NewWebView}
		})
		clients.open("biny://connect?test")
		win.SetIgnoreMouseEvents(true)
		win.SetOpacity(0)
		win.SetAlwaysOnTop(true) // 窗口被完全挡住时框架暂停布局和绘制
		win.ShowInactive()
		win.Update(func() {
			client.receive([]byte(`{"kind":"connected","hostName":"Studio Mac","relay":"relay.example"}`))
			client.openScreen()
		})
	})
	defer func() { win.Destroy() }()
	screen := func() *remoteScreen { return client.screen.Peek() }
	wait("画面区就绪", func() bool { return screen() != nil && screen().ready.Peek() })

	post(func() { screen().start(screenDesktop) })
	if input := next(); input["method"] != "screen.start" {
		t.Fatalf("开始请求：%#v", input)
	}
	const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
	post(func() {
		screen().push([]byte(`{"t":"screen","seq":7,"label":"整个桌面","image":{"mimeType":"image/png","dataBase64":"` + pixel + `"}}`))
	})
	if input := next(); input["method"] != "screen.ack" || input["seq"] != 7.0 {
		t.Fatalf("应确认收到的截图：%#v", input)
	}
	wait("截图显示", func() bool { return screen().shown.Peek() })
	wait("画面大小", func() bool { return screen().view != nil })

	var web *mygo.WebView
	read(func() bool { web = screen().web.Peek(); return true })
	if _, err := web.Page().Eval(`(()=>{const keys=document.querySelector("textarea");
for(const text of ["一","二","三"]){keys.value=text;keys.dispatchEvent(new InputEvent("input"))}
const box=document.documentElement.getBoundingClientRect();
document.body.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,clientX:box.width/2,clientY:box.height/2,detail:1}));
window.dispatchEvent(new MouseEvent("mouseup",{clientX:box.width/2,clientY:box.height/2}))})()`); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"一", "二", "三", "down", "up"} {
		input := next()
		event, _ := input["event"].(map[string]any)
		if input["method"] != "screen.input" || event["text"] != want && event["kind"] != want {
			t.Fatalf("操作顺序不对，应为 %s：%#v", want, input)
		}
	}
	rtc, err := mygo.EvalAs[string](web.Page(), "typeof RTCPeerConnection")
	if err != nil || rtc != "function" {
		t.Fatalf("画面区不能建立实时画面：%q %v", rtc, err)
	}

	page := web.Page()
	post(client.leaveScreen)
	if input := next(); input["method"] != "screen.stop" {
		t.Fatalf("离开时应结束画面：%#v", input)
	}
	wait("画面区释放", func() bool { _, open := remoteScreenPages.Load(page); return !open && web.IsDestroyed() })
}
