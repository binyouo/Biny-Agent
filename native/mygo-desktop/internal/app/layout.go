package app

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	defaultSidebarWidth = 260
	minSidebarWidth     = 200
	maxSidebarWidth     = 400
	titlebarHeight      = 52
	// sidebarChromeWidth 是红绿灯和三个常驻按钮占用的宽度。
	sidebarChromeWidth = 200

	sidebarTransition = 500 * time.Millisecond
	peekOpenDelay     = 120 * time.Millisecond
	peekLeaveGrace    = 160 * time.Millisecond
	peekTriggerWidth  = 12
)

// peekPhase 是侧栏收起后，从窗口左缘临时滑出的过程。
type peekPhase int

const (
	peekIdle peekPhase = iota
	peekOpen
	peekClosing
	// peekPinning 期间侧栏浮在原处，主区域让出位置后再固定下来。
	peekPinning
)

// sidebarLayout 决定侧栏占多宽、是否临时浮出。时长和判定与 useSidebarLayout.ts 一致。
type sidebarLayout struct {
	collapsed *ui.Signal[bool]
	phase     *ui.Signal[peekPhase]
	width     *ui.Signal[float32]
	resizing  *ui.Signal[bool]

	// visual 是侧栏当前显示的宽度，flow 是主区域让出的宽度，slide 是浮出进度，shade 是卡片不透明度。
	visual, flow, slide, shade *ui.Animated

	after   func(time.Duration, func()) func()
	inside  bool
	opening func()
	closing func()
}

func newSidebarLayout() sidebarLayout {
	return sidebarLayout{collapsed: ui.NewSignal(false), phase: ui.NewSignal(peekIdle), width: ui.NewSignal[float32](defaultSidebarWidth), resizing: ui.NewSignal(false)}
}

// mount 在窗口打开时建立动画，窗口重开后从当前状态直接显示。
func (l *sidebarLayout) mount() {
	l.after = ui.Current().After
	l.opening, l.closing, l.inside = nil, nil, false
	ui.OnCleanup(func() { l.phase.Set(peekIdle) })
	width, flow := sidebarWidths(l.collapsed.Peek(), l.phase.Peek(), l.width.Peek())
	shade := float32(1)
	if l.collapsed.Peek() {
		shade = 0
	}
	slow := ui.Animation{Duration: sidebarTransition, Ease: kit.EaseStandard}
	fade := slow
	fade.NonMotion = true
	l.visual, l.flow = ui.NewAnimated(width, slow), ui.NewAnimated(flow, slow)
	l.slide, l.shade = ui.NewAnimated(1, ui.Animation{Duration: kit.Base, Ease: kit.EaseEmphasized}), ui.NewAnimated(shade, fade)
}

func stop(cancel *func()) {
	if *cancel != nil {
		(*cancel)()
		*cancel = nil
	}
}

func clampSidebarWidth(width float32) float32 {
	if math.IsNaN(float64(width)) || math.IsInf(float64(width), 0) {
		return defaultSidebarWidth
	}
	return clamp(float32(math.Round(float64(width))), minSidebarWidth, maxSidebarWidth)
}

func sidebarWidths(collapsed bool, phase peekPhase, width float32) (visual, flow float32) {
	if !collapsed || phase == peekPinning {
		return width, width
	}
	if phase == peekIdle {
		return 0, 0
	}
	return width, 0
}

func (l *sidebarLayout) setWidth(width float32) {
	l.width.Set(clampSidebarWidth(width))
	if l.visual != nil && !l.collapsed.Peek() {
		l.visual.Jump(l.width.Peek())
		l.flow.Jump(l.width.Peek())
	}
}

// visible 表示侧栏内容可以操作，固定显示和临时浮出都算。
func (l *sidebarLayout) visible() bool { return !l.collapsed.Get() || l.phase.Get() != peekIdle }

func (l *sidebarLayout) toggle() {
	stop(&l.opening)
	stop(&l.closing)
	switch {
	case l.visual == nil:
		l.collapsed.Set(!l.collapsed.Peek())
	case !l.collapsed.Peek() || l.phase.Peek() == peekPinning:
		l.collapse()
	case l.phase.Peek() == peekOpen:
		l.phase.Set(peekPinning)
		l.flow.Set(l.width.Peek())
		l.closing = l.after(sidebarTransition, func() {
			l.closing = nil
			l.collapsed.Set(false)
			l.phase.Set(peekIdle)
			l.shade.Jump(1)
		})
	default:
		l.phase.Set(peekIdle)
		l.collapsed.Set(false)
		l.slide.Jump(1)
		l.visual.Set(l.width.Peek())
		l.flow.Set(l.width.Peek())
		l.shade.Set(1)
	}
}

func (l *sidebarLayout) collapse() {
	l.inside = false
	l.phase.Set(peekIdle)
	l.collapsed.Set(true)
	l.visual.Set(0)
	l.flow.Set(0)
	l.shade.Set(0)
}

// pointer 跟踪指针在窗口里的位置：贴近左缘时浮出，离开侧栏和顶部按钮后收回。
func (l *sidebarLayout) pointer(x, y float32) {
	if phase := l.phase.Peek(); !l.collapsed.Peek() || phase == peekPinning || phase == peekClosing {
		return
	}
	open := l.phase.Peek() == peekOpen
	chrome := y < titlebarHeight && x < max(minSidebarWidth, l.visual.Peek())
	l.inside = x <= peekTriggerWidth || chrome || open && x <= l.width.Peek()
	if !l.inside {
		stop(&l.opening)
		if open && l.closing == nil {
			l.closing = l.after(peekLeaveGrace, func() {
				l.closing = nil
				if !l.inside {
					l.closePeek()
				}
			})
		}
		return
	}
	stop(&l.closing)
	if !open && x <= peekTriggerWidth && l.opening == nil {
		l.opening = l.after(peekOpenDelay, func() {
			l.opening = nil
			if l.inside && l.collapsed.Peek() && l.phase.Peek() == peekIdle {
				l.phase.Set(peekOpen)
				l.visual.Set(l.width.Peek())
				l.slide.Jump(0)
				l.slide.Set(1)
			}
		})
	}
}

// blur 在窗口失去焦点时立即收回。
func (l *sidebarLayout) blur() {
	l.inside = false
	l.closePeek()
}

func (l *sidebarLayout) closePeek() {
	stop(&l.opening)
	if l.phase.Peek() != peekOpen {
		return
	}
	stop(&l.closing)
	l.phase.Set(peekClosing)
	l.slide.Animate(0, ui.Animation{Duration: kit.Base, Ease: kit.EaseStandard})
	l.closing = l.after(200*time.Millisecond, func() {
		l.closing = nil
		l.phase.Set(peekIdle)
		l.slide.Jump(1)
		l.shade.Jump(0)
		l.visual.Jump(0)
	})
}
