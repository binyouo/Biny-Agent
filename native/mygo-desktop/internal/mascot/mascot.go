package mascot

import (
	"math"
	"math/rand/v2"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/shader"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	// 圆底在原稿里的圆心和半径。
	discX, discY, discRadius = 627, 590, 675
	// headDrop 让头比原稿低一点，圆里上方留出符号的位置；睡着时再往下趴 sleepDrop。
	headDrop, sleepDrop = 110, 92
	// gazeReach 以内注视方向随指针距离线性变化，更远就只看方向。
	gazeReach = 160
)

// 动作慢时少画几帧。
const (
	activeRate = 30
	idleRate   = 20
	sleepRate  = 12
)

// Mascot 是一个会动的人物。
type Mascot struct {
	state   func() State
	pointer ui.Reader[kit.PointerAt]
	active  ui.Reader[bool]
	actor   actor
	face    *ui.Canvas
	start   time.Time
	last    float64
	seen    kit.PointerAt
	tapped  bool
	root    ui.Element
}

// New 创建人物。state 决定表情，视线跟随 pointer。
func New(state func() State, pointer ui.Reader[kit.PointerAt]) *Mascot {
	go loadArt()
	return &Mascot{state: state, pointer: pointer, actor: actor{seed: rand.Float64() * 20, random: rand.Float64}}
}

// Tap 让人物对点击作出反应，不改变状态。
func (m *Mascot) Tap() {
	m.tapped = true
	m.root.Repaint()
}

// View 画出圆底和人物，占满父元素；符号会略微超出圆底。
func (m *Mascot) View() ui.Element {
	m.root = ui.Box().Style(st.Width(st.Fill), st.Height(st.Fill)).AccessHidden(true)
	m.active = ui.Current().WindowActive()
	// 绘制函数不跟踪读取，画面静止时没有下一帧，状态和窗口的变化要主动重画。
	ui.Effect(func() {
		m.state()
		m.active.Get()
		m.root.Repaint()
	})
	return m.root.Draw(m.draw)
}

func (m *Mascot) draw(p *ui.Painter, r ui.Rect) {
	if m.start.IsZero() {
		m.start = p.Now()
	}
	state := ui.Untrack(m.state)
	// 窗口不在前台时停在静止画面，不持续耗电。
	now, still := p.Now().Sub(m.start).Seconds(), p.ReduceMotion() || !m.active.Peek()
	if at := m.pointer.Peek(); at != m.seen {
		m.seen = at
		m.actor.look = nil
		if at.Inside {
			dx, dy := float64(at.X-r.X-r.W/2), float64(at.Y-r.Y-r.H/2)
			reach := max(math.Hypot(dx, dy), gazeReach)
			m.actor.look = &look{dx / reach, dy / reach, now}
		}
	}
	if m.tapped {
		m.tapped = false
		m.actor.tap(state.Vital, now)
	}
	next := m.actor.frame(state, now, clamp(now-m.last, 0.001, 0.25), still)
	m.last = now
	if !still {
		switch {
		case state.Vital == "sleeping":
			p.AnimationFrameRate(sleepRate)
		case actText[state.Act] == "" && (state.Mood == "" || state.Mood == "calm"):
			p.AnimationFrameRate(idleRate)
		default:
			p.AnimationFrameRate(activeRate)
		}
	}
	m.paint(p, r, &next)
}

// paint 把一帧画进 r 内切的圆：立绘和五官一起变形，再叠上道具和符号。
func (m *Mascot) paint(p *ui.Painter, r ui.Rect, f *frame) {
	loaded := loadArt()
	size := min(r.W, r.H)
	unit := size / (2 * discRadius)
	density := unit * p.Scale()
	disc := ui.Rect{X: discX - discRadius, Y: discY - discRadius, W: 2 * discRadius, H: 2 * discRadius}

	// 五官画布按显示大小的两倍画，再和立绘一起变形。
	scale := min(1, density*2)
	width, height := int(math.Ceil(float64(faceWidth*scale))), int(math.Ceil(float64(faceHeight*scale)))
	if m.face == nil {
		m.face = ui.NewCanvas(width, height)
	} else if w, h := m.face.Size(); w != width || h != height {
		m.face = ui.NewCanvas(width, height)
	}
	m.face.Draw(p, func(cp *ui.Painter) {
		drawFace(brush{p: cp, alpha: 1, scale: float64(scale)}.at(-faceX, -faceY, 0, 1), loaded, &f.pose, f.time)
	})

	drop := headDrop + f.sink*sleepDrop
	left, top := r.X+(r.W-size)/2, r.Y+(r.H-size)/2
	b := brush{p: p, alpha: 1, scale: float64(unit), x: float64(left - disc.X*unit), y: float64(top - disc.Y*unit)}
	round := ui.Rect{X: left, Y: top, W: size, H: size}
	p.Fill(round, kit.Selected, size/2)
	p.Clip(round, size/2, func() {
		base, level := loaded.base.at(density)
		p.Transform(b.matrix(), func() {
			warp.Draw(p, disc, shader.Options{Images: [4]*ui.Bitmap{base, loaded.depth, m.face.Bitmap()}, Values: warp.NewValues().
				Vec2(warpOrigin, disc.X, disc.Y).Vec4(warpHead, float32(f.yaw), float32(f.pitch), float32(f.roll), float32(drop)).
				Vec3(warpBody, float32(f.sway), float32(f.breath), float32(f.lean)).Float(warpDim, float32(f.dim)).
				Float(warpPixel, 1/density).Float(warpLevel, level).Float(warpFace, scale)})
		})
		drawProps(b, &f.pose, f.time)
	})
	drawSymbols(b, &f.pose, f.time, drop-headDrop)
}

// warp 按深度让立绘跟着头转动、随呼吸起伏。变形写成「原稿的点画到哪里」，这里从画出的点反推回原稿。
var (
	warp = shader.MustCompile(`package main

var Origin vec2
var Head vec4 // yaw、pitch、roll、下移
var Body vec3 // 发梢摆动、呼吸、前倾
var Dim float
var Pixel float // 屏幕一个像素相当于多少原稿像素
var Level float // 立绘图片与原稿的比例
var Face float  // 五官画布与原稿的比例

const size = 1254.0

func moved(p vec2) vec2 {
	depth := image1Sample(clamp(p/size, vec2(0), vec2(1))*32 + 0.5).rgb
	neck := vec2(625, 965)
	arm := p - neck
	c := cos(Head.z)
	s := sin(Head.z)
	turned := neck + vec2(c*arm.x-s*arm.y, s*arm.x+c*arm.y) + Head.xy*((depth.r-0.35)*95)
	turned += vec2(Head.x*22, Head.y*15+Body.z*12-Body.y*3.5)
	torso := p + vec2(Head.x*5, -(size-p.y)*Body.y*0.012)
	out := mix(torso, turned, depth.g)
	return out + vec2(Body.x*depth.b*40, Head.w)
}

func pixelAt(p vec2) vec4 {
	c := image0Sample(p * Level)
	f := image2Sample((p - vec2(330, 430)) * Face)
	return f + c*(1-f.a)
}

func Fragment(dst vec4, pos vec2) vec4 {
	target := pos + Origin
	p := target - vec2(0, Head.w)
	for i := 0; i < 8; i++ {
		p -= moved(p) - target
	}
	if p.x < 0 || p.y < 0 || p.x > size || p.y > size {
		return vec4(0)
	}
	step := Pixel * 0.25
	c := pixelAt(p+vec2(-step, -step)) + pixelAt(p+vec2(step, -step)) + pixelAt(p+vec2(-step, step)) + pixelAt(p+vec2(step, step))
	c *= 0.25
	return vec4(c.rgb*mix(vec3(1), vec3(0.93, 0.92, 0.985), Dim), c.a)
}
`)
	warpOrigin = warp.Uniform("Origin")
	warpHead   = warp.Uniform("Head")
	warpBody   = warp.Uniform("Body")
	warpDim    = warp.Uniform("Dim")
	warpPixel  = warp.Uniform("Pixel")
	warpLevel  = warp.Uniform("Level")
	warpFace   = warp.Uniform("Face")
)
