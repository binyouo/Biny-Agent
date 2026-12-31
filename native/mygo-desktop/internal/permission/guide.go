// Package permission 引导用户在 macOS 系统设置里授权：向系统登记 Biny，打开对应页面，并在系统设置窗口下方贴一条提示，授权后自动收起。
package permission

import (
	"errors"
	"time"

	"github.com/egoist/mygo/ui"
)

// Kind 是需要在系统设置里授权的一项，取值与桌面接口一致。
type Kind string

const (
	ScreenRecording Kind = "screen-recording"
	Accessibility   Kind = "accessibility"
)

// Frame 是屏幕上的一块区域，原点在主屏幕左上角。
type Frame struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

// Status 是某一刻的授权结果和系统设置窗口的位置，窗口没有打开时 Settings 为空。
type Status struct {
	ScreenRecording bool   `json:"screenRecordingGranted"`
	Accessibility   bool   `json:"accessibilityGranted"`
	Settings        *Frame `json:"settingsWindow"`
}

func (s Status) granted(kind Kind) bool {
	if kind == ScreenRecording {
		return s.ScreenRecording
	}
	return s.Accessibility
}

// System 是引导用到的系统操作，在后台线程上调用，可以阻塞。
type System interface {
	Status() (Status, error)
	// Request 向系统登记 Biny，列表里才会出现它。
	Request(Kind) error
	// Reset 清除 Biny 的旧授权记录。
	Reset(Kind) error
	OpenSettings(Kind) error
	// Bundle 是正在运行的 .app，不是从应用包启动时为空。
	Bundle() string
	Reveal(path string)
}

// Window 是提示条所在的窗口，在界面线程上调用。Place 首次调用时才显示它。
type Window interface {
	Open()
	Place(settings Frame)
	Close()
}

const (
	interval = 300 * time.Millisecond
	// 系统设置启动要几秒。找到过之后，连续几次看不到才算关闭。
	appearWithin = 20 * time.Second
	goneAfter    = 8
	// 用户可能把系统设置一直开着，不能无限期跟踪。
	giveUpAfter  = 5 * time.Minute
	lateAfter    = 8 * time.Second
	closeGranted = 1500 * time.Millisecond
)

// Guide 同一时间只引导一项授权。除 track 外的方法都在界面线程上执行。
type Guide struct {
	system System
	window Window
	post   func(func())

	kind    *ui.Signal[Kind]
	granted *ui.Signal[bool]
	// late 表示已经等了一会儿，改为提示旧授权记录失效时的处理办法。
	late    *ui.Signal[bool]
	problem *ui.Signal[string]
	running *run
}

type run struct {
	stop   chan struct{}
	done   func(error)
	opened bool
}

func New(system System, window Window, post func(func())) *Guide {
	return &Guide{
		system: system, window: window, post: post,
		kind: ui.NewSignal(Accessibility), granted: ui.NewSignal(false), late: ui.NewSignal(false), problem: ui.NewSignal(""),
	}
}

// Start 开始引导。done 在授权完成、用户收起或无法打开系统设置时调用一次；已经授权时直接完成，不打开系统设置。
func (g *Guide) Start(kind Kind, done func(error)) {
	g.finish(nil)
	r := &run{stop: make(chan struct{}), done: done}
	g.running = r
	g.kind.Set(kind)
	g.granted.Set(false)
	g.late.Set(false)
	g.problem.Set("")
	go g.track(r, kind)
}

// Close 收起提示条。
func (g *Guide) Close() { g.finish(nil) }

func (g *Guide) finish(err error) {
	r := g.running
	if r == nil {
		return
	}
	g.running = nil
	close(r.stop)
	if r.opened {
		g.window.Close()
	}
	r.done(err)
}

// on 在界面线程上执行 fn，这次引导已经结束时不执行。
func (g *Guide) on(r *run, fn func()) {
	g.post(func() {
		if g.running == r {
			fn()
		}
	})
}

func (g *Guide) track(r *run, kind Kind) {
	if status, err := g.system.Status(); err == nil && status.granted(kind) {
		g.on(r, func() { g.finish(nil) })
		return
	}
	// 登记失败时用户仍可以把应用拖进列表，不必停下。
	requestErr := g.system.Request(kind)
	if err := g.system.OpenSettings(kind); err != nil {
		g.on(r, func() { g.finish(errors.Join(errors.New("无法打开系统设置"), requestErr, err)) })
		return
	}
	g.on(r, func() {
		r.opened = true
		g.window.Open()
	})
	started, found, missed, late := time.Now(), false, 0, false
	tick := time.NewTicker(interval)
	defer tick.Stop()
	for {
		select {
		case <-r.stop:
			return
		case <-tick.C:
		}
		status, err := g.system.Status()
		if err != nil {
			status = Status{}
		}
		if status.granted(kind) {
			g.on(r, func() { g.granted.Set(true) })
			select {
			case <-r.stop:
			case <-time.After(closeGranted):
				g.on(r, func() { g.finish(nil) })
			}
			return
		}
		waited := time.Since(started)
		if status.Settings != nil {
			found, missed = true, 0
			frame := *status.Settings
			g.on(r, func() { g.window.Place(frame) })
		} else {
			missed++
		}
		if found && missed >= goneAfter || !found && waited > appearWithin || waited > giveUpAfter {
			g.on(r, func() { g.finish(nil) })
			return
		}
		if !late && waited > lateAfter {
			late = true
			g.on(r, func() { g.late.Set(true) })
		}
	}
}

// renew 清除旧记录后重新登记。应用换过签名时，列表里的开关开着也不起作用，只能这样恢复。
func (g *Guide) renew() {
	r, kind := g.running, g.kind.Peek()
	if r == nil {
		return
	}
	g.problem.Set("")
	go func() {
		err := g.system.Reset(kind)
		if err == nil {
			err = g.system.Request(kind)
		}
		g.on(r, func() {
			if err != nil {
				g.problem.Set("重新登记没有成功，请在列表里用减号删除 Biny 后再拖入。")
				return
			}
			g.late.Set(false)
		})
	}()
}
