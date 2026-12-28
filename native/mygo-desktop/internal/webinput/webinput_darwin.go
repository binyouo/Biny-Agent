package webinput

import (
	"errors"
	"fmt"
	"math"
	"sync"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

type point struct{ X, Y float64 }
type rect struct{ Origin, Size point }

var (
	setupOnce sync.Once
	setupErr  error

	getInstanceMethod func(objc.Class, objc.SEL) uintptr
	getImplementation func(uintptr) uintptr
	setImplementation func(uintptr, objc.IMP) uintptr

	cgSetType       func(event uintptr, typ uint32)
	cgSetIntField   func(event uintptr, field uint32, value int64)
	cgSetFloatField func(event uintptr, field uint32, value float64)
	cgSetLocation   func(event uintptr, p point)
	cgGetLocation   func(event uintptr) point

	appSendEvent uintptr
	// keying 在送出按键期间为真，此时网页视图没有输入法，按键直接按系统的键位绑定处理。
	keying bool
	// pressed 是各网页视图还按着的键，拖动时要用。
	pressed = map[objc.ID]int{}
	// sent 留住最近送出的按键和右键事件。网页没有处理的按键会被 WebKit 再交给 NSApp，要认出来丢掉，否则会触发应用自己的快捷键。
	sent [64]objc.ID
	next int
	// menuView、menuUntil 记录刚送出的右键。它不弹出系统菜单，否则会挡住用户正在用的窗口。
	menuView  objc.ID
	menuUntil float64
)

func sel(name string) objc.SEL                           { return objc.RegisterName(name) }
func class(name string) objc.ID                          { return objc.ID(objc.GetClass(name)) }
func send(obj objc.ID, name string, args ...any) objc.ID { return obj.Send(sel(name), args...) }
func uptime() float64 {
	return objc.Send[float64](send(class("NSProcessInfo"), "processInfo"), sel("systemUptime"))
}
func text(s string) objc.ID { return send(class("NSString"), "stringWithUTF8String:", s) }

// original 调用 WKWebView 自己的实现，绕开 MyGo 的重写：它会通知原生界面有人按下，还可能拖动窗口。
func original(web objc.ID, name string, args ...uintptr) uintptr {
	implementation := getImplementation(getInstanceMethod(objc.GetClass("WKWebView"), sel(name)))
	result, _, _ := purego.SyscallN(implementation, append([]uintptr{uintptr(web), uintptr(sel(name))}, args...)...)
	return result
}

func setup() error {
	setupOnce.Do(func() {
		runtime, err := purego.Dlopen("/usr/lib/libobjc.A.dylib", purego.RTLD_GLOBAL|purego.RTLD_NOW)
		if err != nil {
			setupErr = err
			return
		}
		graphics, err := purego.Dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", purego.RTLD_GLOBAL|purego.RTLD_NOW)
		if err != nil {
			setupErr = err
			return
		}
		purego.RegisterLibFunc(&getInstanceMethod, runtime, "class_getInstanceMethod")
		purego.RegisterLibFunc(&getImplementation, runtime, "method_getImplementation")
		purego.RegisterLibFunc(&setImplementation, runtime, "method_setImplementation")
		purego.RegisterLibFunc(&cgSetType, graphics, "CGEventSetType")
		purego.RegisterLibFunc(&cgSetIntField, graphics, "CGEventSetIntegerValueField")
		purego.RegisterLibFunc(&cgSetFloatField, graphics, "CGEventSetDoubleValueField")
		purego.RegisterLibFunc(&cgSetLocation, graphics, "CGEventSetLocation")
		purego.RegisterLibFunc(&cgGetLocation, graphics, "CGEventGetLocation")

		web := objc.GetClass("MyGoWebView")
		for _, name := range []string{"mouseDown:", "keyDown:", "scrollWheel:", "insertText:", "_web_superInputContext"} {
			if getInstanceMethod(objc.GetClass("WKWebView"), sel(name)) == 0 {
				setupErr = fmt.Errorf("系统网页视图没有 %s", name)
				return
			}
		}
		if web == 0 || !web.AddMethod(sel("_web_superInputContext"), objc.NewIMP(func(self objc.ID, cmd objc.SEL) objc.ID {
			if keying {
				return 0
			}
			return objc.ID(original(self, "_web_superInputContext"))
		}), "@@:") {
			setupErr = errors.New("无法接管网页视图的输入法")
			return
		}
		if method := getInstanceMethod(web, sel("willOpenMenu:withEvent:")); method != 0 {
			var before uintptr
			before = setImplementation(method, objc.NewIMP(func(self objc.ID, cmd objc.SEL, menu, event objc.ID) {
				if isSent(event) || self == menuView && uptime() < menuUntil {
					send(menu, "removeAllItems")
					send(menu, "cancelTrackingWithoutAnimation")
					return
				}
				purego.SyscallN(before, uintptr(self), uintptr(cmd), uintptr(menu), uintptr(event))
			}))
		}
		app := send(class("NSApplication"), "sharedApplication")
		method := getInstanceMethod(app.Class(), sel("sendEvent:"))
		appSendEvent = setImplementation(method, objc.NewIMP(func(self objc.ID, cmd objc.SEL, event objc.ID) {
			if isSent(event) && objc.Send[uint](event, sel("type")) == 10 { // NSEventTypeKeyDown
				return
			}
			purego.SyscallN(appSendEvent, uintptr(self), uintptr(cmd), uintptr(event))
		}))
	})
	return setupErr
}

func keep(event objc.ID) {
	if sent[next] != 0 {
		send(sent[next], "release")
	}
	sent[next] = send(event, "retain")
	next = (next + 1) % len(sent)
}

func isSent(event objc.ID) bool {
	if event == 0 {
		return false
	}
	for _, e := range sent {
		if e == event {
			return true
		}
	}
	return false
}

func flags(modifiers int) uint {
	var f uint
	for bit, flag := range map[int]uint{1: 1 << 19, 2: 1 << 18, 4: 1 << 20, 8: 1 << 17} {
		if modifiers&bit != 0 {
			f |= flag
		}
	}
	return f
}

// Send 把一次输入交给 web（WKWebView*）。只能在主线程调用；网页异步处理，返回时还没有处理完。
func Send(web uintptr, event Event) error {
	if web == 0 {
		return errors.New("网页已关闭")
	}
	if err := setup(); err != nil {
		return err
	}
	pool := send(class("NSAutoreleasePool"), "new")
	defer send(pool, "drain")
	view := objc.ID(web)
	switch event.Kind {
	case MouseMove, MouseDown, MouseUp:
		return mouse(view, event)
	case Wheel:
		return wheel(view, event)
	case KeyDown, KeyUp:
		return key(view, event)
	case InsertText:
		if event.Text != "" {
			original(view, "insertText:", uintptr(text(event.Text)))
		}
		return nil
	}
	return fmt.Errorf("未知的输入：%d", event.Kind)
}

// Forget 在网页视图关闭时清掉它留下的按键状态。
func Forget(web uintptr) {
	delete(pressed, objc.ID(web))
	delete(panes, objc.ID(web))
}

// location 返回视图所在窗口的编号和视图里一点在窗口里的位置。
func location(view objc.ID, x, y float64) (int, point) {
	number := 0
	if window := send(view, "window"); window != 0 {
		number = objc.Send[int](window, sel("windowNumber"))
	}
	if !objc.Send[bool](view, sel("isFlipped")) {
		y = objc.Send[rect](view, sel("bounds")).Size.Y - y
	}
	return number, objc.Send[point](view, sel("convertPoint:toView:"), point{x, y}, objc.ID(0))
}

func mouseEvent(typ uint, at point, modifiers uint, number, clicks int, pressure float32) objc.ID {
	return objc.Send[objc.ID](class("NSEvent"), sel("mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:"),
		typ, at, modifiers, uptime(), number, objc.ID(0), 0, clicks, pressure)
}

func buttonMask(button int) int {
	switch button {
	case 1:
		return 2
	case 2:
		return 4
	}
	return 1
}

func mouse(view objc.ID, event Event) error {
	number, at := location(view, event.X, event.Y)
	held := pressed[view]
	var typ uint
	var name string
	clicks, pressure := max(1, event.ClickCount), float32(0)
	switch event.Kind {
	case MouseMove:
		clicks = 0
		if event.Buttons != 0 {
			held = event.Buttons
		}
		switch {
		case held&1 != 0:
			typ, name, pressure = 6, "mouseDragged:", 1
		case held&2 != 0:
			typ, name, pressure = 7, "rightMouseDragged:", 1
		case held&4 != 0:
			typ, name, pressure = 27, "otherMouseDragged:", 1
		default:
			typ, name = 5, "mouseMoved:"
		}
	case MouseDown:
		pressure = 1
		typ, name = [3]uint{1, 3, 25}[event.Button], [3]string{"mouseDown:", "rightMouseDown:", "otherMouseDown:"}[event.Button]
		pressed[view] = held | buttonMask(event.Button)
	case MouseUp:
		typ, name = [3]uint{2, 4, 26}[event.Button], [3]string{"mouseUp:", "rightMouseUp:", "otherMouseUp:"}[event.Button]
		if rest := held &^ buttonMask(event.Button); rest != 0 {
			pressed[view] = rest
		} else {
			delete(pressed, view)
		}
	}
	native := mouseEvent(typ, at, flags(event.Modifiers), number, clicks, pressure)
	if native == 0 {
		return errors.New("无法生成鼠标事件")
	}
	if typ == 3 {
		keep(native)
		menuView, menuUntil = view, uptime()+2
	}
	original(view, name, uintptr(native))
	return nil
}

// wheel 按像素滚动，与触控板相同。滚动事件只能由 Core Graphics 生成，从一个带窗口的移动事件改来。
func wheel(view objc.ID, event Event) error {
	number, want := location(view, event.X, event.Y)
	cg := uintptr(send(mouseEvent(5, want, flags(event.Modifiers), number, 0, 0), "CGEvent"))
	if cg == 0 {
		return errors.New("无法生成滚动事件")
	}
	dy, dx := -event.DeltaY, -event.DeltaX
	cgSetType(cg, 22)
	cgSetIntField(cg, 88, 1) // 按像素连续滚动
	cgSetIntField(cg, 99, 0)
	cgSetIntField(cg, 123, 0)
	cgSetIntField(cg, 11, lines(dy))
	cgSetIntField(cg, 12, lines(dx))
	cgSetFloatField(cg, 93, dy)
	cgSetFloatField(cg, 94, dx)
	cgSetIntField(cg, 96, int64(math.Round(dy)))
	cgSetIntField(cg, 97, int64(math.Round(dx)))
	native := send(class("NSEvent"), "eventWithCGEvent:", cg)
	if native == 0 || objc.Send[uint](native, sel("type")) != 22 {
		return errors.New("无法生成滚动事件")
	}
	near := func(p point) bool { return math.Abs(p.X-want.X) < 0.5 && math.Abs(p.Y-want.Y) < 0.5 }
	// 经过 Core Graphics 后位置会多算一次窗口原点，移回来。
	if got := objc.Send[point](native, sel("locationInWindow")); !near(got) {
		at := cgGetLocation(cg)
		cgSetLocation(cg, point{at.X - (got.X - want.X), at.Y + (got.Y - want.Y)})
		native = send(class("NSEvent"), "eventWithCGEvent:", cg)
		if native == 0 || !near(objc.Send[point](native, sel("locationInWindow"))) {
			return errors.New("无法把滚动放到指定位置")
		}
	}
	original(view, "scrollWheel:", uintptr(native))
	return nil
}

func lines(delta float64) int64 {
	if n := int64(math.Round(delta / 10)); n != 0 || delta == 0 {
		return n
	}
	return int64(math.Copysign(1, delta))
}

func key(view objc.ID, event Event) error {
	k := keyFor(event)
	number, _ := location(view, 0, 0)
	modifiers := flags(event.Modifiers) | k.flags
	typ, name := uint(10), "keyDown:"
	if event.Kind == KeyUp {
		typ, name = 11, "keyUp:"
	}
	if k.modifier != 0 {
		typ, name = 12, "flagsChanged:"
		if event.Kind == KeyDown {
			modifiers |= k.modifier
		} else {
			modifiers &^= k.modifier
		}
		k.chars, k.bare = "", ""
	}
	native := objc.Send[objc.ID](class("NSEvent"), sel("keyEventWithType:location:modifierFlags:timestamp:windowNumber:context:characters:charactersIgnoringModifiers:isARepeat:keyCode:"),
		typ, point{}, modifiers, uptime(), number, objc.ID(0), text(k.chars), text(k.bare), event.Repeat, k.code)
	if native == 0 {
		return errors.New("无法生成按键事件")
	}
	if typ == 10 {
		keep(native)
	}
	keying = true
	defer func() { keying = false }()
	original(view, name, uintptr(native))
	return nil
}
