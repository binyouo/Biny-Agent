package kit

import (
	"math"
	"math/rand/v2"
	"sync"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/shader"
)

// 立绘坐标沿用原稿像素，取值与 PersonalMascot.tsx 相同。
const (
	mascotSource = 1254
	irisRangeX   = 18
	irisRangeY   = 7
	gazeReach    = 240
	gazeSpring   = 170
	gazeDamping  = 20
)

type mascotEye struct {
	box              ui.Rect
	white, iris, lid *ui.Bitmap
}

var mascotArt = sync.OnceValues(func() (*ui.Bitmap, []mascotEye) {
	eye := func(side string, x, w float32) mascotEye {
		return mascotEye{box: ui.Rect{X: x, Y: 570, W: w, H: 114},
			white: asset("mascot/eye-" + side + "-white.png"), iris: asset("mascot/eye-" + side + "-iris.png"), lid: asset("mascot/eye-" + side + "-lid.png")}
	}
	return asset("mascot/portrait.png"), []mascotEye{eye("left", 392, 170), eye("right", 676, 190)}
})

// PointerAt 是指针在窗口里的位置，离开窗口时 Inside 为假。头像的视线跟随它。
type PointerAt struct {
	X, Y   float32
	Inside bool
}

// Mascot 是会看向指针、会眨眼的头像。系统减弱动态效果时保持静止。
func Mascot(pointer ui.Reader[PointerAt]) ui.Element {
	c := ui.Current()
	gaze := ui.NewSignal(ui.Point{})
	closed := ui.NewSignal(false)
	lid := ui.NewAnimated(0, ui.Animation{})
	still := func() bool { return c.Preferences().ReduceMotion }
	root := ui.Box().Style(st.Width(st.Fill), st.Height(st.Fill)).AccessHidden(true)

	velocity := ui.Point{}
	loop := ui.OnFrame(func(f ui.Frame) bool {
		dt := float32(min(f.Delta.Seconds(), 0.05))
		var target ui.Point
		if at := pointer.Peek(); at.Inside && !still() {
			box := root.Bounds()
			dx, dy := at.X-box.X-box.W/2, at.Y-box.Y-box.H/2
			reach := max(float32(math.Hypot(float64(dx), float64(dy))), gazeReach)
			target = ui.Point{X: dx / reach, Y: dy / reach}
		}
		at := gaze.Peek()
		velocity.X += (gazeSpring*(target.X-at.X) - gazeDamping*velocity.X) * dt
		velocity.Y += (gazeSpring*(target.Y-at.Y) - gazeDamping*velocity.Y) * dt
		at.X, at.Y = at.X+velocity.X*dt, at.Y+velocity.Y*dt
		settled := abs(target.X-at.X)+abs(target.Y-at.Y) < 0.002 && abs(velocity.X)+abs(velocity.Y) < 0.01
		if settled {
			at, velocity = target, ui.Point{}
		}
		gaze.Set(at)
		return !settled
	})
	ui.Watch(pointer.Get, func(PointerAt, PointerAt) {
		if !still() {
			loop.Start()
		}
	})

	stopped := false
	var cancelBlink, cancelOpen func()
	var blink func()
	blink = func() {
		if stopped {
			return
		}
		cancelBlink = c.After(time.Duration(2600+rand.IntN(3800))*time.Millisecond, func() {
			if stopped {
				return
			}
			if !still() {
				closed.Set(true)
				cancelOpen = c.After(110*time.Millisecond, func() {
					if !stopped {
						closed.Set(false)
					}
				})
			}
			blink()
		})
	}
	blink()
	ui.OnCleanup(func() {
		stopped = true
		if cancelBlink != nil {
			cancelBlink()
		}
		if cancelOpen != nil {
			cancelOpen()
		}
	})
	ui.Watch(closed.Get, func(shut, _ bool) {
		if shut {
			lid.Animate(1, ui.Animation{Duration: 70 * time.Millisecond, Ease: ui.CubicBezier(0.3, 0, 0.2, 1)})
		} else {
			lid.Animate(0, ui.Animation{Duration: 150 * time.Millisecond, Ease: ui.CubicBezier(0.3, 0, 0.2, 1)})
		}
	})

	// 绘制函数不跟踪读取，视线和眼睑变化时主动重画。
	ui.Effect(func() {
		gaze.Get()
		lid.Get()
		root.Repaint()
	})
	return root.Draw(func(p *ui.Painter, r ui.Rect) {
		portrait, eyes := mascotArt()
		look := gaze.Peek()
		shut := lid.Peek()
		p.Clip(r, r.W/2, func() {
			// 放大到整颗头落在圆内，头部随视线轻微平移。
			p.Transform(ui.Scaling(1.25, 1.25).Around(r.X+r.W/2, r.Y+r.H*0.23).Then(ui.Translation(look.X*1.5, look.Y)), func() {
				p.Image(portrait, r, ui.FillBox)
				unit := r.W / mascotSource
				for _, eye := range eyes {
					box := ui.Rect{X: r.X + eye.box.X*unit, Y: r.Y + eye.box.Y*unit, W: eye.box.W * unit, H: eye.box.H * unit}
					values := eyeShader.NewValues().Vec2(eyeShift, look.X*irisRangeX/eye.box.W, look.Y*irisRangeY/eye.box.H).Float(eyeShut, shut)
					eyeShader.Draw(p, box, shader.Options{Values: values, Images: [4]*ui.Bitmap{eye.white, eye.iris, eye.lid}})
				}
			})
		})
	})
}

// eyeShader 叠放眼白、虹膜和眼睑，再按眼白的透明度裁切，移出眼眶的部分不显示。
var (
	eyeShader = shader.MustCompile(`package main

var Shift vec2
var Shut float

func over(top vec4, under vec4) vec4 {
	return top + under*(1-top.a)
}

func Fragment(dst vec4, pos vec2) vec4 {
	uv := pos / rectSize()
	white := image0Sample(uv * image0Size())
	c := white
	iris := uv - Shift
	if iris.x >= 0 && iris.x <= 1 && iris.y >= 0 && iris.y <= 1 {
		c = over(image1Sample(iris*image1Size()), c)
	}
	if Shut > 0.001 {
		y := 0.2 + (uv.y-0.2)/Shut
		if y >= 0 && y <= 1 {
			c = over(image2Sample(vec2(uv.x, y)*image2Size()), c)
		}
	}
	return c * white.a
}
`)
	eyeShift = eyeShader.Uniform("Shift")
	eyeShut  = eyeShader.Uniform("Shut")
)

func abs(v float32) float32 { return max(v, -v) }
