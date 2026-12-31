package webhost

import (
	"fmt"

	"github.com/egoist/mygo"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type windowOptions struct {
	ID, Page, Title                                                              string
	Bounds                                                                       rect
	Placed                                                                       bool
	MinWidth, MinHeight                                                          int
	Frameless, Transparent, Focusable, Resizable, Movable, AlwaysOnTop, NoShadow bool
	SkipTaskbar, Show, HUD                                                       bool
	Opacity                                                                      float64
	CornerRadius                                                                 int
}

// window 是只显示一个网页的窗口，例如浮窗、登录窗口和桌面控制的实时预览。
type window struct {
	host   *Host
	id     string
	native *mygo.Window
	page   *ui.Signal[string]
}

func (h *Host) createWindow(in windowOptions) (any, error) {
	w := &window{host: h, id: in.ID, page: ui.NewSignal(in.Page)}
	options := mygo.WindowOptions{
		Title: in.Title, Width: in.Bounds.Width, Height: in.Bounds.Height, MinWidth: in.MinWidth, MinHeight: in.MinHeight, UseContentSize: !in.Frameless,
		Hidden: true, Frameless: in.Frameless, Transparent: in.Transparent, DisableFocus: !in.Focusable, DisableResize: !in.Resizable, DisableMove: !in.Movable,
		AlwaysOnTop: in.AlwaysOnTop, DisableShadow: in.NoShadow, SkipTaskbar: in.SkipTaskbar, Opacity: in.Opacity, CornerRadius: in.CornerRadius,
		// 不能成为焦点的小窗口不该把 Biny 带到前面。
		Panel: !in.Focusable || in.HUD,
	}
	if in.Placed {
		options.Position = &mygo.Point{X: in.Bounds.X, Y: in.Bounds.Y}
	}
	if in.HUD {
		options.Vibrancy = mygo.VibrancyHUD
	}
	fill := []st.Attr{st.Width(st.Fill), st.Height(st.Fill)}
	options.Content = ui.View(func() {
		ui.DynamicOn(w.page.Get, func(id string) {
			if id != "" {
				h.Show(id, fill...)
			}
		})
	})
	w.native = mygo.NewWindow(options)
	h.windows[in.ID] = w
	moved := func() {
		h.event("window.bounds", w.id, map[string]any{"bounds": toRect(w.native.Bounds()), "content": toRect(w.native.ContentBounds())})
	}
	w.native.OnMove(moved)
	w.native.OnResize(moved)
	w.native.OnFocus(func() { h.event("window.focus", w.id, nil) })
	w.native.OnBlur(func() { h.event("window.blur", w.id, nil) })
	w.native.OnClosed(func() {
		if h.windows[w.id] == w {
			delete(h.windows, w.id)
			h.event("window.closed", w.id, nil)
		}
	})
	if in.Show {
		w.show(in.Focusable)
	}
	return map[string]any{"bounds": toRect(w.native.Bounds()), "content": toRect(w.native.ContentBounds())}, nil
}

func (w *window) show(focus bool) {
	if focus {
		w.native.Show()
		w.native.Focus()
		return
	}
	w.native.ShowInactive()
}

func (w *window) call(op string, in call) error {
	switch op {
	case "window.show":
		w.show(in.On)
	case "window.hide":
		w.native.Hide()
	case "window.focus":
		w.native.Focus()
	case "window.destroy":
		w.native.Destroy()
	case "window.close":
		w.native.Close()
	case "window.bounds":
		w.native.SetBounds(in.Bounds.native())
	case "window.title":
		w.native.SetTitle(in.Title)
	case "window.opacity":
		w.native.SetOpacity(in.Opacity)
	case "window.top":
		w.native.SetAlwaysOnTop(in.On)
	case "window.ignoreMouse":
		w.native.SetIgnoreMouseEvents(in.On)
	case "window.allWorkspaces":
		w.native.SetVisibleOnAllWorkspaces(in.On)
	case "window.page":
		w.native.Update(func() { w.page.Set(in.Page) })
	default:
		return fmt.Errorf("未知的窗口操作：%s", op)
	}
	return nil
}
