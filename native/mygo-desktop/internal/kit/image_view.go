package kit

import (
	"fmt"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// PanSurface 保留触控板滚动，只在内容超出视口时接受按住左键拖动。
func PanSurface(el ui.Element) *ui.ScrollState {
	scroll := ui.NewScrollState()
	dragging := ui.NewSignal(false)
	canPan := func() bool { return scroll.MaxX() > 0 || scroll.MaxY() > 0 }
	var start ui.Point
	el.TrackScroll(scroll).Style(st.Overflow(st.ScrollBoth), st.When(canPan, st.Cursor(st.CursorGrab)), st.When(dragging.Get, st.Cursor(st.CursorGrabbing))).OnPointer(func(e ui.PointerEvent) {
		switch e.Kind {
		case ui.PointerPress:
			if e.Button == 0 && ui.Untrack(canPan) {
				start = ui.Point{X: e.Window.X + scroll.X(), Y: e.Window.Y + scroll.Y()}
				dragging.Set(true)
			}
		case ui.PointerMove:
			if dragging.Peek() {
				scroll.ScrollTo(start.X-e.Window.X, start.Y-e.Window.Y)
			}
		case ui.PointerRelease, ui.PointerCancel:
			dragging.Set(false)
		}
	})
	return scroll
}

// ImageView 由聊天灯箱和文件面板共用。zoom 为零时跟随视口，最大为原图尺寸。
type ImageView struct {
	src         ui.ImageSource
	zoom, angle *ui.Signal[int]
	port        *ui.Signal[ui.Size]
}

func NewImageView(src ui.ImageSource) *ImageView {
	return &ImageView{src: src, zoom: ui.NewSignal(0), angle: ui.NewSignal(0), port: ui.NewSignal(ui.Size{})}
}

func (v *ImageView) extent() ui.Size {
	w, h := ui.ImageSize(v.src)
	if v.angle.Get()%180 != 0 {
		w, h = h, w
	}
	return ui.Size{Width: max(1, w), Height: max(1, h)}
}

func (v *ImageView) scale() float32 {
	if zoom := v.zoom.Get(); zoom > 0 {
		return float32(zoom) / 100
	}
	frame, size := v.port.Get(), v.extent()
	return min(1, frame.Width/size.Width, frame.Height/size.Height)
}

func (v *ImageView) Controls(size float32) {
	percent := func() int { return max(1, int(v.scale()*100+.5)) }
	FilledIconButton("minus", size, 14, "缩小图片", func() {
		n := ui.Untrack(percent)
		v.zoom.Set(max(1, min(n-1, int(float32(n)/1.25))))
	}).Disabled(func() bool { return percent() <= 1 })
	ui.ButtonBase().Label("原始大小").Tooltip("原始大小").OnClick(func() { v.zoom.Set(100) }).Style(st.MinWidth(42), st.Height(size), st.Align(st.Center), st.Justify(st.Center), st.Radius(6), st.Hover(st.Background(Hover)), FocusRing).Children(func() {
		ui.Text(func() string { return fmt.Sprintf("%d%%", percent()) }).Style(Font(11), st.TextColor(Secondary), Tabular)
	})
	FilledIconButton("add", size, 14, "放大图片", func() {
		n := ui.Untrack(percent)
		v.zoom.Set(min(400, max(n+1, int(float32(n)*1.25))))
	}).Disabled(func() bool { return percent() >= 400 })
	FilledIconButton("undo", size, 14, "向左旋转图片", func() { v.angle.Set((v.angle.Peek() - 90) % 360) })
	FilledIconButton("redo", size, 14, "向右旋转图片", func() { v.angle.Set((v.angle.Peek() + 90) % 360) })
	FilledIconButton("expand", size, 14, "适应窗口", func() { v.zoom.Set(0); v.angle.Set(0) })
}

func (v *ImageView) Canvas(attrs ...st.Attr) {
	port := ui.Column().Role(ui.RoleGroup).Label("图片查看区").Style(st.Width(st.Fill), st.MinHeight(0), st.Background(Code), st.Align(st.Start)).Style(attrs...)
	scroll := PanSurface(port)
	ui.Watch(port.Size().Get, func(size, _ ui.Size) { v.port.Set(size) })
	// 旋转改变占用的空间，绘制仍使用原图宽高比。只在有余量的方向居中，避免大图左上角无法滚到。
	canvas := func() ui.Size {
		viewport, size, scale := v.port.Get(), v.extent(), v.scale()
		return ui.Size{Width: max(viewport.Width, size.Width*scale), Height: max(viewport.Height, size.Height*scale)}
	}
	ui.Watch(canvas, func(next, _ ui.Size) {
		frame := v.port.Peek()
		scroll.ScrollTo((next.Width-frame.Width)/2, (next.Height-frame.Height)/2)
	})
	w, h := ui.ImageSize(v.src)
	port.Children(func() {
		ui.Box().Style(st.Width(func() float32 { return canvas().Width }), st.Height(func() float32 { return canvas().Height }),
			st.NoShrink(true), st.Overflow(st.Clip), st.Align(st.Center), st.Justify(st.Center)).Children(func() {
			ui.Image(func() ui.ImageSource { return v.src }).Fit(ui.Contain).Style(st.NoShrink(true), st.Width(func() float32 { return w * v.scale() }),
				st.Height(func() float32 { return h * v.scale() }), st.Rotate(func() float32 { return float32(v.angle.Get()) }))
		})
	})
}
