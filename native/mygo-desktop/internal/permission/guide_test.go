package permission

import (
	"errors"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/egoist/mygo/ui"
)

type fake struct {
	mu      sync.Mutex
	status  Status
	calls   []string
	openErr error
}

func (f *fake) add(call string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, call)
}

func (f *fake) set(status Status) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.status = status
}

func (f *fake) log() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

func (f *fake) Status() (Status, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.status, nil
}

func (f *fake) Request(kind Kind) error { f.add("request " + string(kind)); return nil }
func (f *fake) Reset(kind Kind) error   { f.add("reset " + string(kind)); return nil }
func (f *fake) OpenSettings(kind Kind) error {
	f.add("settings " + string(kind))
	return f.openErr
}
func (f *fake) Bundle() string     { return "/Applications/Biny.app" }
func (f *fake) Reveal(path string) { f.add("reveal " + path) }
func (f *fake) Open()              { f.add("open") }
func (f *fake) Place(Frame)        { f.add("place") }
func (f *fake) Close()             { f.add("close") }

// begin 用一把锁代替界面线程，返回引导和每次结束时的结果。
func begin(f *fake, kind Kind) (*Guide, *[]error) {
	var mu sync.Mutex
	done := &[]error{}
	g := New(f, f, func(fn func()) {
		mu.Lock()
		defer mu.Unlock()
		fn()
	})
	g.post(func() { g.Start(kind, func(err error) { *done = append(*done, err) }) })
	return g, done
}

// pass 让虚拟时间前进，并等后台协程停下，之后可以直接读取结果。
func pass(d time.Duration) {
	time.Sleep(d)
	synctest.Wait()
}

func TestGuideFollowsSettingsUntilGranted(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := &fake{}
		_, done := begin(f, ScreenRecording)
		pass(time.Second)
		if want := []string{"request screen-recording", "settings screen-recording", "open"}; !slices.Equal(f.log(), want) {
			t.Fatalf("系统设置出现前不应显示提示条：%v", f.log())
		}
		f.set(Status{Settings: &Frame{Width: 700, Height: 600}})
		pass(time.Second)
		if !slices.Contains(f.log(), "place") || len(*done) != 0 {
			t.Fatal(f.log(), *done)
		}
		f.set(Status{Accessibility: true, Settings: &Frame{}})
		pass(3 * time.Second)
		if len(*done) != 0 {
			t.Fatal("误把另一项权限当成授权完成")
		}
		f.set(Status{ScreenRecording: true, Settings: &Frame{}})
		pass(3 * time.Second)
		if calls := f.log(); calls[len(calls)-1] != "close" || len(*done) != 1 || (*done)[0] != nil {
			t.Fatal(calls, *done)
		}
	})
}

func TestGuideStops(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		granted := &fake{status: Status{Accessibility: true}}
		_, done := begin(granted, Accessibility)
		pass(time.Second)
		if len(granted.log()) != 0 || len(*done) != 1 {
			t.Fatal("已授权时不应打开系统设置", granted.log())
		}
		closed := &fake{status: Status{Settings: &Frame{}}}
		_, done = begin(closed, Accessibility)
		pass(time.Second)
		closed.set(Status{})
		pass(5 * time.Second)
		if len(*done) != 1 {
			t.Fatal("系统设置关闭后应收起")
		}
		never := &fake{}
		_, done = begin(never, Accessibility)
		pass(25 * time.Second)
		if len(*done) != 1 {
			t.Fatal("系统设置一直没有出现时应放弃")
		}
		failed := &fake{openErr: errors.New("denied")}
		_, done = begin(failed, Accessibility)
		pass(time.Second)
		if len(*done) != 1 || (*done)[0] == nil || slices.Contains(failed.log(), "open") {
			t.Fatal(failed.log(), *done)
		}
	})
}

func TestGuideRestartEndsPreviousRun(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := &fake{status: Status{Settings: &Frame{}}}
		g, first := begin(f, Accessibility)
		pass(time.Second)
		second := 0
		g.post(func() { g.Start(ScreenRecording, func(error) { second++ }) })
		pass(time.Second)
		if len(*first) != 1 || second != 0 {
			t.Fatal(len(*first), second)
		}
		g.post(g.Close)
		g.post(g.Close)
		if second != 1 {
			t.Fatal("每次引导只应结束一次", second)
		}
	})
}

func TestGuideView(t *testing.T) {
	f := &fake{}
	posts := make(chan func(), 10)
	g := New(f, f, func(fn func()) { posts <- fn })
	g.running = &run{stop: make(chan struct{}), done: func(error) {}}
	view := ui.NewTester(g.View, Width, Height)
	defer view.Close()
	click := func(label string) {
		t.Helper()
		if err := view.Click(label); err != nil {
			t.Fatal(err)
		}
	}
	shot(t, view, "accessibility")
	click("在 Finder 中显示")
	g.late.Set(true)
	view.Frame()
	shot(t, view, "late")
	click("清除旧授权并重新登记")
	(<-posts)()
	if want := []string{"reveal /Applications/Biny.app", "reset accessibility", "request accessibility"}; !slices.Equal(f.log(), want) {
		t.Fatal(f.log())
	}
	if g.late.Peek() {
		t.Fatal("重新登记后应回到授权步骤")
	}
	g.kind.Set(ScreenRecording)
	view.Frame()
	shot(t, view, "screen")
	g.granted.Set(true)
	view.Frame()
	shot(t, view, "granted")
	click("收起")
	if g.running != nil {
		t.Fatal("没有收起")
	}
}

func shot(t *testing.T, view *ui.Tester, name string) {
	dir := os.Getenv("BINY_MYGO_SHOTS")
	if dir == "" {
		return
	}
	for theme, dark := range map[string]bool{"light": false, "dark": true} {
		view.SetDark(dark)
		view.Advance(time.Second)
		file, err := os.Create(filepath.Join(dir, "permission-"+name+"-"+theme+".png"))
		if err != nil {
			t.Fatal(err)
		}
		if err := errors.Join(png.Encode(file, view.Image()), file.Close()); err != nil {
			t.Fatal(err)
		}
	}
}

func TestBelowStaysOnScreen(t *testing.T) {
	area := Frame{Y: 25, Width: 1440, Height: 875}
	for _, tc := range []struct{ settings, want Frame }{
		{Frame{X: 400, Y: 100, Width: 700, Height: 600}, Frame{X: 480, Y: 706, Width: Width, Height: Height}},
		{Frame{X: -300, Y: 300, Width: 700, Height: 700}, Frame{X: 4, Y: 816, Width: Width, Height: Height}},
	} {
		if got := Below(tc.settings, area); got != tc.want {
			t.Errorf("%v: %v", tc.settings, got)
		}
	}
}
