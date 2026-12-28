package webinput

import (
	"bytes"
	"fmt"
	"image/png"
	"os"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// 原生事件循环必须在主线程，用例在另一个 goroutine 上运行。窗口始终隐藏，不影响正在使用电脑的人。
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "biny-webinput-")
	if err != nil {
		panic(err)
	}
	mygo.App.SetPath(mygo.PathUserData, dir)
	mygo.App.SetActivationPolicy(mygo.ActivationPolicyProhibited)
	mygo.App.OnWindowAllClosed(func() {})
	result := make(chan int, 1)
	mygo.App.WhenReady(func() { go func() { result <- m.Run(); mygo.App.Quit() }() })
	if err := mygo.App.Run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	_ = os.RemoveAll(dir)
	os.Exit(<-result)
}

const page = `<!doctype html><meta charset=utf-8><style>body{margin:0;height:4000px}input,button{position:absolute;left:20px;width:200px;height:40px}</style>
<button style="top:20px">按钮</button><input style="top:80px"><script>
window.log=[];for(const t of ["mousedown","click","keydown","input","paste","contextmenu","wheel"])addEventListener(t,e=>log.push(t+(e.key?":"+e.key:"")+":"+e.isTrusted),{passive:true});
document.querySelector("button").onclick=()=>{document.title="clicked:"+navigator.userActivation.isActive}</script>`

func TestInputIsTrustedInAHiddenWindow(t *testing.T) {
	var view *mygo.WebView
	var win *mygo.Window
	ready := make(chan error, 1)
	mygo.RunOnMain(func() {
		win = mygo.NewWindow(mygo.WindowOptions{Title: "webinput", Hidden: true, Width: 600, Height: 400, Content: ui.View(func() {
			if view != nil {
				ui.WebView(view)
			}
		})})
		var err error
		view, err = win.NewWebView(mygo.WebViewOptions{Page: mygo.PageOptions{Untrusted: true}})
		ready <- err
	})
	if err := <-ready; err != nil {
		t.Fatal(err)
	}
	defer win.Destroy()
	view.Page().LoadHTML(page, "https://example.test/")
	eval := func(code string) string {
		got, err := mygo.EvalAs[string](view.Page(), code)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	until := func(code, want string) {
		t.Helper()
		got := ""
		for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
			if got = eval(code); got == want {
				return
			}
		}
		t.Errorf("%s = %q，应为 %q；记录 %s；尺寸 %s", code, got, want, eval("JSON.stringify(window.log||document.documentElement.outerHTML.slice(0,300))"), eval("innerWidth+'x'+innerHeight+' '+document.visibilityState"))
	}
	do := func(events ...Event) {
		t.Helper()
		result := make(chan error, 1)
		mygo.RunOnMain(func() {
			for _, event := range events {
				if err := Send(view.Page().NativeHandle(), event); err != nil {
					result <- err
					return
				}
			}
			result <- nil
		})
		if err := <-result; err != nil {
			t.Fatal(err)
		}
	}
	click := func(x, y float64, button int) {
		do(Event{Kind: MouseMove, X: x, Y: y}, Event{Kind: MouseDown, X: x, Y: y, Button: button}, Event{Kind: MouseUp, X: x, Y: y, Button: button})
	}
	until("String(!!window.log)", "true")
	parked := make(chan error, 1)
	mygo.RunOnMain(func() { parked <- Park(view.Page().NativeHandle(), 1180, 820) })
	if err := <-parked; err != nil {
		t.Fatal(err)
	}
	until("innerWidth+'x'+innerHeight+' '+document.visibilityState", "1180x820 visible")
	eval("window.frames_=0;(function tick(){window.frames_++;requestAnimationFrame(tick)})();''")
	until("frames_>10?'ok':String(frames_)", "ok")
	until("innerWidth>300?'ok':innerWidth+'x'+innerHeight", "ok")
	click(100, 40, 0)
	until("document.title", "clicked:true")
	click(100, 100, 0)
	until("document.activeElement.tagName", "INPUT")
	do(Event{Kind: InsertText, Text: "你好"}, Event{Kind: KeyDown, Key: "a", Text: "a"}, Event{Kind: KeyUp, Key: "a"})
	until("document.querySelector('input').value", "你好a")
	do(Event{Kind: KeyDown, Key: "Backspace"}, Event{Kind: KeyUp, Key: "Backspace"})
	until("document.querySelector('input').value", "你好")
	do(Event{Kind: Wheel, X: 300, Y: 200, DeltaY: 300})
	until("scrollY>200?'ok':String(scrollY)", "ok")
	click(300, 200, 1)
	until("String(log.includes('contextmenu:true'))", "true")
	until("String(log.length>5&&log.every(entry=>entry.endsWith(':true')))", "true")
	t.Log(eval("JSON.stringify(log)"))
	picture, err := view.CapturePage()
	if err != nil {
		t.Fatal(err)
	}
	config, err := png.DecodeConfig(bytes.NewReader(picture))
	if err != nil || config.Width < 1180 {
		t.Fatalf("截图不对：%v %v", config, err)
	}
	mygo.RunOnMain(func() { Unpark(view.Page().NativeHandle()); parked <- nil })
	<-parked
	until("document.querySelector('input').value", "你好")
}
