package kit

import (
	"math"
	"slices"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// ThinkingOrb 的运行态名称，对应 BridgeRunStatus.orb 与 thinking-orbs。
const (
	OrbWorking    = "working"    // 轨道粒子（继续推进中）
	OrbSearching  = "searching"  // 经纬扫描球（检索记忆）
	OrbSolving    = "solving"    // 魔方切面球（思考中 / 流式回到底部）
	OrbConnecting = "connecting" // 节点连线球（分析工具 / 恢复会话）
	OrbWeaving    = "weaving"    // 三股螺旋球（压缩上下文）
	OrbShaping    = "shaping"    // 几何形变环（分析 Skill）
)

type orbDot struct {
	x, y, z float32
	r       float32
	white   float32
	a       float32
}

type orbLine struct {
	x1, y1, x2, y2 float32
	white          float32
	a, w           float32
}

// Orb 绘制固定状态的 3D 粒子思考球。
func Orb(state string, size float32) ui.Element {
	return ThinkingOrb(func() string { return state }, size, nil)
}

// ThinkingOrb 绘制原生 GPU 3D 粒子思考球，支持 6 种运行态、深浅色自适应与减弱动态模式。
func ThinkingOrb(state func() string, size float32, paused func() bool) ui.Element {
	var origin time.Time
	var dots []orbDot
	var lines []orbLine

	box := ui.Box().AccessHidden(true).Style(st.Size(size), st.NoShrink(true))
	box.Draw(func(p *ui.Painter, r ui.Rect) {
		mode := OrbWorking
		if state != nil {
			if s := state(); s != "" {
				mode = s
			}
		}
		isPaused := paused != nil && paused()
		reduce := p.ReduceMotion()

		var t float64
		if reduce || isPaused {
			t = 0.6
		} else {
			// 动画相位跟随画面时钟推进，不在元素创建时取墙钟时间。
			now := p.Now()
			if origin.IsZero() {
				origin = now
			}
			elapsed := max(now.Sub(origin).Seconds(), 0)
			t = elapsed * orbSpeed(mode, float64(min(r.W, r.H)))
			p.AnimationFrame()
		}

		dots = dots[:0]
		lines = lines[:0]
		dim := float64(min(r.W, r.H))
		ox, oy := float64(r.X)+(float64(r.W)-dim)/2, float64(r.Y)+(float64(r.H)-dim)/2

		switch mode {
		case OrbSearching:
			dots = buildOrbGlobe(dots, dim, t)
		case OrbSolving:
			dots = buildOrbRubik(dots, dim, t)
		case OrbConnecting:
			lines, dots = buildOrbWeb(lines, dots, dim, t)
		case OrbWeaving:
			dots = buildOrbBraid(dots, dim, t)
		case OrbShaping:
			dots = buildOrbMorph(dots, dim, t)
		default:
			dots = buildOrbOrbits(dots, dim, t)
		}

		for _, l := range lines {
			if l.a < 0.02 {
				continue
			}
			p.Line(float32(ox)+l.x1, float32(oy)+l.y1, float32(ox)+l.x2, float32(oy)+l.y2, l.w, orbInk(l.white, l.a))
		}
		slices.SortFunc(dots, func(a, b orbDot) int {
			switch {
			case a.z < b.z:
				return -1
			case a.z > b.z:
				return 1
			default:
				return 0
			}
		})
		for _, d := range dots {
			if d.a < 0.02 {
				continue
			}
			rad := max(float32(0.35), d.r)
			cx, cy := float32(ox)+d.x, float32(oy)+d.y
			p.Fill(ui.Rect{X: cx - rad, Y: cy - rad, W: rad * 2, H: rad * 2}, orbInk(d.white, d.a), rad)
		}
	})
	return box
}

// orbInk 复用主题前景色 Text 并按深浅和透明度缩放 alpha，避免每帧动态分配 LightDark 槽位（全局上限 224）。
func orbInk(white, alpha float32) st.Color {
	w := min(max(white, 0), 1)
	eff := min(max((1-w*0.82)*alpha, 0), 1)
	return Text.Alpha(eff)
}

func orbProfileT(dim float64) float64 {
	return min(max((dim-20)/44, 0), 1)
}

func lerp64(a, b, t float64) float64 { return a + (b-a)*t }

func orbSpeed(mode string, dim float64) float64 {
	k := orbProfileT(dim)
	switch mode {
	case OrbSearching:
		return lerp64(2.665, 2.015, k)
	case OrbSolving:
		return lerp64(1.95, 1.82, k)
	case OrbConnecting:
		return lerp64(6.63, 3.315, k)
	case OrbWeaving:
		return lerp64(2.75, 1.625, k)
	case OrbShaping:
		return lerp64(2.08, 2.405, k)
	default:
		return lerp64(3.2, 1.885, k)
	}
}

func orbScale(dim float64) float64 { return math.Pow(dim/300, 0.6) }

func orbHash(a, b float64) float64 {
	v := math.Sin(a*12.9898+b*78.233) * 43758.5453
	return v - math.Floor(v)
}

func orbFrac(v float64) float64 { return v - math.Floor(v) }

func orbFib(i, n int) (float64, float64, float64) {
	golden := math.Pi * (3 - math.Sqrt(5))
	y := 1 - 2*(float64(i)+0.5)/float64(n)
	rad := math.Sqrt(max(0, 1-y*y))
	theta := float64(i) * golden
	return rad * math.Cos(theta), y, rad * math.Sin(theta)
}

func orbNoise(x, y float64) float64 {
	ix, iy := math.Floor(x), math.Floor(y)
	fx, fy := x-ix, y-iy
	fx = fx * fx * (3 - 2*fx)
	fy = fy * fy * (3 - 2*fy)
	c00 := orbHash(ix, iy)
	c10 := orbHash(ix+1, iy)
	c01 := orbHash(ix, iy+1)
	c11 := orbHash(ix+1, iy+1)
	return c00 + (c10-c00)*fx + (c01-c00)*fy + (c00-c10-c01+c11)*fx*fy
}

type orbCamera struct {
	sinPitch, cosPitch float64
	sinYaw, cosYaw     float64
	cx, cy, scale      float64
}

func newOrbCamera(yaw, pitch, cx, cy, scale float64) orbCamera {
	return orbCamera{
		sinPitch: math.Sin(pitch), cosPitch: math.Cos(pitch),
		sinYaw: math.Sin(yaw), cosYaw: math.Cos(yaw),
		cx: cx, cy: cy, scale: scale,
	}
}

func (c orbCamera) project(x, y, z float64) (float64, float64, float64) {
	rx := x*c.cosYaw + z*c.sinYaw
	rz := -x*c.sinYaw + z*c.cosYaw
	py := y*c.cosPitch - rz*c.sinPitch
	pz := y*c.sinPitch + rz*c.cosPitch
	return c.cx + rx*c.scale, c.cy - py*c.scale, pz
}

// buildOrbOrbits 对应 working：倾斜轨道上的亮粒子与微弱轨迹点。
func buildOrbOrbits(out []orbDot, dim, t float64) []orbDot {
	k := orbProfileT(dim)
	countMul := lerp64(0.24, 1.0, k)
	sizeMul := lerp64(2.15, 1.0, k)
	cx, cy, radius := dim/2, dim/2, dim/2*0.82
	cam := newOrbCamera(t*0.12, 0.3, cx, cy, 1)
	sc := orbScale(dim)

	orbitN := max(3, int(math.Round(12*countMul)))
	ghostN := max(10, int(math.Round(40*countMul)))
	particles := 3

	for h := range orbitN {
		r1, r2, r3 := orbHash(float64(h), 1.7), orbHash(float64(h), 5.2), orbHash(float64(h), 8.9)
		orbR := radius * (0.46 + 0.50*r1)
		phi := r1 * 2 * math.Pi
		theta := math.Acos(2*r2 - 1)
		nx, ny, nz := math.Sin(theta)*math.Cos(phi), math.Cos(theta), math.Sin(theta)*math.Sin(phi)
		ux, uy, uz := -ny, nx, 0.0
		ulen := max(1e-6, math.Sqrt(ux*ux+uy*uy))
		ux, uy = ux/ulen, uy/ulen
		vx, vy, vz := ny*uz-nz*uy, nz*ux-nx*uz, nx*uy-ny*ux
		spd := (0.25 + 0.55*r3)
		if r3 <= 0.5 {
			spd = -spd
		}
		for g := range ghostN {
			ang := float64(g) / float64(ghostN) * 2 * math.Pi
			ca, sa := math.Cos(ang), math.Sin(ang)
			px, py, pz := cam.project((ux*ca+vx*sa)*orbR, (uy*ca+vy*sa)*orbR, (uz*ca+vz*sa)*orbR)
			depth := (pz/orbR + 1) / 2
			out = append(out, orbDot{
				x: float32(px), y: float32(py), z: float32(pz),
				r:     float32(0.85 * sizeMul * sc),
				white: 0.72,
				a:     float32(0.45 * (0.4 + 0.6*depth)),
			})
		}
		for pIdx := range particles {
			ang := t*spd + float64(pIdx)/float64(particles)*2*math.Pi + r2*6
			ca, sa := math.Cos(ang), math.Sin(ang)
			px, py, pz := cam.project((ux*ca+vx*sa)*orbR, (uy*ca+vy*sa)*orbR, (uz*ca+vz*sa)*orbR)
			depth := (pz/orbR + 1) / 2
			out = append(out, orbDot{
				x: float32(px), y: float32(py), z: float32(pz),
				r:     float32((1.15 + 1.55*depth) * sizeMul * sc),
				white: float32(0.28 - 0.22*depth),
				a:     1,
			})
		}
	}
	return out
}

// buildOrbGlobe 对应 searching：经纬点阵球 + 高亮扫描子午线。
func buildOrbGlobe(out []orbDot, dim, t float64) []orbDot {
	k := orbProfileT(dim)
	countMul := math.Sqrt(lerp64(0.11, 0.42, k))
	sizeMul := lerp64(1.75, 1.15, k)
	cx, cy, radius := dim/2, dim/2, dim/2*0.82
	pitch := 0.4 + 0.06*math.Sin(t*0.35)
	cam := newOrbCamera(t*0.5, pitch, cx, cy, radius)
	scanAng := t * (0.5 + 1.2*lerp64(4.335, 4.08, k))
	sc := orbScale(dim)
	latRings := max(5, int(math.Round(17*countMul)))
	lonDensity := max(12, int(math.Round(44*countMul)))

	for lat := 0; lat <= latRings; lat++ {
		phi := -math.Pi/2 + float64(lat)/float64(latRings)*math.Pi
		cp, sp := math.Cos(phi), math.Sin(phi)
		n := max(1, int(math.Round(math.Abs(cp)*float64(lonDensity))))
		for lon := range n {
			theta := float64(lon) / float64(n) * 2 * math.Pi
			px, py, pz := cam.project(cp*math.Cos(theta), sp, cp*math.Sin(theta))
			depth := (pz + 1) / 2
			diff := math.Atan2(math.Sin(theta+t*0.5-scanAng), math.Cos(theta+t*0.5-scanAng))
			beam := math.Exp(-(diff*diff)/0.18) * max(0, pz)
			out = append(out, orbDot{
				x: float32(px), y: float32(py), z: float32(pz),
				r:     float32((0.6 + 1.7*depth + beam) * sizeMul * sc),
				white: float32(0.62 - 0.54*depth),
				a:     float32(0.45 + 0.55*min(1, beam)),
			})
		}
	}
	return out
}

type rubikMove struct {
	axis        int
	lo, hi, ang float64
}

var rubikMoves = func() []rubikMove {
	moves := make([]rubikMove, 14)
	for i := range moves {
		axis := min(2, int(math.Floor(orbHash(float64(i), 2.3)*3)))
		lo := -1.0 + 0.5*float64(min(3, int(math.Floor(orbHash(float64(i), 5.9)*4))))
		dir := -1.0
		if orbHash(float64(i), 7.7) < 0.5 {
			dir = 1.0
		}
		moves[i] = rubikMove{axis: axis, lo: lo, hi: lo + 0.5, ang: dir * math.Pi / 2}
	}
	return moves
}()

// buildOrbRubik 对应 solving：球面点阵按切层依次旋转并复原。
func buildOrbRubik(out []orbDot, dim, t float64) []orbDot {
	k := orbProfileT(dim)
	countMul := math.Sqrt(lerp64(0.095, 0.35, k))
	sizeMul := lerp64(1.85, 1.05, k)
	cx, cy, radius := dim/2, dim/2, dim/2*0.82
	cam := newOrbCamera(t*0.55, 0.35+0.1*math.Sin(t*0.9), cx, cy, radius)
	sc := orbScale(dim)

	const stepDur, pauseDur = 0.42, 1.2
	n := len(rubikMoves)
	cycle := float64(2*n)*stepDur + pauseDur
	phase := math.Mod(t, cycle)
	var amounts [14]float64
	active := -1
	if phase < float64(2*n)*stepDur {
		idx := int(math.Floor(phase / stepDur))
		u := (phase - float64(idx)*stepDur) / stepDur
		eased := 1 - math.Pow(1-min(1, u/0.7), 3)
		if idx < n {
			for i := 0; i < idx; i++ {
				amounts[i] = 1
			}
			amounts[idx] = eased
			active = idx
		} else {
			rev := 2*n - 1 - idx
			for i := 0; i < rev; i++ {
				amounts[i] = 1
			}
			amounts[rev] = 1 - eased
			active = rev
		}
	}

	latRings := max(5, int(math.Round(15*countMul)))
	lonDensity := max(12, int(math.Round(40*countMul)))
	for lat := 0; lat <= latRings; lat++ {
		phi := -math.Pi/2 + float64(lat)/float64(latRings)*math.Pi
		cp, sp := math.Cos(phi), math.Sin(phi)
		m := max(1, int(math.Round(math.Abs(cp)*float64(lonDensity))))
		for lon := range m {
			theta := float64(lon) / float64(m) * 2 * math.Pi
			x, y, z := cp*math.Cos(theta), sp, cp*math.Sin(theta)
			moving := false
			for i, mv := range rubikMoves {
				if amounts[i] <= 0 {
					continue
				}
				v := z
				if mv.axis == 0 {
					v = x
				} else if mv.axis == 1 {
					v = y
				}
				if v < mv.lo || v >= mv.hi {
					continue
				}
				if i == active {
					moving = true
				}
				ang := mv.ang * amounts[i]
				ca, sa := math.Cos(ang), math.Sin(ang)
				switch mv.axis {
				case 0:
					y, z = y*ca-z*sa, y*sa+z*ca
				case 1:
					x, z = x*ca+z*sa, -x*sa+z*ca
				default:
					x, y = x*ca-y*sa, x*sa+y*ca
				}
			}
			px, py, pz := cam.project(x, y, z)
			depth := (pz + 1) / 2
			boost := 0.0
			inkBoost := 0.0
			if moving {
				boost, inkBoost = 0.3, 0.14
			}
			out = append(out, orbDot{
				x: float32(px), y: float32(py), z: float32(pz),
				r:     float32((0.6 + 1.7*depth + boost) * sizeMul * sc),
				white: float32(0.62 - 0.54*depth - inkBoost),
				a:     1,
			})
		}
	}
	return out
}

// buildOrbWeb 对应 connecting：球面网络节点、连线与脉冲信号。
func buildOrbWeb(lines []orbLine, dots []orbDot, dim, t float64) ([]orbLine, []orbDot) {
	k := orbProfileT(dim)
	countMul := lerp64(0.25, 1.35, k)
	sizeMul := lerp64(1.52, 0.95, k)
	cx, cy, radius := dim/2, dim/2, dim/2*0.80
	cam := newOrbCamera(t*0.12, 0.32, cx, cy, radius)
	sc := orbScale(dim)

	nodeN := max(1, int(math.Round(30*countMul)))
	const thr = 0.72
	type vec3 struct{ x, y, z float64 }
	nodes := make([]vec3, nodeN)
	proj := make([]vec3, nodeN)
	for i := range nodeN {
		fx, fy, fz := orbFib(i, nodeN)
		x := fx + 0.3*(orbNoise(float64(i)*0.31+9, t*0.24)-0.5)*2
		y := fy + 0.3*(orbNoise(float64(i)*0.53+27, t*0.21)-0.5)*2
		z := fz + 0.3*(orbNoise(float64(i)*0.77+55, t*0.27)-0.5)*2
		l := max(1e-6, math.Sqrt(x*x+y*y+z*z))
		nodes[i] = vec3{x / l, y / l, z / l}
		px, py, pz := cam.project(nodes[i].x, nodes[i].y, nodes[i].z)
		proj[i] = vec3{px, py, pz}
	}

	lineW := float32(max(0.6, 0.8*sc))
	for i := range nodeN {
		for j := i + 1; j < nodeN; j++ {
			dx, dy, dz := nodes[i].x-nodes[j].x, nodes[i].y-nodes[j].y, nodes[i].z-nodes[j].z
			dist := math.Sqrt(dx*dx + dy*dy + dz*dz)
			if dist >= thr {
				continue
			}
			depth := ((proj[i].z+proj[j].z)/2 + 1) / 2
			lines = append(lines, orbLine{
				x1: float32(proj[i].x), y1: float32(proj[i].y),
				x2: float32(proj[j].x), y2: float32(proj[j].y),
				white: 0.42,
				a:     float32((1 - dist/thr) * (0.3 + 0.55*depth)),
				w:     lineW,
			})
		}
	}

	for i := range nodeN {
		depth := (proj[i].z + 1) / 2
		pulse := 1 + 0.25*math.Sin(t*1.4+float64(i)*2.7)
		dots = append(dots, orbDot{
			x: float32(proj[i].x), y: float32(proj[i].y), z: float32(proj[i].z),
			r:     float32((1.4 + 1.8*depth) * pulse * sizeMul * sc),
			white: float32(0.55 - 0.45*depth),
			a:     1,
		})
	}

	signals := max(1, int(math.Round(5*countMul)))
	for i := range signals {
		step := math.Floor(t*0.55 + float64(i)*7.31)
		from := int(math.Floor(orbHash(step, float64(i)*3.1+1.7) * float64(nodeN)))
		to := int(math.Floor(orbHash(step, float64(i)*5.7+4.2) * float64(nodeN)))
		if from == to || from >= nodeN || to >= nodeN {
			continue
		}
		u := orbFrac(t*0.55 + float64(i)*7.31)
		mx := lerp64(nodes[from].x, nodes[to].x, u)
		my := lerp64(nodes[from].y, nodes[to].y, u)
		mz := lerp64(nodes[from].z, nodes[to].z, u)
		ml := max(1e-6, math.Sqrt(mx*mx+my*my+mz*mz))
		px, py, pz := cam.project(mx/ml, my/ml, mz/ml)
		depth := (pz + 1) / 2
		dots = append(dots, orbDot{
			x: float32(px), y: float32(py), z: float32(pz),
			r:     float32((2.1 + 1.8*depth) * sizeMul * sc),
			white: 0.05,
			a:     float32(0.5 + 0.5*depth),
		})
	}
	return lines, dots
}

// buildOrbBraid 对应 weaving：三股编织螺旋球。
func buildOrbBraid(out []orbDot, dim, t float64) []orbDot {
	k := orbProfileT(dim)
	countMul := lerp64(0.16, 0.5, k)
	sizeMul := lerp64(1.42, 1.0, k)
	cx, cy, radius := dim/2, dim/2, dim/2*0.76
	cam := newOrbCamera(t*0.4, 0.3, cx, cy, 1)
	sc := orbScale(dim)

	ghostN := max(18, int(math.Round(150*countMul)))
	for i := range ghostN {
		fx, fy, fz := orbFib(i, ghostN)
		px, py, pz := cam.project(fx*radius, fy*radius, fz*radius)
		depth := (pz/radius + 1) / 2
		out = append(out, orbDot{
			x: float32(px), y: float32(py), z: float32(pz),
			r:     float32(0.8 * sizeMul * sc),
			white: 0.78,
			a:     float32(0.1 + 0.22*depth),
		})
	}

	strandN := max(10, int(math.Round(52*countMul)))
	const turns = 3.0
	for s := range 3 {
		offset := float64(s) / 3.0 * 2 * math.Pi
		for i := range strandN {
			y := (orbFrac(float64(i)/float64(strandN)+t*0.045)*2 - 1) * 0.96
			ringR := math.Sqrt(max(0, 1-y*y))
			fade := min(1, (1-math.Abs(y))/0.1)
			ang := y*math.Pi*turns + offset
			wobble := 1 + 0.075*math.Sin(y*math.Pi*turns*2+offset*2+t*0.8)
			rad := ringR * radius * wobble
			px, py, pz := cam.project(math.Cos(ang)*rad, y*radius*wobble, math.Sin(ang)*rad)
			depth := (pz/radius + 1) / 2
			out = append(out, orbDot{
				x: float32(px), y: float32(py), z: float32(pz),
				r:     float32((1.2 + 1.8*depth) * sizeMul * sc),
				white: float32(0.55 - 0.45*depth),
				a:     float32(fade * (0.45 + 0.55*depth)),
			})
		}
	}
	return out
}

// buildOrbMorph 对应 shaping：圆、三角形、正方形之间的连续点阵形变。
func buildOrbMorph(out []orbDot, dim, t float64) []orbDot {
	k := orbProfileT(dim)
	dotCount := max(12, int(math.Round(lerp64(18, 28, k))))
	sizeMul := lerp64(1.01, 0.55, k)
	const hold, morphDur = 1.4, 0.9
	const seg = hold + morphDur
	const spread = 1.45

	cycle := math.Mod(t, seg*3)
	idx := int(math.Floor(cycle/seg)) % 3
	local := cycle - float64(idx)*seg
	blend := 0.0
	if local > hold {
		u := (local - hold) / morphDur
		blend = u * u * (3 - 2*u)
	}
	pulse := 1 + 0.02*math.Sin(local*3.1)
	cx, cy := dim/2, dim/2
	dotR := float32(max(0.55, 0.021*1.35*spread*sizeMul*dim))

	for i := range dotCount {
		u := float64(i) / float64(dotCount)
		ax, ay := morphShape(idx, u)
		bx, by := morphShape((idx+1)%3, u)
		x := lerp64(ax, bx, blend) * spread * pulse
		y := lerp64(ay, by, blend) * spread * pulse
		out = append(out, orbDot{
			x:     float32(cx + x*dim),
			y:     float32(cy + y*dim),
			z:     0,
			r:     dotR,
			white: 0.10,
			a:     0.95,
		})
	}
	return out
}

func morphShape(kind int, u float64) (float64, float64) {
	switch kind {
	case 0:
		ang := -math.Pi/2 + u*2*math.Pi
		return math.Cos(ang) * 0.24, math.Sin(ang) * 0.24
	case 1:
		return samplePoly([][2]float64{{0, -0.26}, {0.24, 0.16}, {-0.24, 0.16}}, u)
	default:
		return samplePoly([][2]float64{{0, -0.20}, {0.20, -0.20}, {0.20, 0.20}, {-0.20, 0.20}, {-0.20, -0.20}}, u)
	}
}

func samplePoly(pts [][2]float64, u float64) (float64, float64) {
	n := len(pts)
	total := 0.0
	var lens [6]float64
	for i := range n {
		a, b := pts[i], pts[(i+1)%n]
		lens[i] = math.Hypot(b[0]-a[0], b[1]-a[1])
		total += lens[i]
	}
	dist := u * total
	i := 0
	for dist > lens[i] && i < n-1 {
		dist -= lens[i]
		i++
	}
	a, b := pts[i], pts[(i+1)%n]
	frac := 0.0
	if lens[i] > 0 {
		frac = min(1, dist/lens[i])
	}
	return lerp64(a[0], b[0], frac), lerp64(a[1], b[1], frac)
}
