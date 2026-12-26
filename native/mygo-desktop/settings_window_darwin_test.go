package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/app"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/host"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/mainqueue"
)

// emptyBackend 只回答启动请求，其余返回空结果。
type emptyBackend struct{}

func (emptyBackend) Retry() {}
func (emptyBackend) Call(_ context.Context, op string, _, out any) error {
	if op != "bootstrap" || out == nil {
		return nil
	}
	return json.Unmarshal([]byte(`{"appearance":{"theme":"light","font":{"family":"system","size":13}},"sidebarWidth":260,"filePanelWidth":460}`), out)
}

// 原生窗口要求应用在主线程运行，测试放到后台执行。
func TestMain(m *testing.M) {
	root := os.Getenv("BINY_MYGO_EMBED_ROOT")
	if root == "" {
		os.Exit(m.Run())
	}
	mygo.App.SetPath(mygo.PathUserData, filepath.Join(root, "settings-ui"))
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

// 用真实窗口走一遍设置的打开、关闭和重新打开。窗口透明且不接收输入，应用不会到前台。
func TestNativeSettingsWindow(t *testing.T) {
	if os.Getenv("BINY_MYGO_EMBED_ROOT") == "" {
		t.Skip("由 mygo-bridge-embeds.test.ts 启动")
	}
	d := &desktop{}
	d.queue = mainqueue.New(d.dispatch)
	on := func(run func()) {
		done := make(chan struct{})
		mygo.RunOnMain(func() { defer close(done); run() })
		<-done
	}
	wait := func(what string, ok func() bool) {
		t.Helper()
		for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
			met := false
			on(func() { met = ok() })
			if met {
				return
			}
			if time.Now().After(deadline) {
				t.Errorf("没有等到%s", what)
				return
			}
		}
	}
	quiet := func(window *mygo.Window) {
		window.SetIgnoreMouseEvents(true)
		window.SetOpacity(0)
	}
	on(func() {
		d.store = app.NewStore(emptyBackend{}, desk.OpenPrefs(""), d.platform(host.Layout{}), func(fn func()) { d.queue.Post(fn) })
		d.window = mygo.NewWindow(mygo.WindowOptions{Title: "MyGo settings test", Width: 1000, Height: 700, Hidden: true, Content: ui.View(d.store.View)})
		quiet(d.window)
		d.window.ShowInactive()
		// 升级 MyGo 后刷新回调若改了名，调整窗口时的停顿会悄悄回来。
		if preventFrameStall(); mygoTick == 0 {
			t.Error("没有接管 MyGo 的刷新回调")
		}
		d.window.Update(func() { d.store.OnPhase(bridge.Ready, nil) })
	})
	open := func() (window *mygo.Window) {
		on(func() {
			d.store.OpenSettings("聊天")
			window = d.settingsWindow
			if window == nil {
				t.Error("没有建立设置窗口")
				return
			}
			quiet(window)
		})
		return window
	}

	first := open()
	if first == nil {
		return
	}
	if again := open(); again != first {
		t.Error("重复打开时应使用同一个窗口")
	}
	wait("设置窗口显示", first.IsVisible)
	on(func() {
		if !d.window.IsVisible() || d.store.ModalOpen() {
			t.Error("打开设置后主窗口应照常可用")
		}
		first.Close()
	})
	wait("设置窗口关闭", func() bool { return first.IsDestroyed() && !d.settingsOpen() && !d.store.SettingsOpen() })

	// 关掉主窗口后仍能单独打开设置，从设置里关闭也要收起窗口。
	on(func() { d.window.Destroy() })
	second := open()
	if second == nil || second == first {
		t.Error("关闭后应能重新打开")
		return
	}
	wait("设置窗口再次显示", second.IsVisible)
	on(func() { d.store.CloseSettings(func(bool) {}) })
	wait("从设置里关闭窗口", func() bool { return second.IsDestroyed() && !d.settingsOpen() })
	on(func() { d.store.Close() })
}
