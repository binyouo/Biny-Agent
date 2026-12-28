package webinput

import (
	"errors"

	"github.com/ebitengine/purego/objc"
)

// parking 是放后台网页的窗口：全透明、在屏幕之外、不接收鼠标，也不出现在窗口列表里。第一次用到时创建，一直保留。
var parking objc.ID

// panes 记住各网页视图在 MyGo 里的上级视图，显示时要放回去。
var panes = map[objc.ID]objc.ID{}

// Park 把没有显示出来的网页放进后台窗口并保持给定的大小。留在原处的网页没有尺寸，也不会重绘，点击会落空，页面的动画和懒加载也不会进行。
// 只能在主线程调用。
func Park(web uintptr, width, height float64) error {
	view := objc.ID(web)
	if view == 0 || width <= 0 || height <= 0 {
		return errors.New("网页已关闭或尺寸无效")
	}
	pool := send(class("NSAutoreleasePool"), "new")
	defer send(pool, "drain")
	if parking == 0 {
		// 只在屏幕外显示，坐标远离任何显示器。
		frame := rect{point{-30000, -30000}, point{width, height}}
		window := objc.Send[objc.ID](send(class("NSWindow"), "alloc"), sel("initWithContentRect:styleMask:backing:defer:"), frame, uint(0), uint(2), false)
		if window == 0 {
			return errors.New("无法创建后台网页窗口")
		}
		send(window, "setReleasedWhenClosed:", false)
		objc.Send[objc.ID](window, sel("setAlphaValue:"), float64(0))
		send(window, "setIgnoresMouseEvents:", true)
		send(window, "setExcludedFromWindowsMenu:", true)
		send(window, "setHasShadow:", false)
		send(window, "setHidesOnDeactivate:", false)
		// 所有桌面都在、不参与窗口切换和调度中心。
		send(window, "setCollectionBehavior:", uint(1<<0|1<<4|1<<6))
		send(window, "orderBack:", objc.ID(0))
		parking = window
	}
	content := send(parking, "contentView")
	if parent := send(view, "superview"); parent != content {
		panes[view] = parent
		send(content, "addSubview:", view)
	}
	// 窗口被挡住时 WebKit 会让网页停下来，这个窗口总是看不见的。
	if s := sel("_setWindowOcclusionDetectionEnabled:"); objc.Send[bool](view, sel("respondsToSelector:"), s) {
		view.Send(s, false)
	}
	objc.Send[objc.ID](view, sel("setFrame:"), rect{Size: point{width, height}})
	return nil
}

// Unpark 把网页放回面板里的位置，之后由 MyGo 决定大小。没有停放过时什么也不做。
func Unpark(web uintptr) {
	view := objc.ID(web)
	pane, ok := panes[view]
	if !ok {
		return
	}
	delete(panes, view)
	if s := sel("_setWindowOcclusionDetectionEnabled:"); objc.Send[bool](view, sel("respondsToSelector:"), s) {
		view.Send(s, true)
	}
	send(pane, "addSubview:", view)
	objc.Send[objc.ID](view, sel("setFrame:"), objc.Send[rect](pane, sel("bounds")))
}

// Stretch 临时把网页改成给定的大小用来截图，返回的函数恢复原状。只能在主线程调用。
func Stretch(web uintptr, width, height float64) (restore func(), err error) {
	view := objc.ID(web)
	if view == 0 || width <= 0 || height <= 0 {
		return nil, errors.New("网页已关闭或尺寸无效")
	}
	before := objc.Send[rect](view, sel("frame"))
	objc.Send[objc.ID](view, sel("setFrame:"), rect{before.Origin, point{width, height}})
	return func() {
		// 截图期间网页可能被移到别处并重新定了大小，那时不要再改。
		if now := objc.Send[rect](view, sel("frame")); now.Size == (point{width, height}) {
			objc.Send[objc.ID](view, sel("setFrame:"), before)
		}
	}, nil
}

// Commands 执行编辑命令，名称与调试协议的 commands 相同，例如 selectAll、moveToBeginningOfLine。
func Commands(web uintptr, names []string) error {
	view := objc.ID(web)
	for _, name := range names {
		action := sel(name + ":")
		if view == 0 || !objc.Send[bool](view, sel("respondsToSelector:"), action) {
			return errors.New("网页不支持编辑命令 " + name)
		}
		view.Send(action, objc.ID(0))
	}
	return nil
}
