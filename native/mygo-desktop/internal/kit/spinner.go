package kit

import (
	"math"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Spinning 是图标，busy 为真时匀速转动。
func Spinning(name string, size float32, busy ui.Reader[bool], period time.Duration) ui.Element {
	box := ui.Box().Style(st.Size(size), st.NoShrink(true))
	return box.Children(func() {
		ui.Show(busy.Get, func() {
			turn := ui.Keyframes([]ui.Keyframe{{}, {At: period, Value: 360}}, ui.KeyframeOptions{Repeat: ui.RepeatForever})
			ui.Box().Style(st.Size(size), ui.LivePose(ui.AnimatedPose{Rotate: turn})).Children(func() { Icon(name, size) })
		}, func() { Icon(name, size) })
	})
}

// Ring 画一段转动的圆弧，track 是底环颜色。
func Ring(size, width float32, color, track st.Color, period time.Duration) ui.Element {
	turn := ui.Loop(period, ui.Linear)
	ring := ui.Box().Style(st.Size(size), st.NoShrink(true)).AccessHidden(true)
	ring.Draw(func(p *ui.Painter, r ui.Rect) {
		DrawArc(p, r, width, 0, 1, track)
		at := turn.Peek()
		if p.ReduceMotion() {
			at = 0
		}
		DrawArc(p, r, width, at, at+0.25, color)
	})
	ui.Effect(func() { turn.Get(); ring.Repaint() })
	return ring
}

// DrawArc 在 r 内画圆弧，from 和 to 是从正上方顺时针算起的圈数。
func DrawArc(p *ui.Painter, r ui.Rect, width, from, to float32, color st.Color) {
	const k = 0.5522848
	radius := (min(r.W, r.H) - width) / 2
	x, y, c := r.X+r.W/2, r.Y+r.H/2, radius*k
	circle := &ui.Path{}
	circle.MoveTo(x, y-radius)
	// 画两圈，跨过起点的弧也是连续的一段。
	for range 2 {
		circle.CubeTo(x+c, y-radius, x+radius, y-c, x+radius, y)
		circle.CubeTo(x+radius, y+c, x+c, y+radius, x, y+radius)
		circle.CubeTo(x-c, y+radius, x-radius, y+c, x-radius, y)
		circle.CubeTo(x-radius, y-c, x-c, y-radius, x, y-radius)
	}
	p.StrokePath(circle.Cap(ui.RoundCap).Trim(from/2, to/2), width, color)
}

// Turn 是展开箭头，收起时朝右。
func Turn(open *ui.Signal[bool], size float32, duration time.Duration) ui.Element {
	return ui.Box().Style(st.Size(size), st.NoShrink(true), st.Rotate(-90), st.When(open, st.Rotate(0)), ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: duration, Ease: ui.CubicBezier(0.33, 1, 0.68, 1)}, Pose: true})).Children(func() { Icon("chevron", size) })
}

// SmallSwitch 是弹层和工具条里的开关，与设置里的开关同为 32×19：一大一小两种开关放在一起会被当成两种控件。
func SmallSwitch(checked func() bool, label string, toggle func()) ui.Element {
	slide := ui.Animate(&ui.Transition{Animation: Lively, Colors: true, Pose: true})
	return ui.ButtonBase().Group().Role(ui.RoleSwitch).Label(label).Checked(checked).FocusRing(false).OnClick(toggle).Style(
		st.Width(32), st.Height(19), st.NoShrink(true), st.Padding(2), st.Radius(999), st.Align(st.Start), st.Justify(st.Start), st.Background(SwitchOff), st.When(checked, st.Background(SwitchOn)), FocusRing, slide,
	).Children(func() {
		ui.Box().Style(st.Size(15), st.Radius(999), st.Background(SwitchThumb), SwitchKnobShadow, st.GroupPressed(st.ScaleX(1.15)), st.When(checked, st.X(13), st.Background(SwitchThumbOn)), slide)
	})
}

// FadeBottom 让滚动区底部 height 高的内容逐渐变淡，height 为 0 时不处理。
func FadeBottom(scroll ui.Element, height func() float32) {
	ui.Effect(func() {
		fade, total := height(), scroll.LayoutBounds().H
		if fade <= 0 || total <= fade {
			scroll.Mask()
			return
		}
		black := st.RGB(0, 0, 0)
		scroll.Mask(ui.Mask{Image: ui.LinearGradient{Angle: 180, Stops: []ui.GradientStop{{Color: black, At: 0}, {Color: black, At: 1 - fade/total}, {Color: st.Transparent, At: 1}}}})
	})
}

// Shimmer 是正在进行的说明文字，一道亮色从左到右扫过。
func Shimmer(text func() string, style ...st.Attr) ui.Element {
	label := ui.Text(text).Style(st.Of(style...), st.TextColor(Fade(Text, 0.92)))
	at, last := ui.Loop(2*time.Second, ui.Linear), float32(-1)
	ui.Effect(func() {
		step := float32(math.Floor(float64(at.Get()) * 48))
		if step == last {
			return
		}
		last = step
		// 亮带宽为文字的一半，从左侧外移到右侧外。
		x := -0.5 + 1.75*step/48
		stop := func(offset, alpha float32) ui.GradientStop {
			return ui.GradientStop{Color: st.RGBA(0, 0, 0, alpha), At: min(max(x+offset, 0), 1)}
		}
		const dim = 0.48 / 0.92
		label.Mask(ui.Mask{Image: ui.LinearGradient{Angle: 90, Stops: []ui.GradientStop{stop(0, dim), stop(0.2, 1), stop(0.3, 1), stop(0.5, dim)}}})
	})
	return label
}
