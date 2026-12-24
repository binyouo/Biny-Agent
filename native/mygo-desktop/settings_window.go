package main

import (
	"fmt"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

func (d *desktop) settingsOpen() bool {
	return d.settingsWindow != nil && !d.settingsWindow.IsDestroyed()
}

// showSettings 打开设置窗口，已经打开时移到最前。它与主窗口互不遮挡，大小和位置单独记住。
func (d *desktop) showSettings() {
	if d.settingsOpen() {
		if d.settingsWindow.IsMinimized() {
			d.settingsWindow.Restore()
		}
		d.settingsWindow.Show()
		d.settingsWindow.Focus()
		return
	}
	window := mygo.NewWindow(mygo.WindowOptions{
		Title: "设置", Width: 980, Height: 740, MinWidth: 680, MinHeight: 520, StateKey: "settings", DisableFullScreen: true,
		TitleBarStyle: mygo.TitleBarHiddenInset, TrafficLightPosition: &mygo.Point{X: 20, Y: 19}, TitleBarHeight: 40, Content: ui.View(d.store.SettingsView),
	})
	d.settingsWindow = window
	window.OnClose(func(e *mygo.CloseEvent) {
		// 有未保存的更改时先在窗口里问清楚。同意后设置已经关闭，会再走到这里放行。
		if !d.quitting && !e.Quitting && d.settingsWindow == window && d.store.SettingsOpen() {
			e.PreventDefault()
			window.Update(func() { d.store.CloseSettings(func(bool) {}) })
		}
	})
	window.OnClosed(func() {
		if d.settingsWindow == window {
			d.settingsWindow = nil
		}
	})
}

// hideSettings 在设置同意关闭后关掉窗口。此时还在窗口自己的事件里，等这次处理结束再关。
func (d *desktop) hideSettings() {
	window := d.settingsWindow
	d.settingsWindow = nil
	if window != nil {
		d.queue.Post(window.Close)
	}
}

func (d *desktop) captureSettings(done func([]byte, error)) {
	window := d.settingsWindow
	if !d.settingsOpen() {
		done(nil, fmt.Errorf("设置窗口已关闭"))
		return
	}
	go func() { done(window.CapturePage()) }()
}

// dialogParent 是系统面板依附的窗口：用户正在用设置时是设置窗口，其余时候是主窗口。
func (d *desktop) dialogParent() *mygo.Window {
	if d.settingsOpen() && d.settingsWindow.IsFocused() {
		return d.settingsWindow
	}
	return d.window
}
