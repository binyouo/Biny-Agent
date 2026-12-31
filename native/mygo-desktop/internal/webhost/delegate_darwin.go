package webhost

import (
	"errors"
	"fmt"
	"log"
	"strconv"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
	"github.com/egoist/mygo"
)

// 不带浏览器版本时，有的网站会给出旧版页面或拒绝登录。
const userAgentSuffix = "Version/18.6 Safari/605.1.15"

// delegateState 是网页在系统一侧的附加状态。
type delegateState struct {
	web objc.ID
	// dialogs 是还没有回答的弹窗和权限申请。网页会一直停在那里，关闭前必须全部回答。
	dialogs map[string]func(accept bool, text string)
}

var (
	pagesByView = map[objc.ID]*page{}
	hookOnce    sync.Once
	observer    objc.ID
	dialogCount int

	getMethod     func(objc.Class, objc.SEL) uintptr
	setMethod     func(uintptr, objc.IMP) uintptr
	copyBlock     func(uintptr) uintptr
	releaseBlock  func(uintptr)
	observedPaths = []string{"URL", "title", "loading", "canGoBack", "canGoForward"}
)

func sel(name string) objc.SEL { return objc.RegisterName(name) }
func str(s string) objc.ID {
	return objc.ID(objc.GetClass("NSString")).Send(sel("stringWithUTF8String:"), s)
}
func goString(s objc.ID) string {
	if s == 0 {
		return ""
	}
	return objc.Send[string](s, sel("UTF8String"))
}

// invoke 调用系统交来的回调块，块的函数指针在第三个字段。
func invoke(block uintptr, args ...uintptr) {
	fn := *(*uintptr)(unsafe.Add(*(*unsafe.Pointer)(unsafe.Pointer(&block)), 16))
	purego.SyscallN(fn, append([]uintptr{block}, args...)...)
	releaseBlock(block)
}

func attachDelegate(p *page) *delegateState {
	web := objc.ID(p.NativeView())
	state := &delegateState{web: web, dialogs: map[string]func(bool, string){}}
	hookOnce.Do(func() { hook(web) })
	pagesByView[web] = p
	// 系统在设置代理时记下它实现了哪些方法，重新设置一次才会用上刚补的。
	for _, name := range []string{"navigationDelegate", "UIDelegate"} {
		delegate := web.Send(sel(name))
		set := sel("set" + string(name[0]&^0x20) + name[1:] + ":")
		web.Send(set, objc.ID(0))
		web.Send(set, delegate)
	}
	for _, path := range observedPaths {
		web.Send(sel("addObserver:forKeyPath:options:context:"), observer, str(path), uint(0), uintptr(0))
	}
	return state
}

func detachDelegate(p *page) {
	state := p.native
	if state == nil || pagesByView[state.web] != p {
		return
	}
	for token, answer := range state.dialogs {
		delete(state.dialogs, token)
		answer(false, "")
	}
	delete(pagesByView, state.web)
	for _, path := range observedPaths {
		state.web.Send(sel("removeObserver:forKeyPath:"), observer, str(path))
	}
}

func committedURL(p *page) string {
	web := objc.ID(p.NativeView())
	// 系统没有公开这个属性，缺少时用正在打开的地址。
	if !objc.Send[bool](web, sel("respondsToSelector:"), sel("_committedURL")) {
		return p.view.Page().URL()
	}
	return goString(web.Send(sel("_committedURL")).Send(sel("absoluteString")))
}

func pageTitle(p *page) string { return goString(objc.ID(p.NativeView()).Send(sel("title"))) }

// history 返回这个网页的前进后退记录，从旧到新。
func history(p *page) []map[string]string {
	list := objc.ID(p.NativeView()).Send(sel("backForwardList"))
	entries := []map[string]string{}
	add := func(item objc.ID) {
		if item != 0 {
			entries = append(entries, map[string]string{"url": goString(item.Send(sel("URL")).Send(sel("absoluteString"))), "title": goString(item.Send(sel("title")))})
		}
	}
	each := func(items objc.ID) {
		for i := range objc.Send[uint](items, sel("count")) {
			add(items.Send(sel("objectAtIndex:"), i))
		}
	}
	each(list.Send(sel("backList")))
	add(list.Send(sel("currentItem")))
	each(list.Send(sel("forwardList")))
	return entries
}

var (
	accessibilityTrusted func() bool
	screenAccess         func() bool
	permissionsOnce      sync.Once
)

// permissions 返回用户在系统设置里授予 Biny 的权限，不会弹出询问。
func permissions() map[string]any {
	permissionsOnce.Do(func() {
		if lib, err := purego.Dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", purego.RTLD_GLOBAL|purego.RTLD_NOW); err == nil {
			purego.RegisterLibFunc(&accessibilityTrusted, lib, "AXIsProcessTrusted")
		}
		if lib, err := purego.Dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", purego.RTLD_GLOBAL|purego.RTLD_NOW); err == nil {
			purego.RegisterLibFunc(&screenAccess, lib, "CGPreflightScreenCaptureAccess")
		}
	})
	return map[string]any{"screenRecording": screenAccess != nil && screenAccess(), "accessibility": accessibilityTrusted != nil && accessibilityTrusted()}
}

// ask 把弹窗或权限申请交给后台，回答之前网页停在原处。
func (p *page) ask(kind, message string, extra map[string]any, answer func(bool, string)) {
	dialogCount++
	token := strconv.Itoa(dialogCount)
	p.native.dialogs[token] = answer
	payload := map[string]any{"token": token, "type": kind, "message": message}
	for name, value := range extra {
		payload[name] = value
	}
	p.host.event("page.dialog", p.id, payload)
}

func answerDialog(p *page, token string, accept bool, text string) error {
	answer := p.native.dialogs[token]
	if answer == nil {
		return errors.New("弹窗已经关闭")
	}
	delete(p.native.dialogs, token)
	answer(accept, text)
	p.host.event("page.dialogClosed", p.id, map[string]any{"token": token})
	return nil
}

func hook(web objc.ID) {
	runtime, err := purego.Dlopen("/usr/lib/libSystem.B.dylib", purego.RTLD_GLOBAL|purego.RTLD_NOW)
	if err == nil {
		var objcRuntime uintptr
		if objcRuntime, err = purego.Dlopen("/usr/lib/libobjc.A.dylib", purego.RTLD_GLOBAL|purego.RTLD_NOW); err == nil {
			purego.RegisterLibFunc(&getMethod, objcRuntime, "class_getInstanceMethod")
			purego.RegisterLibFunc(&setMethod, objcRuntime, "method_setImplementation")
			purego.RegisterLibFunc(&copyBlock, runtime, "_Block_copy")
			purego.RegisterLibFunc(&releaseBlock, runtime, "_Block_release")
		}
	}
	if err != nil {
		log.Printf("无法接管网页弹窗：%v", err)
		return
	}
	observed, err := objc.RegisterClass("BinyPageObserver", objc.GetClass("NSObject"), nil, nil, []objc.MethodDef{{
		Cmd: sel("observeValueForKeyPath:ofObject:change:context:"),
		Fn: func(_ objc.ID, _ objc.SEL, _, object, _ objc.ID, _ uintptr) {
			// 变化往往成串出现，等这一轮结束后一起报告。
			mygo.RunOnMain(func() {
				if p := pagesByView[object]; p != nil {
					p.state("")
				}
			})
		},
	}})
	if err != nil {
		log.Printf("无法跟踪网页状态：%v", err)
	}
	observer = objc.ID(observed).Send(sel("new"))
	panels(web.Send(sel("UIDelegate")).Class())
	navigation(web.Send(sel("navigationDelegate")).Class())
}

// panels 接管网页弹窗。不是这里创建的网页仍走 MyGo 原来的处理。
func panels(class objc.Class) {
	dialog := func(name, kind string, reply func(block uintptr, accept bool, text string)) {
		method := getMethod(class, sel(name))
		if method == 0 {
			log.Printf("无法接管网页弹窗：MyGo 已没有 %s", name)
			return
		}
		var before uintptr
		if kind == "prompt" {
			before = setMethod(method, objc.NewIMP(func(self objc.ID, cmd objc.SEL, web, message, value, frame objc.ID, block uintptr) {
				p := pagesByView[web]
				if p == nil {
					purego.SyscallN(before, uintptr(self), uintptr(cmd), uintptr(web), uintptr(message), uintptr(value), uintptr(frame), block)
					return
				}
				block = copyBlock(block)
				p.ask(kind, goString(message), map[string]any{"defaultValue": goString(value)}, func(accept bool, text string) { reply(block, accept, text) })
			}))
			return
		}
		before = setMethod(method, objc.NewIMP(func(self objc.ID, cmd objc.SEL, web, message, frame objc.ID, block uintptr) {
			p := pagesByView[web]
			if p == nil {
				purego.SyscallN(before, uintptr(self), uintptr(cmd), uintptr(web), uintptr(message), uintptr(frame), block)
				return
			}
			block = copyBlock(block)
			p.ask(kind, goString(message), nil, func(accept bool, text string) { reply(block, accept, text) })
		}))
	}
	dialog("webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:", "alert", func(block uintptr, _ bool, _ string) { invoke(block) })
	confirm := func(block uintptr, accept bool, _ string) {
		value := uintptr(0)
		if accept {
			value = 1
		}
		invoke(block, value)
	}
	dialog("webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:", "confirm", confirm)
	dialog("webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:", "prompt", func(block uintptr, accept bool, text string) {
		value := objc.ID(0)
		if accept {
			value = str(text)
		}
		invoke(block, uintptr(value))
	})
	// 离开前确认。系统没有公开这个方法，缺少时网页会直接离开。
	class.AddMethod(sel("_webView:runBeforeUnloadConfirmPanelWithMessage:initiatedByFrame:completionHandler:"), objc.NewIMP(func(_ objc.ID, _ objc.SEL, web, message, _ objc.ID, block uintptr) {
		block = copyBlock(block)
		if p := pagesByView[web]; p != nil {
			p.ask("beforeunload", goString(message), nil, func(accept bool, _ string) { confirm(block, accept, "") })
			return
		}
		confirm(block, true, "")
	}), "v@:@@@@?")
	media := "webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:"
	handler := func(before *uintptr) objc.IMP {
		return objc.NewIMP(func(self objc.ID, cmd objc.SEL, web, origin, frame objc.ID, kind int, block uintptr) {
			p := pagesByView[web]
			if p == nil {
				if *before != 0 {
					purego.SyscallN(*before, uintptr(self), uintptr(cmd), uintptr(web), uintptr(origin), uintptr(frame), uintptr(kind), block)
					return
				}
				invoke(copyBlock(block), 2)
				return
			}
			block = copyBlock(block)
			url := goString(origin.Send(sel("protocol"))) + "://" + goString(origin.Send(sel("host")))
			if port := objc.Send[int](origin, sel("port")); port != 0 {
				url += fmt.Sprintf(":%d", port)
			}
			types := [][]string{{"video"}, {"audio"}, {"video", "audio"}}[min(max(kind, 0), 2)]
			p.ask("media", "", map[string]any{"origin": url, "mediaTypes": types}, func(accept bool, _ string) {
				decision := uintptr(2)
				if accept {
					decision = 1
				}
				invoke(block, decision)
			})
		})
	}
	var before uintptr
	if method := getMethod(class, sel(media)); method != 0 {
		before = setMethod(method, handler(&before))
	} else {
		class.AddMethod(sel(media), handler(&before), "v@:@@@q@?")
	}
}

// navigation 报告跳转的开始、重定向和主框架的 HTTP 状态码，MyGo 没有对应的通知。
func navigation(class objc.Class) {
	observe := func(name, types string, notify func(p *page, value objc.ID)) {
		args := 2
		if types == "v@:@@@?" {
			args = 3
		}
		var before uintptr
		call := func(self objc.ID, cmd objc.SEL, web, value objc.ID, block uintptr) {
			if p := pagesByView[web]; p != nil {
				notify(p, value)
			}
			if before != 0 {
				if args == 3 {
					purego.SyscallN(before, uintptr(self), uintptr(cmd), uintptr(web), uintptr(value), block)
				} else {
					purego.SyscallN(before, uintptr(self), uintptr(cmd), uintptr(web), uintptr(value))
				}
			}
		}
		imp := objc.NewIMP(call)
		if args == 2 {
			imp = objc.NewIMP(func(self objc.ID, cmd objc.SEL, web, value objc.ID) { call(self, cmd, web, value, 0) })
		}
		if method := getMethod(class, sel(name)); method != 0 {
			before = setMethod(method, imp)
		} else if args == 2 {
			// 只通知、不需要回应的方法才能补上。
			class.AddMethod(sel(name), imp, types)
		}
	}
	observe("webView:didStartProvisionalNavigation:", "v@:@@", func(p *page, _ objc.ID) { p.state("start") })
	observe("webView:didReceiveServerRedirectForProvisionalNavigation:", "v@:@@", func(p *page, _ objc.ID) { p.state("redirect") })
	observe("webView:decidePolicyForNavigationResponse:decisionHandler:", "v@:@@@?", func(p *page, response objc.ID) {
		if !objc.Send[bool](response, sel("isForMainFrame")) {
			return
		}
		reply := response.Send(sel("response"))
		if objc.Send[bool](reply, sel("isKindOfClass:"), objc.GetClass("NSHTTPURLResponse")) {
			p.host.event("page.status", p.id, map[string]any{"code": objc.Send[int](reply, sel("statusCode"))})
		}
	})
}

// disableWebRTC 关掉网页的点对点连接，它不经过代理，能用来探测内网。
func disableWebRTC(p *page) {
	preferences := objc.ID(p.NativeView()).Send(sel("configuration")).Send(sel("preferences"))
	if set := sel("_setPeerConnectionEnabled:"); objc.Send[bool](preferences, sel("respondsToSelector:"), set) {
		preferences.Send(set, false)
	}
}
