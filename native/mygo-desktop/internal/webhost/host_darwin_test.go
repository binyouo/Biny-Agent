package webhost

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestMain(m *testing.M) {
	code := 0
	go func() {
		ready := make(chan struct{})
		mygo.App.WhenReady(func() { close(ready) })
		<-ready
		code = m.Run()
		mygo.App.Quit()
	}()
	mygo.App.OnWindowAllClosed(func() {})
	if err := mygo.App.Run(); err != nil {
		fmt.Println(err)
		os.Exit(1)
	}
	os.Exit(code)
}

type event struct {
	name    string
	payload map[string]any
}

type fixture struct {
	t      *testing.T
	host   *Host
	events chan event
	seen   []event
}

func newFixture(t *testing.T) *fixture {
	f := &fixture{t: t, events: make(chan event, 1000)}
	f.host = New(func(name string, payload map[string]any) { f.events <- event{name, payload} })
	t.Cleanup(func() {
		done := make(chan struct{})
		mygo.RunOnMain(func() { f.host.Reset(); close(done) })
		<-done
	})
	return f
}

func (f *fixture) start(op string, params map[string]any) chan error {
	f.t.Helper()
	body, err := json.Marshal(params)
	if err != nil {
		f.t.Fatal(err)
	}
	out := make(chan error, 1)
	mygo.RunOnMain(func() {
		f.host.Call(op, body, func(value any, err error) { params["result"] = value; out <- err })
	})
	return out
}

func (f *fixture) call(op string, params map[string]any) any {
	f.t.Helper()
	select {
	case err := <-f.start(op, params):
		if err != nil {
			f.t.Fatalf("%s：%v", op, err)
		}
	case <-time.After(8 * time.Second):
		f.t.Fatalf("%s 没有返回", op)
	}
	return params["result"]
}

// wait 等到符合条件的事件，之前的事件都算已经看过。
func (f *fixture) wait(what string, match func(event) bool) event {
	f.t.Helper()
	timeout := time.After(8 * time.Second)
	for {
		select {
		case e := <-f.events:
			f.seen = append(f.seen, e)
			if match(e) {
				return e
			}
		case <-timeout:
			f.t.Fatalf("没有等到%s，已收到 %v", what, f.seen)
		}
	}
}

func reason(want string) func(event) bool {
	return func(e event) bool { return e.name == "page.state" && e.payload["reason"] == want }
}

func named(name string) func(event) bool { return func(e event) bool { return e.name == name } }

func TestPage(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/from":
			http.Redirect(w, r, "/missing", http.StatusFound)
		case "/missing":
			http.SetCookie(w, &http.Cookie{Name: "a", Value: "b", HttpOnly: true, Path: "/"})
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `<title>没有</title><body style="margin:0;background:#f00"><div style="height:3000px;width:100%"></div><div style="height:100px;background:#00f"></div>`)
		}
	}))
	defer server.Close()
	f := newFixture(t)
	f.call("page.create", map[string]any{"id": "p", "session": map[string]any{"key": "test"}, "width": 1000, "height": 700})
	f.call("page.load", map[string]any{"id": "p", "url": server.URL + "/from"})
	f.wait("开始", reason("start"))
	f.wait("重定向", reason("redirect"))
	if e := f.wait("状态码", named("page.status")); e.payload["code"] != 404 {
		t.Fatal(e)
	}
	if e := f.wait("完成", func(e event) bool { return e.name == "page.state" && e.payload["title"] == "没有" }); !strings.HasSuffix(e.payload["url"].(string), "/missing") {
		t.Fatal(e)
	}
	// CSP 不影响执行，承诺会等到结果，异常带着原因。
	if v := f.call("page.eval", map[string]any{"id": "p", "code": "Promise.resolve([innerWidth, innerHeight, document.visibilityState].join())"}); v != "1000,700,visible" {
		t.Fatal(v)
	}
	if err := <-f.start("page.eval", map[string]any{"id": "p", "code": "nope.x"}); err == nil || !strings.Contains(err.Error(), "nope") {
		t.Fatal(err)
	}
	f.call("page.eval", map[string]any{"id": "p", "code": "history.pushState(0, '', '/next')"})
	f.wait("页内跳转", func(e event) bool {
		return e.name == "page.state" && strings.HasSuffix(e.payload["url"].(string), "/next") && e.payload["canGoBack"] == true
	})

	data, _ := base64.StdEncoding.DecodeString(f.call("page.capture", map[string]any{"id": "p", "clip": map[string]any{"x": 0, "y": 2900, "width": 1000, "height": 200}}).(string))
	picture, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	size := picture.Bounds()
	if size.Dx() != size.Dy()*5 || size.Dx() < 1000 {
		t.Fatal(size)
	}
	if r, _, b, _ := picture.At(10, size.Dy()-10).RGBA(); r > 0x4000 || b < 0x8000 {
		t.Fatal("整页截图没有画到最下面", r, b)
	}
	if v := f.call("page.eval", map[string]any{"id": "p", "code": "innerHeight"}); v != 700.0 {
		t.Fatal(v)
	}

	cookies := f.call("session.cookies", map[string]any{"session": map[string]any{"key": "test"}}).([]cookie)
	if len(cookies) != 1 || cookies[0].Value != "b" || !cookies[0].HTTPOnly {
		t.Fatal(cookies)
	}
	if others := f.call("session.cookies", map[string]any{"session": map[string]any{"key": "other"}}).([]cookie); len(others) != 0 {
		t.Fatal(others)
	}
}

func TestDialogs(t *testing.T) {
	f := newFixture(t)
	f.call("page.create", map[string]any{"id": "p", "session": map[string]any{"key": "test"}, "width": 800, "height": 600})
	f.call("page.html", map[string]any{"id": "p", "html": "<title>x</title><button>1</button>", "base": "https://example.test/"})
	f.wait("完成", reason("finish"))
	for _, c := range []struct {
		code, text string
		accept     bool
		want       any
	}{
		{"confirm('一')", "", true, true}, {"confirm('一')", "", false, false},
		{"prompt('一', '默认')", "回答", true, "回答"}, {"prompt('一')", "", false, nil}, {"alert('一')", "", true, nil},
	} {
		params := map[string]any{"id": "p", "code": c.code}
		result := f.start("page.eval", params)
		e := f.wait("弹窗", named("page.dialog"))
		if e.payload["message"] != "一" {
			t.Fatal(e)
		}
		f.call("page.dialog", map[string]any{"id": "p", "token": e.payload["token"], "accept": c.accept, "text": c.text})
		if err := <-result; err != nil || params["result"] != c.want {
			t.Fatalf("%s 得到 %v %v", c.code, params["result"], err)
		}
	}
	// 关闭停在弹窗上的网页不能卡住。
	f.start("page.eval", map[string]any{"id": "p", "code": "confirm('二')"})
	f.wait("弹窗", named("page.dialog"))
	f.call("page.close", map[string]any{"id": "p"})
	f.wait("关闭", named("page.closed"))
}

func TestWindow(t *testing.T) {
	f := newFixture(t)
	f.call("page.create", map[string]any{"id": "p", "session": map[string]any{"key": "test"}, "width": 800, "height": 600})
	f.call("page.html", map[string]any{"id": "p", "html": "<title>x</title>", "base": ""})
	f.wait("完成", reason("finish"))
	size := func(want string) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for {
			v := f.call("page.eval", map[string]any{"id": "p", "code": "innerWidth+'x'+innerHeight+' '+document.visibilityState"})
			if v == want {
				return
			}
			if time.Now().After(deadline) {
				t.Fatalf("网页大小是 %v，应为 %s", v, want)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	size("800x600 visible")
	x, y := testCorner()
	f.call("window.create", map[string]any{"id": "w", "page": "p", "bounds": map[string]any{"x": x, "y": y, "width": 420, "height": 320}, "placed": true, "frameless": true, "show": true, "opacity": 0.01, "resizable": true, "movable": true})
	size("420x320 visible")
	f.call("window.destroy", map[string]any{"id": "w"})
	f.wait("窗口关闭", named("window.closed"))
	// 窗口关掉后网页还在，回到原来的大小继续运行。
	size("800x600 visible")
	f.call("window.create", map[string]any{"id": "w2", "page": "p", "bounds": map[string]any{"x": x, "y": y, "width": 400, "height": 300}, "placed": true, "frameless": true, "show": true, "opacity": 0.01})
	size("400x300 visible")
}

// testCorner 选一块不是主屏的显示器，不挡着正在用电脑的人。
func testCorner() (int, int) {
	corner := make(chan mygo.Rectangle, 1)
	mygo.RunOnMain(func() {
		best := mygo.Screen.PrimaryDisplay().WorkArea
		for _, d := range mygo.Screen.Displays() {
			if !d.Primary {
				best = d.WorkArea
			}
		}
		corner <- best
	})
	area := <-corner
	return area.X + 20, area.Y + 20
}
