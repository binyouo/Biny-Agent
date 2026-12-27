package kit

import (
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

// PrimaryFill 是界面里每组动作中最主要那一个的底色：平涂石墨色，不加描边和阴影，悬停提亮 8%。
var PrimaryFill = st.Of(st.Background(Primary), st.TextColor(OnPrimary), st.Hover(st.Background(PrimaryHover)))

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

// Glass 是菜单、弹层和悬浮工具条的材质：下方内容模糊后透出来，边缘折射并受光。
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
)

// popupMotion 让浮层从锚点弹出，收起时快速淡出，不挡住下一步操作。
var popupMotion = st.Of(
	ui.Animate(&ui.Transition{Animation: Snappy, Opacity: true, Pose: true, ExitDuration: 90 * time.Millisecond, ExitEase: ui.CubicBezier(0.4, 0, 1, 1), Flip: true}),
	st.Enter(st.Opacity(0), st.Y(-6), st.Scale(0.94)), st.Exit(st.Opacity(0), st.Y(-3), st.Scale(0.97)),
)

// Floating 是浮层的共同外观，材质由调用方用 Material(Glass{}) 填充。
var Floating = st.Of(st.Radius(12), st.TextColor(Text), Float, popupMotion)
