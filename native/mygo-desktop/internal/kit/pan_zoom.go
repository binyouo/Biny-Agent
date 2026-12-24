package kit

import (
	"fmt"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

const (
	panZoomMin  = 25
	panZoomMax  = 400
	panZoomStep = 25
)

// PanZoom 是对话里可以直接拖动和缩放的图片。普通滚轮仍然滚动对话，按住 Cmd 或 Ctrl 滚动、双指捏合才缩放。
type PanZoom struct {
	zoom     *ui.Signal[int]
	offset   *ui.Signal[ui.Point]
	dragging *ui.Signal[bool]
	width    *ui.Signal[float32]
}

func NewPanZoom() *PanZoom {
	return &PanZoom{zoom: ui.NewSignal(100), offset: ui.NewSignal(ui.Point{}), dragging: ui.NewSignal(false), width: ui.NewSignal(float32(0))}
}

func (p *PanZoom) by(percent int) {
	p.zoom.Set(min(panZoomMax, max(panZoomMin, p.zoom.Peek()+percent)))
}

// Reset 回到完整显示。
func (p *PanZoom) Reset() {
	p.zoom.Set(100)
	p.offset.Set(ui.Point{})
}

func (p *PanZoom) moved() bool { return p.zoom.Get() != 100 || p.offset.Get() != (ui.Point{}) }

// View 按宽度完整显示图片，高度不超过 limit。
func (p *PanZoom) View(src func() ui.ImageSource, label string, limit float32, attrs ...st.Attr) ui.Element {
	size := func() ui.Size {
		w, h := ui.ImageSize(src())
		w, h = max(1, w), max(1, h)
		fit := min(1, limit/h)
		if width := p.width.Get(); width > 0 {
			fit = min(fit, width/w)
		}
		return ui.Size{Width: w * fit, Height: h * fit}
	}
	var start ui.Point
	box := ui.Box().Role(ui.RoleGroup).Label(label).Style(st.Width(st.Fill), st.Height(func() float32 { return max(48, size().Height) }), st.Align(st.Center), st.Justify(st.Center), st.Overflow(st.Clip),
		st.Cursor(st.CursorGrab), st.When(p.dragging.Get, st.Cursor(st.CursorGrabbing))).Style(attrs...)
	ui.Watch(box.Size().Get, func(size, _ ui.Size) { p.width.Set(size.Width) })
	box.OnPointer(func(e ui.PointerEvent) {
		switch e.Kind {
		case ui.PointerPress:
			if e.Button == 0 {
				offset := p.offset.Peek()
				start = ui.Point{X: e.Window.X - offset.X, Y: e.Window.Y - offset.Y}
				p.dragging.Set(true)
			}
		case ui.PointerMove:
			if p.dragging.Peek() {
				p.offset.Set(ui.Point{X: e.Window.X - start.X, Y: e.Window.Y - start.Y})
			}
		case ui.PointerRelease, ui.PointerCancel:
			p.dragging.Set(false)
		}
	}).OnScroll(func(e ui.ScrollEvent) bool {
		if e.Mods&(ui.Cmd|ui.Ctrl) == 0 || e.DY == 0 {
			return false
		}
		switch {
		case e.Precise: // 触控板连续上报，按移动距离缩放。
			p.by(int(-e.DY / 2))
		case e.DY > 0:
			p.by(-panZoomStep)
		default:
			p.by(panZoomStep)
		}
		return true
	}).OnPinch(func(pinch ui.Pinch) {
		p.zoom.Set(min(panZoomMax, max(panZoomMin, int(float32(p.zoom.Peek())*pinch.Scale+.5))))
	}).Children(func() {
		ui.Image(src).Fit(ui.Contain).Style(st.NoShrink(true), st.Width(func() float32 { return size().Width }), st.Height(func() float32 { return size().Height }),
			st.X(func() float32 { return p.offset.Get().X }), st.Y(func() float32 { return p.offset.Get().Y }), st.Scale(func() float32 { return float32(p.zoom.Get()) / 100 }))
	})
	return box
}

// Controls 是缩放按钮，name 用来区分同一窗口里的多张图。
func (p *PanZoom) Controls(name string) {
	IconButton("minus", 24, 13, "缩小"+name, func() { p.by(-panZoomStep) }).Disabled(func() bool { return p.zoom.Get() <= panZoomMin })
	ui.Text(func() string { return fmt.Sprintf("%d%%", p.zoom.Get()) }).Style(Font(11), Tabular, st.MinWidth(34), st.TextAlign(st.Center), st.TextColor(Tertiary))
	IconButton("add", 24, 13, "放大"+name, func() { p.by(panZoomStep) }).Disabled(func() bool { return p.zoom.Get() >= panZoomMax })
	IconButton("undo", 24, 13, "还原"+name, p.Reset).Disabled(func() bool { return !p.moved() })
}
