package main

import (
	"fmt"
	"log"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/app"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const quickChatGap = 50

// registerQuickChat 注册全局快捷键，改键后再调用一次换成新组合。只有共享模式注册：隔离档案常与正式版同时运行，两边会抢同一个组合键。
// 被其他应用占用时把原因交给设置页显示。
func (d *desktop) registerQuickChat(shared bool) {
	if !shared {
		return
	}
	next := kit.Accelerator("quick-chat")
	if next == d.quickKey {
		return
	}
	if d.quickKey != "" {
		mygo.GlobalShortcut.Unregister(d.quickKey)
		d.quickKey = ""
	}
	kit.GlobalKeyError.Set("")
	if next == "" {
		return
	}
	if err := mygo.GlobalShortcut.Register(next, d.toggleQuickChat); err != nil {
		log.Printf("快速对话快捷键不可用：%v", err)
		kit.GlobalKeyError.Set("这个组合可能已被其他应用占用，换一个试试。")
		return
	}
	d.quickKey = next
}

func (d *desktop) quickOpen() bool {
	return d.quickWindow != nil && !d.quickWindow.IsDestroyed() && d.quickWindow.IsVisible()
}

func (d *desktop) quickActions() app.QuickWindow {
	return app.QuickWindow{
		Hide: func() {
			if d.quickOpen() {
				d.quickWindow.Hide()
			}
		},
		ShowMain: d.show,
		SetClickThrough: func(on bool) {
			if d.quickWindow == nil || d.quickWindow.IsDestroyed() {
				return
			}
			d.quickWindow.SetIgnoreMouseEvents(on)
			if on {
				d.quickWindow.Blur()
			}
		},
		NewPage: func(options mygo.WebViewOptions) (*mygo.WebView, error) {
			if d.quickWindow == nil || d.quickWindow.IsDestroyed() {
				return nil, fmt.Errorf("当前窗口已关闭")
			}
			return d.quickWindow.NewWebView(options)
		},
		ChooseFiles: func(done func([]string)) { d.chooseFiles(d.quickWindow, done) },
	}
}

// toggleQuickChat 显示或收起浮窗。点击穿透时窗口收不到鼠标，快捷键先把它唤醒。
func (d *desktop) toggleQuickChat() {
	if d.quitting {
		return
	}
	if d.quickOpen() && !d.quick.ClickThrough() {
		d.quickWindow.Hide()
		return
	}
	if d.quickWindow == nil || d.quickWindow.IsDestroyed() {
		window := mygo.NewWindow(mygo.WindowOptions{
			Title: "快速对话", Width: 600, Height: 460, MinWidth: 480, MinHeight: 340, StateKey: "quick-chat", Hidden: true,
			// 面板不激活应用：原来的应用仍在前台，收起后键盘直接还给它。
			Panel: true, TitleBarStyle: mygo.TitleBarHidden, HideWindowButtons: true, Content: ui.View(d.quick.View),
		})
		window.OnBlur(func() {
			if d.quickOpen() && !d.quick.ClickThrough() {
				window.Update(d.quick.Blurred)
			}
		})
		window.OnClosed(func() {
			if d.quickWindow == window {
				d.quickWindow = nil
			}
		})
		d.quickWindow = window
	}
	if !d.quickOpen() {
		d.placeQuickChat()
	}
	d.quickWindow.Show()
	d.quickWindow.Focus()
	d.quickWindow.Update(d.quick.Opened)
}

// placeQuickChat 每次都放在鼠标所在屏幕的底部中央，只记住用户调整过的大小。
func (d *desktop) placeQuickChat() {
	area, bounds := mygo.Screen.DisplayNearestPoint(mygo.Screen.CursorScreenPoint()).WorkArea, d.quickWindow.Bounds()
	d.quickWindow.SetPosition(area.X+(area.Width-bounds.Width)/2, area.Y+max(0, area.Height-bounds.Height-quickChatGap))
}
