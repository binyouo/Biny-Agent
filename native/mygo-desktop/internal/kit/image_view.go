package kit

import (
	"fmt"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// PanSurface 保留触控板滚动，只在内容超出视口时接受按住左键拖动。double 不为空时处理双击。
func PanSurface(el ui.Element, double func(at ui.Point)) *ui.ScrollState {
	scroll := ui.NewScrollState()
	dragging := ui.NewSignal(false)
	canPan := func() bool { return scroll.MaxX() > 0 || scroll.MaxY() > 0 }
	var start ui.Point
	el.TrackScroll(scroll).Style(st.Overflow(st.ScrollBoth), st.When(canPan, st.Cursor(st.CursorGrab)), st.When(dragging.Get, st.Cursor(st.CursorGrabbing))).OnPointer(func(e ui.PointerEvent) {
		switch e.Kind {
		case ui.PointerPress:
			if e.Button == 0 && e.Clicks == 2 && double != nil {
				double(ui.Point{X: e.X, Y: e.Y})
			} else if e.Button == 0 && ui.Untrack(canPan) {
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
	// anchor 是缩放时保持不动的位置，按查看区计；空值为中央。
	anchor *ui.Point
}

const imageZoomMax = 400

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

func (v *ImageView) percent() int { return max(1, int(v.scale()*100+.5)) }

// zoomTo 以 at 为中心缩放，at 为空时以查看区中央为中心。
func (v *ImageView) zoomTo(percent int, at *ui.Point) {
	v.anchor = at
	v.zoom.Set(percent)
}

func (v *ImageView) zoomBy(factor float32, at *ui.Point) {
	n := ui.Untrack(v.percent)
	next := int(float32(n)*factor + .5)
	if factor > 1 {
		next = max(n+1, next)
	} else {
		next = min(n-1, next)
	}
	v.zoomTo(min(imageZoomMax, max(1, next)), at)
}

func (v *ImageView) Controls(size float32) {
	FilledIconButton("minus", size, 14, "缩小图片", func() { v.zoomBy(1/1.25, nil) }).Disabled(func() bool { return v.percent() <= 1 })
	ui.ButtonBase().Label("原始大小").Tooltip("原始大小").OnClick(func() { v.zoomTo(100, nil) }).Style(st.MinWidth(42), st.Height(size), st.Align(st.Center), st.Justify(st.Center), st.Radius(6), st.Hover(st.Background(Hover)), FocusRing).Children(func() {
		ui.Text(func() string { return fmt.Sprintf("%d%%", v.percent()) }).Style(Font(11), st.TextColor(Secondary), Tabular)
	})
	FilledIconButton("add", size, 14, "放大图片", func() { v.zoomBy(1.25, nil) }).Disabled(func() bool { return v.percent() >= imageZoomMax })
	FilledIconButton("undo", size, 14, "向左旋转图片", func() { v.angle.Set((v.angle.Peek() - 90) % 360) })
	FilledIconButton("redo", size, 14, "向右旋转图片", func() { v.angle.Set((v.angle.Peek() + 90) % 360) })
	FilledIconButton("expand", size, 14, "适应窗口", func() { v.zoom.Set(0); v.angle.Set(0) })
}

// Canvas 是查看区。触控板滚动和拖动平移；鼠标滚轮、按住 Cmd 或 Ctrl 滚动、双指捏合缩放；双击在适应窗口和放大之间切换。
func (v *ImageView) Canvas(attrs ...st.Attr) {
	port := ui.Column().Role(ui.RoleGroup).Label("图片查看区").Style(st.Width(st.Fill), st.MinHeight(0), st.Background(Code), st.Align(st.Start)).Style(attrs...)
	scroll := PanSurface(port, func(at ui.Point) {
		switch {
		case v.zoom.Peek() != 0:
			v.zoomTo(0, nil)
		case ui.Untrack(v.scale) < 1:
			v.zoomTo(100, &at)
		default:
			v.zoomTo(200, &at)
		}
	})
	port.OnScroll(func(e ui.ScrollEvent) bool {
		if e.DY == 0 || e.Precise && e.Mods&(ui.Cmd|ui.Ctrl) == 0 {
			return false
		}
		factor := float32(1.1)
		if e.Precise {
			factor = 1 + min(.5, max(e.DY, -e.DY)/200)
		}
		if e.DY > 0 {
			factor = 1 / factor
		}
		v.zoomBy(factor, &ui.Point{X: e.X, Y: e.Y})
		return true
	}).OnPinch(func(pinch ui.Pinch) {
		if pinch.Scale > 0 && pinch.Scale != 1 {
			v.zoomBy(pinch.Scale, &ui.Point{X: pinch.X, Y: pinch.Y})
		}
	})
	ui.Watch(port.Size().Get, func(size, _ ui.Size) { v.port.Set(size) })
	type layout struct {
		canvas, image ui.Size
		angle         int
	}
	// 旋转改变占用的空间，绘制仍使用原图宽高比。只在有余量的方向居中，避免大图左上角无法滚到。
	measure := func() layout {
		viewport, size, scale := v.port.Get(), v.extent(), v.scale()
		image := ui.Size{Width: size.Width * scale, Height: size.Height * scale}
		return layout{ui.Size{Width: max(viewport.Width, image.Width), Height: max(viewport.Height, image.Height)}, image, v.angle.Get()}
	}
	canvas := func() ui.Size { return measure().canvas }
	ui.Watch(measure, func(next, prev layout) {
		frame := v.port.Peek()
		at := ui.Point{X: frame.Width / 2, Y: frame.Height / 2}
		if v.anchor != nil {
			at, v.anchor = *v.anchor, nil
		}
		// 缩放前后让 at 对准图片上的同一点；刚打开或旋转后回到中央。
		place := func(at, offset, canvas, image, nextCanvas, nextImage float32) float32 {
			ratio := float32(.5)
			if image > 0 && prev.angle == next.angle {
				ratio = (offset + at - (canvas-image)/2) / image
			}
			return max(0, (nextCanvas-nextImage)/2+ratio*nextImage-at)
		}
		scroll.ScrollTo(place(at.X, scroll.X(), prev.canvas.Width, prev.image.Width, next.canvas.Width, next.image.Width),
			place(at.Y, scroll.Y(), prev.canvas.Height, prev.image.Height, next.canvas.Height, next.image.Height))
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
