package main

import (
	"log"
	"sync"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

var (
	frameStall sync.Once
	// mygoTick 是 MyGo 原来的刷新回调，为 0 表示没有接管成功。
	mygoTick uintptr
)

// preventFrameStall 避免调整窗口大小时整个界面停住一秒，在首个窗口建好后调用一次。
//
// 改变尺寸的那一帧随 Core Animation 事务显示，事务提交前一直占着画面缓冲。高刷新率屏幕的刷新回调常常紧跟在它后面，
// 又去取缓冲：主线程等缓冲空出来，缓冲等主线程提交事务，直到一秒后超时。MyGo 只在 updateLayer 里避开了这种情况，
// 所以在刷新回调之前先提交事务。升级 MyGo 后，若它的 mygoTick: 自己处理了，就删掉这个文件和 frame_stall_other.go。
func preventFrameStall() {
	frameStall.Do(func() {
		view := objc.GetClass("MyGoSurfaceView")
		runtime, err := purego.Dlopen("/usr/lib/libobjc.A.dylib", purego.RTLD_GLOBAL|purego.RTLD_NOW)
		if err != nil || view == 0 {
			log.Printf("无法处理调整窗口时的停顿：class=%d %v", view, err)
			return
		}
		var instanceMethod func(objc.Class, objc.SEL) uintptr
		var setImplementation func(uintptr, objc.IMP) uintptr
		purego.RegisterLibFunc(&instanceMethod, runtime, "class_getInstanceMethod")
		purego.RegisterLibFunc(&setImplementation, runtime, "method_setImplementation")
		method := instanceMethod(view, objc.RegisterName("mygoTick:"))
		if method == 0 {
			log.Print("无法处理调整窗口时的停顿：MyGo 已没有 mygoTick:")
			return
		}
		transaction, flush := objc.ID(objc.GetClass("CATransaction")), objc.RegisterName("flush")
		mygoTick = setImplementation(method, objc.NewIMP(func(self objc.ID, cmd objc.SEL, link objc.ID) {
			if presentsWithTransaction(self) {
				transaction.Send(flush)
			}
			purego.SyscallN(mygoTick, uintptr(self), uintptr(cmd), uintptr(link))
		}))
	})
}

var (
	selLayer           = objc.RegisterName("layer")
	selSublayers       = objc.RegisterName("sublayers")
	selCount           = objc.RegisterName("count")
	selObjectAtIndex   = objc.RegisterName("objectAtIndex:")
	selIsKindOfClass   = objc.RegisterName("isKindOfClass:")
	selWithTransaction = objc.RegisterName("presentsWithTransaction")
)

// presentsWithTransaction 判断画面图层的上一帧是否随事务显示。只有改变图层的帧才会，平时滚动和动画不受影响。
func presentsWithTransaction(view objc.ID) bool {
	layers := view.Send(selLayer).Send(selSublayers)
	metal := objc.GetClass("CAMetalLayer")
	for i := range objc.Send[uint](layers, selCount) {
		if layer := layers.Send(selObjectAtIndex, i); objc.Send[bool](layer, selIsKindOfClass, metal) {
			return objc.Send[bool](layer, selWithTransaction)
		}
	}
	return false
}
