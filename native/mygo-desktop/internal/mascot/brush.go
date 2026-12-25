package mascot

import (
	"math"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// brush 以原稿像素为单位作画。路径先换算到最终大小再栅格化，缩到几十像素宽时边缘仍然平滑。
type brush struct {
	p *ui.Painter
	// alpha 让画出的东西整体变淡。
	alpha float64
	// scale、angle（弧度）、x、y 把当前坐标依次缩放、旋转、移动到画布上。
	scale, angle, x, y float64
}

// at 返回原点移到 (x, y)、再旋转和缩放过的画笔。
func (b brush) at(x, y, angle, scale float64) brush {
	b.x, b.y = b.place(x, y)
	b.angle += angle
	b.scale *= scale
	return b
}

func (b brush) faded(alpha float64) brush {
	b.alpha *= alpha
	return b
}

func (b brush) place(x, y float64) (float64, float64) {
	sin, cos := math.Sincos(b.angle)
	return b.x + b.scale*(x*cos-y*sin), b.y + b.scale*(x*sin+y*cos)
}

// matrix 给图片、着色器和渐变用，它们经过变换后仍然平滑。
func (b brush) matrix() ui.Matrix {
	return ui.Scaling(float32(b.scale), float32(b.scale)).Then(ui.Rotation(float32(b.angle * 180 / math.Pi))).Then(ui.Translation(float32(b.x), float32(b.y)))
}

func (b brush) color(c st.Color) st.Color { return c.Alpha(float32(b.alpha)) }

func (b brush) fill(shape *path, c st.Color) { b.p.FillPath(shape.on(b), b.color(c)) }

// shade 用从 top 到 bottom 的渐变填满形状，渐变位置不随形状大小变化。
func (b brush) shade(shape *path, from, to st.Color, top, bottom float64) {
	low, high := shape.rows()
	b.p.FillPathGradient(shape.on(b), ui.LinearGradient{From: b.color(from), To: b.color(to), Angle: 180,
		Start: float32(max(0, (top-low)/(high-low))), End: float32(min(1, (bottom-low)/(high-low)))})
}

func (b brush) stroke(shape *path, width float64, c st.Color) {
	b.p.StrokePath(shape.on(b), float32(width*b.scale), b.color(c))
}

// halo 先铺白边再上色，深浅底色上都看得见。fill 没有设置时只描边。
func (b brush) halo(shape *path, width float64, line, fill st.Color) {
	b.stroke(shape, width+14, whiteEdge)
	if fill.IsSet() {
		b.fill(shape, fill)
	}
	b.stroke(shape, width, line)
}

type point struct{ x, y float64 }

// path 记下一个形状。控制点数为 0 表示起笔，1 是直线，2 和 3 是曲线，-1 表示闭合。
type path struct{ steps []step }

type step struct {
	kind   int
	points [3]point
}

func (s *path) add(kind int, points ...point) *path {
	next := step{kind: kind}
	copy(next.points[:], points)
	s.steps = append(s.steps, next)
	return s
}

func (s *path) move(x, y float64) *path { return s.add(0, point{x, y}) }
func (s *path) line(x, y float64) *path { return s.add(1, point{x, y}) }
func (s *path) quad(cx, cy, x, y float64) *path {
	return s.add(2, point{cx, cy}, point{x, y})
}
func (s *path) cube(ax, ay, bx, by, x, y float64) *path {
	return s.add(3, point{ax, ay}, point{bx, by}, point{x, y})
}
func (s *path) close() *path { return s.add(-1) }

func (s *path) on(b brush) *ui.Path {
	out := new(ui.Path)
	for _, step := range s.steps {
		var v [6]float32
		for i, at := range step.points {
			x, y := b.place(at.x, at.y)
			v[i*2], v[i*2+1] = float32(x), float32(y)
		}
		switch step.kind {
		case 0:
			out.MoveTo(v[0], v[1])
		case 1:
			out.LineTo(v[0], v[1])
		case 2:
			out.QuadTo(v[0], v[1], v[2], v[3])
		case 3:
			out.CubeTo(v[0], v[1], v[2], v[3], v[4], v[5])
		default:
			out.Close()
		}
	}
	return out
}

// rows 是形状的上下边界，曲线按控制点估算。
func (s *path) rows() (low, high float64) {
	low, high = math.Inf(1), math.Inf(-1)
	for _, step := range s.steps {
		for _, at := range step.points[:max(step.kind, min(step.kind+1, 1))] {
			low, high = min(low, at.y), max(high, at.y)
		}
	}
	return low, high
}

// lines 是几条折线。
func lines(segments ...[]point) *path {
	out := new(path)
	for _, segment := range segments {
		out.move(segment[0].x, segment[0].y)
		for _, at := range segment[1:] {
			out.line(at.x, at.y)
		}
	}
	return out
}

// bend 是用三次曲线画四分之一圆时控制点的位置。
const bend = 0.5523

func roundRect(x, y, w, h, r float64) *path {
	k := r * (1 - bend)
	return new(path).move(x+r, y).line(x+w-r, y).cube(x+w-k, y, x+w, y+k, x+w, y+r).
		line(x+w, y+h-r).cube(x+w, y+h-k, x+w-k, y+h, x+w-r, y+h).
		line(x+r, y+h).cube(x+k, y+h, x, y+h-k, x, y+h-r).
		line(x, y+r).cube(x, y+k, x+k, y, x+r, y).close()
}

func circle(x, y, r float64) *path { return new(path).oval(x, y, r, r, 0) }

func (s *path) oval(x, y, rx, ry, turn float64) *path {
	return s.arc(x, y, rx, ry, turn, 0, 2*math.Pi).close()
}

// arc 是一段椭圆弧，角度是弧度，0 指向右，顺时针增加。
func (s *path) arc(x, y, rx, ry, turn, from, to float64) *path {
	sin, cos := math.Sincos(turn)
	at := func(u, v float64) (float64, float64) {
		u, v = u*rx, v*ry
		return x + u*cos - v*sin, y + u*sin + v*cos
	}
	count := max(1, int(math.Ceil((to-from)/(math.Pi/2)-1e-9)))
	size := (to - from) / float64(count)
	reach := 4.0 / 3 * math.Tan(size/4)
	s.move(at(math.Cos(from), math.Sin(from)))
	for i := range count {
		s0, c0 := math.Sincos(from + size*float64(i))
		s1, c1 := math.Sincos(from + size*float64(i+1))
		ax, ay := at(c0-reach*s0, s0+reach*c0)
		bx, by := at(c1+reach*s1, s1-reach*c1)
		endX, endY := at(c1, s1)
		s.cube(ax, ay, bx, by, endX, endY)
	}
	return s
}

// drop 是一滴水：尖端在 top，圆心在 (0, y)，半径 r。
func drop(top, y, r, c1x, c1y, c2y float64) *path {
	return new(path).move(0, top).cube(c1x, c1y, r, c2y, r, y).
		cube(r, y+r*bend, r*bend, y+r, 0, y+r).cube(-r*bend, y+r, -r, y+r*bend, -r, y).
		cube(-r, c2y, -c1x, c1y, 0, top).close()
}
