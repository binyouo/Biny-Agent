package kit

import (
	"math"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/shader"
)

// 阴影分层与动效取值移植自 Lobe MyGo（MIT，见 THIRD_PARTY_NOTICES.txt）。
// 该库基于旧版即时模式接口，与这里使用的 MyGo 版本不能同时编译，所以只移植设计。

func layer(y, blur, spread, light, dark float32) st.BoxShadow {
	return st.BoxShadow{Y: y, Blur: blur, Spread: spread, Color: black(light, dark)}
}

// rim 是浮层最外圈的细描边，深色下提亮、浅色下压暗，让边缘在任何背景上都清楚。
var rim = st.BoxShadow{Spread: 0.5, Color: st.LightDark(st.RGBA(0, 0, 0, 0.10), st.RGBA(255, 255, 255, 0.14))}

// 三级高度。每级由几层由近到远的阴影叠成，比单层大模糊更接近真实光照。
var (
	// Lift 用于贴在页面上的卡片、滑块和按钮。
	Lift = st.Shadow(layer(1, 2, 0, 0.05, 0.20), layer(2, 6, 0, 0.03, 0.14))
	// ThumbShadow 用于开关、滑杆和分段控件的滑块。
	ThumbShadow = st.Shadow(st.BoxShadow{Spread: 0.5, Color: Fade(Text, 0.08)}, layer(1, 2, 0, 0.10, 0.26), layer(2, 6, 0, 0.05, 0.16))
	// Float 用于菜单、弹层、提示和悬浮工具条。
	Float = st.Shadow(rim, layer(1.5, 3, 0, 0.04, 0.16), layer(6, 12, -2, 0.06, 0.20), layer(16, 32, -4, 0.10, 0.28))
	// Modal 用于对话框和二级弹窗。
	Modal = st.Shadow(rim, layer(2, 4, 0, 0.04, 0.16), layer(10, 20, 0, 0.06, 0.20), layer(20, 40, 0, 0.08, 0.24), layer(40, 80, 0, 0.10, 0.28))
)

// 品牌渐变取自头像的蓝紫色。两端与白字的对比度都不低于 4.5:1。
var (
	brandFrom = pair("#2a6be8", "#2f5fc8")
	brandTo   = pair("#6a55e8", "#5a49c4")
	brandLit  = pair("#2360d8", "#3a6bd6")
	brandEnd  = pair("#5d47dc", "#6654d2")

	Brand      = ui.LinearGradient{From: brandFrom, To: brandTo, Angle: 135, Oklab: true}
	BrandHover = ui.LinearGradient{From: brandLit, To: brandEnd, Angle: 135, Oklab: true}
	// OnBrand 是渐变上的文字和图标。
	OnBrand = st.RGB(255, 255, 255)
	// BrandGlow 是主要动作下方的同色光晕，顶部一道内高光。
	BrandGlow = st.Shadow(
		st.BoxShadow{Y: 1, Inset: true, Color: st.RGBA(255, 255, 255, 0.22)},
		st.BoxShadow{Y: 3, Blur: 10, Spread: -2, Color: Fade(brandTo, 0.42)},
	)
)

// PrimaryFill 是界面里每组动作中最主要那一个的底色。
var PrimaryFill = st.Of(ui.GradientFill(Brand), st.TextColor(OnBrand), BrandGlow, st.Hover(ui.GradientFill(BrandHover)))

var (
	glassShader = shader.MustCompile(`package main

var Tint vec4
var Solid vec4
var Rim float
var Corner float

func edge(p vec2, half vec2, r float) float {
	q := abs(p) - half + vec2(r)
	return length(max(q, vec2(0))) + min(max(q.x, q.y), 0) - r
}

func Fragment(dst vec4, pos vec2) vec4 {
	half := rectSize() / 2
	p := pos - half
	d := edge(p, half, Corner)
	// 边缘 14 DIP 内把取样点往里推，像透过镜片的弧边。
	bend := 1 - smoothstep(0, 14, -d)
	n := normalize(vec2(edge(p+vec2(1, 0), half, Corner)-d, edge(p+vec2(0, 1), half, Corner)-d) + vec2(0.0001))
	b := backdropSample(pos - n*bend*bend*12)
	// 网页由系统在下层合成，这里读到的是透明，用实色补上。
	c := b.rgb + Solid.rgb*(1-b.a)
	gray := dot(c, vec3(0.299, 0.587, 0.114))
	c = clamp(mix(vec3(gray), c, 1.6), vec3(0), vec3(1))
	c = mix(c, Tint.rgb, Tint.a)
	// 光从上方来：上缘最亮，下缘次之。
	light := smoothstep(-1.6, -0.2, d) * (0.35 + 0.65*abs(n.y))
	return vec4(clamp(c+vec3(Rim*light), vec3(0), vec3(1)), 1)
}
`)
	glassTint   = glassShader.Uniform("Tint")
	glassSolid  = glassShader.Uniform("Solid")
	glassRim    = glassShader.Uniform("Rim")
	glassCorner = glassShader.Uniform("Corner")

	glassFill = fade(Raised, 0.74, 0.70)
)

// Glass 是菜单、弹层和悬浮工具条的材质：下方内容模糊、提色后透出来，边缘折射并受光。
// 没有 GPU 或用户要求降低透明度时改为实色，文字对比度不变。
type Glass struct{}

func (Glass) PaintMaterial(p *ui.Painter, box ui.Rect, radii [4]float32) {
	if !p.Accelerated() || p.Preferences().ReduceTransparency || p.Preferences().HighContrast {
		p.FillRadii(box, radii, Raised)
		return
	}
	lit := float32(0.35)
	if p.Theme().Dark {
		lit = 0.16
	}
	values := glassShader.NewValues().Color(glassTint, glassFill).Color(glassSolid, Raised).Float(glassRim, lit).Float(glassCorner, radii[0])
	glassShader.Draw(p, box, shader.Options{Values: values, BackdropBlur: 14, Radius: radii[0]})
}

var (
	// HoverTint、PressTint 用在玻璃等半透明底上，跟随下方颜色而不是盖住它。
	HoverTint = Fade(Text, 0.08)
	PressTint = Fade(Text, 0.13)
	// SelectedTint 是当前会话、当前页面的底色，带一点强调色。
	SelectedTint = fade(Accent, 0.12, 0.17)
)

// popupMotion 让浮层从锚点弹出，收起时快速淡出，不挡住下一步操作。
var popupMotion = st.Of(
	ui.Animate(&ui.Transition{Animation: Snappy, Opacity: true, Pose: true, ExitDuration: 90 * time.Millisecond, ExitEase: ui.CubicBezier(0.4, 0, 1, 1), Flip: true}),
	st.Enter(st.Opacity(0), st.Y(-6), st.Scale(0.94)), st.Exit(st.Opacity(0), st.Y(-3), st.Scale(0.97)),
)

// Floating 是浮层的共同外观，材质由调用方用 Material(Glass{}) 填充。
var Floating = st.Of(st.Radius(12), st.TextColor(Text), Float, popupMotion)

// roundRect 从顶边中点开始顺时针描出圆角矩形。
func roundRect(r ui.Rect, radius float32) *ui.Path {
	const k = 0.5522848
	radius = min(radius, r.W/2, r.H/2)
	c, right, bottom := radius*(1-k), r.X+r.W, r.Y+r.H
	path := &ui.Path{}
	path.MoveTo(r.X+r.W/2, r.Y).LineTo(right-radius, r.Y).CubeTo(right-c, r.Y, right, r.Y+c, right, r.Y+radius)
	path.LineTo(right, bottom-radius).CubeTo(right, bottom-c, right-c, bottom, right-radius, bottom)
	path.LineTo(r.X+radius, bottom).CubeTo(r.X+c, bottom, r.X, bottom-c, r.X, bottom-radius)
	return path.LineTo(r.X, r.Y+radius).CubeTo(r.X, r.Y+c, r.X+c, r.Y, r.X+radius, r.Y).Close()
}

// RunningEdge 在 busy 期间沿 box 的边框画一道缓慢流动的品牌色光。每秒重绘 30 次，减弱动态效果时静止。
func RunningEdge(box ui.Element, radius float32, busy func() bool) {
	ui.Show(busy, func() {
		turn, last := ui.Loop(3600*time.Millisecond, ui.Linear), float32(-1)
		box.DrawOver(func(p *ui.Painter, r ui.Rect) {
			angle := turn.Peek() * 360
			if p.ReduceMotion() {
				angle = 0
			}
			clear := Fade(brandFrom, 0)
			edge := ui.ConicGradient{Angle: angle, Oklab: true, Stops: []ui.GradientStop{
				{Color: clear, At: 0}, {Color: brandFrom, At: 0.16}, {Color: brandTo, At: 0.30}, {Color: Fade(brandTo, 0), At: 0.46},
				{Color: clear, At: 0.5}, {Color: Fade(brandFrom, 0.7), At: 0.66}, {Color: Fade(brandTo, 0.7), At: 0.80}, {Color: Fade(brandTo, 0), At: 0.96}, {Color: clear, At: 1},
			}}
			line := ui.Rect{X: r.X + 0.75, Y: r.Y + 0.75, W: r.W - 1.5, H: r.H - 1.5}
			p.StrokePathConicGradient(roundRect(line, radius-0.75), 1.5, edge)
		})
		ui.OnCleanup(func() { box.DrawOver(nil); box.Repaint() })
		ui.Effect(func() {
			if step := float32(math.Floor(float64(turn.Get()) * 108)); step != last {
				last = step
				box.Repaint()
			}
		})
	})
}

// Aurora 是首页头像后面的柔和光斑，铺满所在的框。进场时展开一次，之后不再重绘。
func Aurora() ui.Element {
	spot := func(p *ui.Painter, r ui.Rect, x, y, size float32, color st.Color, alpha float32) {
		half := size / 2
		p.FillRadialGradient(ui.Rect{X: r.X + r.W*x - half, Y: r.Y + r.H*y - half, W: size, H: size}, ui.RadialGradient{Radius: half, Stops: []ui.GradientStop{
			{Color: Fade(color, alpha), At: 0}, {Color: Fade(color, alpha*0.45), At: 0.45}, {Color: Fade(color, 0), At: 1},
		}}, 0)
	}
	return ui.Box().AccessHidden(true).IgnoreInput(true).Style(
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 1100 * time.Millisecond, Ease: EaseEmphasized}, Opacity: true, Pose: true}),
		st.Enter(st.Opacity(0), st.Scale(0.72)),
	).Draw(func(p *ui.Painter, r ui.Rect) {
		alpha := float32(0.20)
		if p.Theme().Dark {
			alpha = 0.26
		}
		// 三个光斑大幅重叠，中间连成一片，两侧保留色差。
		spot(p, r, 0.42, 0.50, r.H*1.35, brandFrom, alpha)
		spot(p, r, 0.58, 0.48, r.H*1.35, brandTo, alpha)
		spot(p, r, 0.50, 0.60, r.H*0.9, AgentRose, alpha*0.5)
	})
}
