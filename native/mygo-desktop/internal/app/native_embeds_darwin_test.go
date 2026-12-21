package app

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 只有独立的 WebKit 回放进程才运行原生事件循环。普通用例仍使用无窗口的 Tester。
func TestMain(m *testing.M) {
	root := os.Getenv("BINY_MYGO_EMBED_ROOT")
	if root == "" {
		os.Exit(m.Run())
	}
	mygo.App.SetPath(mygo.PathUserData, filepath.Join(root, "ui"))
	mygo.App.SetActivationPolicy(mygo.ActivationPolicyProhibited)
	mygo.App.OnWindowAllClosed(func() {})
	result := make(chan int, 1)
	mygo.App.WhenReady(func() { go func() { result <- m.Run(); mygo.App.Quit() }() })
	if err := mygo.App.Run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	os.Exit(<-result)
}

func TestNativeEmbeddedFrames(t *testing.T) {
	root := os.Getenv("BINY_MYGO_EMBED_ROOT")
	if root == "" {
		t.Skip("由 mygo-bridge-embeds.test.ts 提供离线文档")
	}
	for _, name := range []string{"interactive", "incomplete", "music", "card"} {
		t.Run(name, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join(root, name+".html"))
			if err != nil {
				t.Fatal(err)
			}
			// 只在外层加入监听器，不更改 srcdoc、沙盒权限和初始化消息。
			document := strings.Replace(string(raw), "<script>", `<script>
window.errors=[];
addEventListener("error",e=>errors.push(e.message));
addEventListener("securitypolicyviolation",e=>errors.push([e.violatedDirective,e.blockedURI]));
window.probe={prepared:0,height:0,clicked:false};
addEventListener("message",({data,source})=>{
 if(source!==document.querySelector("iframe").contentWindow) return;
 if(data.type==="widget-resize")probe.height=Math.max(probe.height,data.height);
 if(data.kind==="pattern-state"&&data.state==="ready")probe.prepared++;
 if(data.type==="test-drawn"&&data.untrusted)probe.clicked=true;
});
`, 1)
			web := make(chan *mygo.WebView, 1)
			failed := make(chan error, 1)
			var win *mygo.Window
			snapshots := make(chan widgetAction, 8)
			width := 468
			if raw := os.Getenv("BINY_MYGO_EMBED_WIDTH"); raw != "" {
				if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
					width = parsed
				}
			}
			mygo.RunOnMain(func() {
				s := &Store{post: func(fn func()) {
					mygo.RunOnMain(func() {
						if !win.IsDestroyed() {
							win.Update(fn)
						}
					})
				}}
				s.platform.NewPage = func(options mygo.WebViewOptions) (*mygo.WebView, error) {
					v, e := win.NewWebView(options)
					if e != nil {
						failed <- e
					} else {
						web <- v
					}
					return v, e
				}
				win = mygo.NewWindow(mygo.WindowOptions{Title: "MyGo render test", Hidden: true, Width: width, Height: 360, Content: ui.View(func() {
					var host *widgetHost
					if name == "card" {
						host = newWidgetHost(true)
						ui.Watch(func() widgetAction {
							if host.height.Get() != 128 {
								return widgetAction{}
							}
							return host.action.Get()
						}, func(a, _ widgetAction) {
							if a.ID > 0 {
								snapshots <- a
							}
						})
					}
					ui.Column().Style(st.Width(st.Fill)).Children(func() { s.embeddedPage(document, 300, host) })
				})})
				if name == "card" {
					win.SetIgnoreMouseEvents(true)
					win.SetOpacity(0)
					win.ShowInactive()
				}
			})

			var view *mygo.WebView
			select {
			case view = <-web:
			case e := <-failed:
				t.Fatal(e)
			case <-time.After(15 * time.Second):
				t.Fatal("WebView 未创建")
			}
			defer win.Destroy()
			if name == "card" {
				select {
				case a := <-snapshots:
					if a.Type != "send-prompt" || a.Text != "继续检查请求记录" {
						t.Fatal("卡片请求错误", a)
					}
				case <-time.After(8 * time.Second):
					detail, _ := view.Page().Eval("JSON.stringify([window.innerWidth,window.innerHeight,document.title,window.widgetState,window.errors])")
					t.Fatal("未接收卡片操作或高度", detail)
				}
				for deadline := time.Now().Add(4 * time.Second); time.Now().Before(deadline); {
					h, _ := mygo.EvalAs[string](view.Page(), "String(window.innerHeight)")
					if h == "128" {
						data, err := view.CapturePage()
						if err != nil {
							t.Fatal(err)
						}
						if err = os.WriteFile(filepath.Join(root, "mygo.png"), data, 0600); err != nil {
							t.Fatal(err)
						}
						return
					}
					time.Sleep(50 * time.Millisecond)
				}
				actual, _ := mygo.EvalAs[string](view.Page(), "JSON.stringify([window.innerWidth,window.innerHeight,document.title,window.widgetState])")
				t.Fatal("原生页面高度未随内容变化", actual)
			}
			type state struct {
				Prepared, Height int
				Clicked          bool
			}
			var got state
			for deadline := time.Now().Add(12 * time.Second); time.Now().Before(deadline); {
				raw, evalErr := mygo.EvalAs[string](view.Page(), "JSON.stringify(window.probe)")
				if evalErr != nil || raw == "" {
					time.Sleep(50 * time.Millisecond)
					continue
				}
				err = json.Unmarshal([]byte(raw), &got)
				if err == nil {
					switch name {
					case "interactive":
						if got.Clicked && got.Height > 0 {
							return
						}
					case "incomplete":
						if got.Height > 0 {
							if got.Clicked {
								t.Fatal("未完成内容执行了脚本")
							}
							return
						}
					case "music":
						if got.Prepared >= 2 {
							return
						}
					}
				}
				time.Sleep(50 * time.Millisecond)
			}
			detail, _ := view.Page().Eval(`JSON.stringify([document.readyState,document.body?.innerHTML.slice(0,150),location.href,window.errors,window.probe,document.querySelector("iframe")?.srcdoc.length])`)
			t.Fatalf("原生沙盒未就绪 %+v %v %v", got, err, detail)
		})
	}
}
