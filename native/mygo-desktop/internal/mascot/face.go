package mascot

import (
	"math"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/shader"
)

// 五官画布在原稿里的范围，以及左右脸的中线。
const (
	faceX, faceY, faceWidth, faceHeight = 330, 430, 600, 470
	centerX                             = 625
)

// 眼皮线的形状两个着色器都要用。坐标以眼睛分层的左上角为原点。
const lidSource = `package main

var Box vec2    // 分层在原稿里的左上角
var Middle float // 眼睛中线
var Lid vec3     // 张开程度（0 到 1）、睁大的程度、合眼弧线
var Pixel float  // 画布一个像素相当于多少原稿像素
var Level float  // 所用图片与原稿的比例

func lidTop(x float) float {
	d := (x - Middle) / 92
	return 594 + 24*d*d
}

// 眼皮在 x 处比睁开时低多少。
func lidShift(x float) float {
	u := clamp((x-Middle)/96, -1.1, 1.1)
	closed := 636 + 18*(1-u*u)
	if Lid.z > 0 {
		closed = 664 - 44*Lid.z*(1-u*u)
	}
	d := (x - Middle) / 110
	return (closed-lidTop(x))*(1-Lid.x) - Lid.y*60*(1-d*d)
}
`

// eyeballShader 把虹膜和高光裁进眼白，再擦掉眼皮以上的部分。
var eyeballShader = shader.MustCompile(lidSource + `
var Center vec2 // 虹膜中心，相对分层左上角
var Gaze vec2
var Iris float
var Wet float // 第二个高光

func over(top vec4, under vec4) vec4 {
	return top + under*(1-top.a)
}

func inside(d float) float {
	return clamp(0.5-d/Pixel, 0, 1)
}

func Fragment(dst vec4, pos vec2) vec4 {
	c := image0Sample(pos * Level)
	if Lid.y > 0 {
		c = over(image0Sample((pos+vec2(0, Lid.y*70))*Level), c)
	}
	at := Center + (pos-Center-Gaze)/Iris
	iris := image1Sample(at * Level)
	bright := inside((length((at-Center-vec2(-10, -23))/vec2(8.4, 9)) - 1) * 8.7)
	bright = max(bright, Wet*inside(length(at-Center-vec2(15, 14))-5))
	iris = over(vec4(bright), iris)
	c = vec4(iris.rgb*c.a+c.rgb*(1-iris.a), c.a)
	x := pos.x + Box.x
	return c * inside(lidTop(x)+lidShift(x)-3-Box.y-pos.y)
}
`)

// lashShader 让每一列睫毛跟着眼皮走；眼皮线以下是睫毛尖，合眼时压短。
var lashShader = shader.MustCompile(lidSource + `
func Fragment(dst vec4, pos vec2) vec4 {
	size := image1Size()
	if pos.x < 0 || pos.x >= size.x {
		return vec4(0)
	}
	low := image1At(vec2(floor(pos.x)+0.5, 0.5)).r * 255
	if low < 0.5 {
		return vec4(0)
	}
	x := pos.x + Box.x
	row := pos.y - lidShift(x)
	cut := lidTop(x) + 5 - Box.y
	if row > cut {
		row = cut + (row-cut)/max(0.02, Lid.x)
		if row > low {
			return vec4(0)
		}
	}
	if row < 0 {
		return vec4(0)
	}
	return image0Sample(vec2(pos.x, row) * Level)
}
`)

// lidUniforms 是两个着色器共有的变量。
type lidUniforms struct{ box, middle, lid, pixel, level shader.Uniform }

func lidOf(s *shader.Shader) lidUniforms {
	return lidUniforms{s.Uniform("Box"), s.Uniform("Middle"), s.Uniform("Lid"), s.Uniform("Pixel"), s.Uniform("Level")}
}

var (
	eyeballLid, lashLid = lidOf(eyeballShader), lidOf(lashShader)
	eyeCenter           = eyeballShader.Uniform("Center")
	eyeGaze             = eyeballShader.Uniform("Gaze")
	eyeIris             = eyeballShader.Uniform("Iris")
	eyeWet              = eyeballShader.Uniform("Wet")
)

var (
	mouthInk    = st.Hex("#5c2c34")
	mouthInside = st.Hex("#8a3743")
	tongue      = st.Hex("#ef9aa0")
	browInk     = st.RGBA(78, 64, 86, 0.8)
	creaseInk   = st.Hex("#8d5a5e")
	lowerLash   = st.Hex("#7a5260")
	blushInk    = st.RGB(246, 120, 140)
	blushLine   = st.RGB(206, 82, 104)
	tearFill    = st.Hex("#b9e0fb")
	tearLine    = st.Hex("#6d93b8")
)

// drawFace 画眼、眉、嘴、腮红和眼泪。
func drawFace(b brush, a *art, p *pose, time float64) {
	if p.blush > 0.02 {
		drawBlush(b, p.blush)
	}
	drawEye(b, &a.eyes[0], -1, p, p.open)
	// wink 为正时右眼闭上，为负时在闭着的时候睁开一条缝。
	drawEye(b, &a.eyes[1], 1, p, p.open*(1-clamp(p.wink, 0, 1))-min(0, p.wink))
	if p.tear > 0.05 {
		drawTears(b, p.tear, time)
	}
	drawMouth(b, p, time)
	drawBrow(b, -1, p)
	drawBrow(b, 1, p)
}

// mirror 让左右脸共用一套坐标：side 为 1 时按中线镜像。
func mirror(side float64) func(float64) float64 {
	return func(x float64) float64 { return centerX - side*(x-centerX) }
}

func drawEye(b brush, eye *eyeArt, side float64, p *pose, openness float64) {
	open := clamp(openness, 0, 1.2)
	shut, wide := 1-min(1, open), max(0, open-1)
	middle := eye.box.X + eye.box.W/2 + float32(side)*4
	level := func(images levels) (*ui.Bitmap, float32) { return images.at(float32(b.scale)) }
	set := func(s *shader.Shader, u lidUniforms, size float32) *shader.Values {
		return s.NewValues().Vec2(u.box, eye.box.X, eye.box.Y).Float(u.middle, middle).
			Vec3(u.lid, float32(1-shut), float32(wide), float32(p.arc)).Float(u.pixel, float32(1/b.scale)).Float(u.level, size)
	}
	if open > 0.06 {
		white, size := level(eye.white)
		iris, _ := level(eye.iris)
		down := 9.0
		if p.gy < 0 {
			down = 13
		}
		wet := float32(0)
		if p.iris > 1.03 || p.tear > 0.3 {
			wet = 1
		}
		b.p.Transform(b.matrix(), func() {
			eyeballShader.Draw(b.p, eye.box, shader.Options{Images: [4]*ui.Bitmap{white, iris}, Values: set(eyeballShader, eyeballLid, size).
				Vec2(eyeCenter, eye.irisX-eye.box.X, eye.irisY-eye.box.Y).Vec2(eyeGaze, float32(p.gx*17), float32(p.gy*down)).Float(eyeIris, float32(p.iris)).Float(eyeWet, wet)})
		})
		drawLowerLashes(b, float64(eye.irisX), -side, open)
	}
	if crease := clamp((open-0.12)/0.5, 0, 1); crease > 0.02 {
		at, drop := mirror(side), shut*16
		b.faded(crease*0.62).stroke(new(path).move(at(420), 571+drop).cube(at(452), 560+drop, at(512), 558+drop, at(541), 580+drop), 2.2, creaseInk)
	}
	lash, size := level(eye.lash)
	// 合眼时睫毛会落到分层下方。
	b.p.Transform(b.matrix(), func() {
		lashShader.Draw(b.p, ui.Rect{X: eye.box.X, Y: eye.box.Y, W: eye.box.W, H: eye.box.H + 80}, shader.Options{Images: [4]*ui.Bitmap{lash, eye.low}, Values: set(lashShader, lashLid, size)})
		b.p.Image(eye.tip, eye.box, ui.FillBox)
	})
}

func drawLowerLashes(b brush, x, outward, open float64) {
	b = b.faded(clamp((open-0.06)*5, 0, 1) * 0.75)
	b.stroke(new(path).move(x-42, 664).quad(x, 668, x+40, 663), 2.4, lowerLash)
	var tips [][]point
	for _, step := range []float64{0, 10} {
		tips = append(tips, []point{{x - outward*(54+step), 660 - step*0.6}, {x - outward*(59+step), 664 - step*0.6}})
	}
	b.stroke(lines(tips...), 3, lowerLash)
}

// drawBrow 画眉毛。笑的时候收成一道短弧，不是把直眉抬高。
func drawBrow(b brush, side float64, p *pose) {
	at := mirror(side)
	joy := 0.0
	if p.tilt >= -0.2 {
		joy = clamp(p.smile, 0, 1)
	}
	innerTilt, outerTilt := 26.0, 12.0
	if p.tilt > 0 {
		innerTilt, outerTilt = 22, 9
	}
	lift, inner, outer := -p.brow*20, -p.tilt*innerTilt+joy*6, p.tilt*outerTilt+joy*5
	innerX, innerY := 528-joy*12, 509+lift+inner
	outerX, outerY := 378+joy*22, 524+lift+outer
	middleX, middleY := (innerX+outerX)/2+8, 500+lift+(inner+outer)*0.25-joy*21
	width := 4.2 + math.Abs(p.tilt)*2.4
	b.fill(new(path).move(at(innerX), innerY-width*0.45).
		quad(at(middleX), middleY-width, at(outerX), outerY).
		quad(at(middleX), middleY+width*0.9, at(innerX), innerY+width*0.75).close(), browInk)
}

func drawMouth(b brush, p *pose, time float64) {
	const x, y = 624.0, 815.0
	open := clamp(p.mouth, 0, 1)
	half := (42 + max(0, p.smile)*8 - max(0, -p.smile)*8) * (1 - p.round*0.52)
	if open < 0.05 {
		points := make([]point, 21)
		for step := range points {
			u := float64(step)/10 - 1
			points[step] = point{x + u*half, y - p.smile*4 + (1-u*u)*p.smile*17 + p.wave*4*math.Sin(u*8+time*5)}
		}
		line := lines(points)
		if math.Abs(p.smile) < 0.14 && p.wave < 0.1 {
			// 平静时嘴中间淡下去，只剩两个嘴角。
			ink, faint := b.color(mouthInk), b.color(mouthInk.Alpha(0.12))
			b.p.StrokePathGradient(line.on(b), float32(5*b.scale), ui.LinearGradient{Angle: 90, Stops: []ui.GradientStop{{Color: ink}, {Color: faint, At: 0.42}, {Color: faint, At: 0.58}, {Color: ink, At: 1}}})
			return
		}
		b.stroke(line, 5, mouthInk)
		return
	}
	height := 10 + open*56
	shape := new(path)
	if p.round > 0.5 {
		shape.oval(x, y+height*0.28, max(9, half*(0.75+open*0.5)), height*0.62, 0)
	} else {
		corner, bottom := y-p.smile*5, y+height
		shape.move(x-half, corner).quad(x, y-4+p.smile*7, x+half, corner).
			cube(x+half*0.8, bottom, x-half*0.8, bottom, x-half, corner).close()
	}
	b.fill(shape, mouthInside)
	b.p.ClipPath(shape.on(b), func() { b.fill(new(path).oval(x, y+height*0.86, half*0.75, height*0.42, 0), tongue) })
	b.stroke(shape, 4.5, mouthInk)
}

func drawBlush(b brush, blush float64) {
	for _, x := range []float64{466, 782} {
		glow := blushInk.Alpha(float32(0.5 * min(1, blush)))
		b.p.Transform(ui.Scaling(1, 0.5).Then(b.at(x, 722, 0, 1).matrix()), func() {
			b.p.FillRadialGradient(ui.Rect{X: -70, Y: -70, W: 140, H: 140}, ui.RadialGradient{Radius: 66, Stops: []ui.GradientStop{
				{Color: b.color(glow), At: 0.06}, {Color: glow.Alpha(0), At: 1}}}, 0)
		})
		if blush <= 0.7 {
			continue
		}
		var marks [][]point
		for _, step := range []float64{-20, 0, 20} {
			marks = append(marks, []point{{x + step - 5, 731}, {x + step + 5, 714}})
		}
		b.stroke(lines(marks...), 4, blushLine.Alpha(float32(min(1, (blush-0.7)*2.4))))
	}
}

func drawTears(b brush, tear, time float64) {
	for _, item := range [][2]float64{{424, 0}, {824, 0.5}} {
		fall := math.Mod(time*0.35+item[1], 1)
		b := b.at(item[0], 672+fall*90, 0, 1).faded(min(1, tear) * (1 - fall*fall))
		shape := drop(-20, 8, 12, 4, -8, 0)
		b.fill(shape, tearFill)
		b.stroke(shape, 3, tearLine)
	}
}
