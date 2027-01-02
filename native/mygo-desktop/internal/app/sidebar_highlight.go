package app

import (
	"math"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/shader"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	groundTime = 300 * time.Millisecond
	lampRadius = float32(36)
)

type sessionGroundMatch struct{}

// sessionGround 是当前会话行的底色块。整个侧栏同一时刻只有一块，换行时从旧位置滑到新位置。
func sessionGround() {
	ui.Box().IgnoreInput(true).Style(
		st.Position(st.Absolute), st.Top(0), st.Bottom(0), st.Left(16), st.Right(0), st.ZIndex(-1), st.Radius(rowRadius), st.Background(sessionTint),
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: groundTime, Ease: ui.CubicBezier(0.25, 0.9, 0.3, 1)}, Match: sessionGroundMatch{}}),
	)
}

var (
	sessionTint = kit.Fade(kit.Text, 0.065)
	// lampPeak 是光斑中心的颜色，浅色往墨黑压深，深色往近白提亮。
	lampPeak = st.LightDark(st.Hex("#0a0a0a"), st.Hex("#f8f8f8"))

	lampShader = shader.MustCompile(`package main

var Center float
var Radius float
var Lit float
var Peak vec4
var Rest vec4

func ColorEffect(pos vec2, color vec4) vec4 {
	if color.a <= 0 || Lit <= 0 {
		return color
	}
	// 图层像素为预乘色，还原后再混合，避免字形抗锯齿边缘发暗。
	rgb := color.rgb / color.a
	// 彩色像素（表情、未读圆点）保持原色。
	if max(rgb.r, max(rgb.g, rgb.b))-min(rgb.r, min(rgb.g, rgb.b)) > 0.12 {
		return color
	}
	hot := mix(rgb, Peak.rgb, Lit)
	far := mix(rgb, Rest.rgb, Lit*0.15)
	mid := mix(far, hot, 0.45)
	d := abs(pos.x-Center) / Radius
	c := far
	if d <= 0.12 {
		c = hot
	} else if d <= 0.45 {
		c = mix(hot, mid, (d-0.12)/0.33)
	} else if d < 1.0 {
		c = mix(mid, far, (d-0.45)/0.55)
	}
	return vec4(c*color.a, color.a)
}
`)
	lampCenter = lampShader.Uniform("Center")
	lampReach  = lampShader.Uniform("Radius")
	lampLit    = lampShader.Uniform("Lit")
	lampHot    = lampShader.Uniform("Peak")
	lampRest   = lampShader.Uniform("Rest")
)

// rowLamp 是跟随鼠标的光：照亮标题里离鼠标最近的一段，鼠标移开后淡出。
type rowLamp struct {
	values *shader.Values
	fx     shader.Effect
	loop   *ui.FrameLoop
	over   bool
	// x 是光的位置，to 是鼠标的位置，都相对行的左缘；lit 是亮度，0 到 1。
	x, to, lit float32
	inset      float32
}

func (l *rowLamp) EffectMargin() ui.Point { return ui.Point{} }

func (l *rowLamp) PaintEffect(p *ui.Painter, box ui.Rect, content *ui.Bitmap, inset ui.Point) {
	radius := lampRadius
	if p.ReduceMotion() {
		// 减弱动态效果时整段均匀提亮，不跟随鼠标。
		radius = max(box.W, 1) * 100
	}
	l.values.Float(lampCenter, l.x-l.inset).Float(lampReach, radius).Float(lampLit, l.lit).Color(lampHot, lampPeak).Color(lampRest, kit.Text)
	l.fx.PaintEffect(p, box, content, inset)
}

// step 让光带一点滞后地靠近鼠标，速度与帧率无关；停稳后不再要求新的帧。
func (l *rowLamp) step(delta time.Duration) bool {
	frames := float64(min(max(delta.Seconds(), 0), 0.1) * 60)
	ease := func(rate float64) float32 { return float32(1 - math.Pow(1-rate, frames)) }
	goal, rate := float32(0), 0.1
	if l.over {
		goal, rate = 1, 0.22
		l.x += (l.to - l.x) * ease(0.22)
	}
	l.lit += (goal - l.lit) * ease(rate)
	moving := l.over && math.Abs(float64(l.to-l.x)) > 0.3
	if math.Abs(float64(goal-l.lit)) <= 0.004 {
		l.lit = goal
	} else {
		moving = true
	}
	return moving
}

// lampOn 给一行装上跟随鼠标的光。target 是行里被照亮的部分，on 为假时（当前会话、多选中）光淡出。
// 只有被照亮的行才有效果层和逐帧更新，其余行没有开销。
func lampOn(row, target ui.Element, on func() bool) {
	hovered, glowing := ui.NewSignal(false), ui.NewSignal(false)
	l := &rowLamp{}
	lit := func() bool { return hovered.Get() && on() }
	row.OnHover(func(in bool) { hovered.Set(in) }).OnPointerMove(func(x, _ float32) {
		l.to = x
		if l.lit == 0 {
			l.x = x
		}
		if l.over && l.loop != nil {
			l.loop.Start()
		}
	})
	ui.Watch(lit, func(now, _ bool) {
		l.over = now
		if now {
			glowing.Set(true)
		}
		if l.loop != nil {
			l.loop.Start()
		}
	})
	ui.Show(glowing.Get, func() {
		l.values = lampShader.NewValues()
		l.fx = lampShader.Effect(shader.Options{Values: l.values})
		target.Effect(l)
		l.loop = ui.OnFrame(func(f ui.Frame) bool {
			l.inset = target.Bounds().X - row.Bounds().X
			moving := l.step(f.Delta)
			target.Repaint()
			if !moving && !l.over {
				glowing.Set(false)
			}
			return moving
		})
		ui.OnCleanup(func() {
			l.loop = nil
			target.Effect(nil)
		})
	})
}
