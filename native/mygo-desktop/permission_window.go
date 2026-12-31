package main

import (
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/host"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/permission"
)

// permissionWindow 是贴在系统设置下方的提示条。面板不激活 Biny，系统设置仍在前台。
type permissionWindow struct {
	d      *desktop
	window *mygo.Window
	placed permission.Frame
}

func (d *desktop) newPermissionGuide(layout host.Layout, executable string) *permission.Guide {
	if !kit.Mac {
		return nil
	}
	return permission.New(permission.Mac{
		Helper: layout.PermissionHelper, Executable: executable, BundleID: "com.biny.desktop",
		OpenURL: mygo.Shell.OpenExternal, RevealPath: func(path string) { _ = mygo.Shell.RevealItem(path) },
	}, &d.permissionWindow, func(fn func()) { d.queue.Post(fn) })
}

func (d *desktop) grantPermission(kind string, done func(error)) {
	d.permissions.Start(permission.Kind(kind), done)
}

func (p *permissionWindow) Open() {
	p.placed = permission.Frame{}
	window := mygo.NewWindow(mygo.WindowOptions{
		Title: "授权 Biny", Width: permission.Width, Height: permission.Height, Hidden: true, Frameless: true, Transparent: true, Panel: true, AlwaysOnTop: true, SkipTaskbar: true,
		DisableResize: true, DisableMove: true, Content: ui.View(p.d.permissions.View),
	})
	window.SetVisibleOnAllWorkspaces(true)
	window.OnClosed(func() {
		if p.window == window {
			p.window = nil
			p.d.queue.Post(p.d.permissions.Close)
		}
	})
	p.window = window
}

func (p *permissionWindow) Place(settings permission.Frame) {
	if p.window == nil || p.window.IsDestroyed() {
		return
	}
	area := mygo.Screen.DisplayMatching(mygo.Rectangle(settings)).WorkArea
	if next := permission.Below(settings, permission.Frame(area)); next != p.placed {
		p.placed = next
		p.window.SetBounds(mygo.Rectangle(next))
	}
	if !p.window.IsVisible() {
		p.window.ShowInactive()
	}
}

// Close 可能由提示条自己的按钮触发，等这次事件处理结束再关。
func (p *permissionWindow) Close() {
	window := p.window
	p.window = nil
	if window != nil {
		p.d.queue.Post(window.Close)
	}
}
