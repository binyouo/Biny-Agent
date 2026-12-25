package main

import (
	"slices"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/app"
)

// showRemote 为一台电脑打开独立窗口。关窗即断开并清除内容，那台电脑上的任务继续运行。
func (d *desktop) showRemote(client *app.RemoteClient) app.RemoteWindow {
	window := mygo.NewWindow(mygo.WindowOptions{
		Title: "Biny 远程", Width: 460, Height: 760, MinWidth: 360, MinHeight: 480, Content: ui.View(client.View),
	})
	d.remoteWindows = append(d.remoteWindows, window)
	window.OnEnterFullScreen(func() { window.Update(func() { client.FullScreenChanged(true) }) })
	window.OnLeaveFullScreen(func() { window.Update(func() { client.FullScreenChanged(false) }) })
	window.OnClosed(func() {
		client.Close()
		d.remoteWindows = slices.DeleteFunc(d.remoteWindows, func(open *mygo.Window) bool { return open == window })
	})
	return app.RemoteWindow{
		Focus: func() {
			window.Show()
			window.Focus()
		},
		SetTitle: window.SetTitle, SetFullScreen: window.SetFullScreen, NewPage: window.NewWebView,
	}
}
