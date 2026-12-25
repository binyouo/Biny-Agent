package mascot

import (
	"math"

	st "github.com/egoist/mygo/style"
)

// 不跟着头变形的东西：枕着的胳膊、电脑、举的牌子，以及头旁的符号。

const (
	// ledge 是道具立着的那条线。
	ledge = 1190
	// symbolScale 把符号放大一点，头像只有几十像素宽时也看得清。
	symbolScale = 1.35
)

var (
	propInk    = st.Hex("#3f3346")
	violet     = st.Hex("#7567b8")
	whiteEdge  = st.RGBA(255, 255, 255, 0.95)
	white      = st.Hex("#ffffff")
	clothTop   = st.Hex("#5c5b67")
	clothFoot  = st.Hex("#383741")
	clothLine  = st.Hex("#1d1c22")
	clothCuff  = st.Hex("#45444e")
	cuffStripe = st.RGBA(255, 255, 255, 0.10)
	skin       = st.Hex("#fbdfd7")
	skinLine   = st.Hex("#74464c")
	fingerLine = st.Hex("#a46a6c")
	metalTop   = st.Hex("#f1f0f5")
	metalFoot  = st.Hex("#c6c3d0")
	metalLine  = st.Hex("#4b4654")
	metalEdge  = st.Hex("#a9a5b5")
	laptopMark = st.Hex("#8f7fc4")
	cardFill   = st.Hex("#ffaa2b")
	spinTrack  = st.Hex("#e6e2f1")
	spinMark   = st.Hex("#ea6b17")
	goodMark   = st.Hex("#2f9e5b")
	badMark    = st.Hex("#d91f37")
	sweatFill  = st.Hex("#bfe2fb")
	sweatLine  = st.Hex("#5f88ad")
	angerMark  = st.Hex("#e0485f")
	sparkFill  = st.Hex("#ffcb52")
	sparkLine  = st.Hex("#b9801a")
)

func (b brush) cloth(shape *path, top, bottom float64) {
	b.shade(shape, clothTop, clothFoot, top, bottom)
}

func (b brush) skin(shape *path) {
	b.fill(shape, skin)
	b.stroke(shape, 5, skinLine)
}

// drawProps 画道具，三样都从圆底下面升上来。
func drawProps(b brush, p *pose, time float64) {
	if p.arms > 0.02 {
		drawArms(b.at(0, (1-p.arms)*270, 0, 1))
	}
	if p.laptop > 0.02 {
		drawLaptop(b.at(0, (1-p.laptop)*260, 0, 1))
	}
	if p.card > 0.02 {
		drawCard(b.at(1010, ledge+(1-p.card)*620, 0.06+math.Sin(time*3)*0.025, 1).at(-1010, -ledge, 0, 1))
	}
}

// drawArms 画枕着的两只胳膊。袖子一直画到圆底外，下面不露出身体。
func drawArms(b brush) {
	back := new(path).move(1112, 1280).cube(1112, 1092, 1020, 1034, 890, 1044).line(500, 1070).line(520, 1280).close()
	b.cloth(back, 1034, 1200)
	b.stroke(back, 7, clothLine)
	b.stroke(new(path).move(1010, 1090).quad(985, 1120, 990, 1160).move(950, 1080).quad(936, 1102, 938, 1126), 5, clothLine)
	b.skin(new(path).move(780, 1094).cube(840, 1078, 912, 1090, 926, 1120).cube(936, 1150, 900, 1178, 780, 1180).close())
	b.stroke(lines([]point{{852, 1112}, {916, 1118}}, []point{{850, 1136}, {922, 1140}}, []point{{846, 1160}, {900, 1162}}), 4, fingerLine)

	front := new(path).move(138, 1280).cube(138, 1100, 226, 1046, 356, 1054).line(752, 1082).line(752, 1194).line(700, 1280).close()
	b.cloth(front, 1046, 1200)
	b.stroke(front, 7, clothLine)
	b.stroke(new(path).move(250, 1104).quad(276, 1128, 272, 1168).move(312, 1090).quad(328, 1112, 326, 1136), 5, clothLine)
	cuff := roundRect(738, 1074, 58, 124, 22)
	b.fill(cuff, clothCuff)
	b.stroke(cuff, 6, clothLine)
	b.stroke(lines([]point{{756, 1092}, {756, 1180}}, []point{{774, 1092}, {774, 1180}}), 4, cuffStripe)
}

func drawLaptop(b brush) {
	for _, x := range []float64{322 - 80, 930 - 90} {
		hand := roundRect(x, ledge-92, 170, 130, 50)
		b.cloth(hand, ledge-92, ledge+10)
		b.stroke(hand, 6, clothLine)
	}
	lid := roundRect(366, 1012, 520, 200, 28)
	b.shade(lid, metalTop, metalFoot, 1012, 1200)
	b.stroke(lid, 6, metalLine)
	b.fill(circle(626, 1104, 24), laptopMark)
	edge := roundRect(330, 1180, 592, 20, 10)
	b.fill(edge, metalEdge)
	b.stroke(edge, 5, metalLine)
}

func drawCard(b brush) {
	arm := lines([]point{{946, 1210}, {962, 960}, {1066, 960}, {1092, 1210}}).close()
	b.cloth(arm, 950, 1200)
	b.stroke(arm, 6, clothLine)
	card := roundRect(908, 690, 226, 206, 44)
	b.fill(card, cardFill)
	b.stroke(card, 12, white)
	b.stroke(roundRect(901, 683, 240, 220, 50), 5, propInk)
	b.fill(roundRect(1007, 724, 28, 88, 14), white)
	b.fill(circle(1021, 846, 16), white)
	for finger := range 3 {
		b.skin(roundRect(966+float64(finger)*34, 882, 32, 78, 16))
	}
	cuff := roundRect(950, 936, 130, 36, 16)
	b.fill(cuff, clothCuff)
	b.stroke(cuff, 5, clothLine)
}

// drawSymbols 画头旁的符号。drop 是头比平时低多少，符号跟着下移。
func drawSymbols(b brush, p *pose, time, drop float64) {
	const shown = 0.03
	if p.z > shown {
		drawSnores(b, p.z, time, drop)
	}
	if p.note > shown {
		drawNotes(b, p.note, time, drop)
	}
	if p.dots > shown {
		drawBubble(b, drop, p.dots, func(b brush) {
			for dot := range 3 {
				lift := max(0, math.Sin(time*5-float64(dot)*0.8)) * 16
				b.fill(circle(-52+float64(dot)*52, -2-lift, 15), violet)
			}
		})
	}
	if p.spin > shown {
		drawBubble(b, drop, p.spin, func(b brush) {
			b.stroke(circle(0, -2, 36), 15, spinTrack)
			turn := math.Mod(time*4, 2*math.Pi)
			b.stroke(new(path).arc(0, -2, 36, 36, 0, turn, turn+1.7), 15, spinMark)
		})
	}
	if p.check > shown {
		drawBubble(b, drop, p.check, func(b brush) { b.stroke(lines([]point{{-40, 0}, {-10, 28}, {44, -32}}), 22, goodMark) })
	}
	if p.cross > shown {
		drawBubble(b, drop, p.cross, func(b brush) {
			b.stroke(lines([]point{{-30, -32}, {30, 28}}, []point{{30, -32}, {-30, 28}}), 22, badMark)
		})
	}
	if p.sweat > shown {
		drawSweat(b, p.sweat, time, drop)
	}
	if p.spark > shown {
		drawSparks(b, p.spark, time, drop)
	}
	if p.anger > shown {
		mark := new(path)
		for quarter := range 4 {
			sin, cos := math.Sincos(float64(quarter) * math.Pi / 2)
			turn := func(x, y float64) (float64, float64) { return x*cos - y*sin, x*sin + y*cos }
			mark.move(turn(16, -60))
			x, y := turn(16, -16)
			endX, endY := turn(60, -16)
			mark.quad(x, y, endX, endY)
		}
		b.at(300, 250+drop, 0, symbolScale*p.anger*(1+max(0, math.Sin(time*6))*0.1)).halo(mark, 15, angerMark, st.Color{})
	}
	if p.bang > shown {
		b := b.faded(min(1, p.bang))
		for _, at := range [][3]float64{{150, 260, -0.75}, {235, 150, -0.4}, {1095, 260, 0.75}, {1015, 150, 0.4}} {
			b.at(at[0], at[1]+drop, at[2], 1).halo(lines([]point{{0, 26}, {0, -34}}), 15, propInk, st.Color{})
		}
	}
}

func drawBubble(b brush, drop, amount float64, content func(brush)) {
	scale := 0.92 * symbolScale * amount
	b = b.at(1120, 250+drop*0.5, 0, scale).faded(min(1, scale*1.2))
	// 尾巴和气泡同一个颜色，先把两块都描边，再一起填满，接缝处看不出来。
	bubble := roundRect(-104, -72, 208, 140, 66)
	tail := new(path).move(-66, 54).quad(-92, 96, -126, 104).quad(-74, 106, -24, 66).close()
	b.stroke(bubble, 12, propInk)
	b.stroke(tail, 12, propInk)
	b.fill(bubble, white)
	b.fill(tail, white)
	content(b)
}

func drawSweat(b brush, amount, time, down float64) {
	slide := math.Mod(time*0.4, 1)
	b = b.at(905, 470+down+slide*50, 0, 1).faded(min(1, amount) * min(1, (1-slide)*5))
	b.halo(drop(-56, 16, 32, 10, -26, -4), 6, sweatLine, sweatFill)
}

func drawSnores(b brush, amount, time, drop float64) {
	for index := range 3 {
		rise := math.Mod(time*0.22+float64(index)/3, 1)
		half := (0.55 + rise*0.75) * 33 * symbolScale
		b.at(950+rise*150+math.Sin(rise*7)*14, 370+drop-rise*270, -0.12+rise*0.2, 1).
			faded(max(0, min(1, amount)*math.Sin(math.Pi*min(1, rise*1.05)))).
			halo(lines([]point{{-half, -half}, {half, -half}, {-half, half}, {half, half}}), 15, violet, st.Color{})
	}
}

func drawNotes(b brush, amount, time, drop float64) {
	for _, note := range []struct {
		left  bool
		phase float64
		pair  bool
	}{{true, 0, false}, {false, 0.36, true}, {true, 0.68, true}} {
		rise := math.Mod(time*0.2+note.phase, 1)
		x := 1040 + rise*60
		if note.left {
			x = 190 - rise*70
		}
		heads := new(path).oval(-20, 34, 22, 17, -0.35)
		stem := new(path).move(0, 30).line(0, -46)
		if note.pair {
			heads.oval(34, 22, 22, 17, -0.35)
			stem.line(54, -58).line(54, 18)
		} else {
			stem.quad(26, -34, 30, -8)
		}
		b := b.at(x+math.Sin(rise*8+note.phase*9)*18, 470+drop-rise*330, math.Sin(rise*6)*0.2, symbolScale).faded(min(1, amount) * math.Sin(math.Pi*rise))
		b.stroke(stem, 26, whiteEdge)
		b.stroke(heads, 14, whiteEdge)
		b.stroke(stem, 12, violet)
		b.fill(heads, violet)
	}
}

func drawSparks(b brush, amount, time, drop float64) {
	for _, spark := range [][4]float64{{190, 300, 62, 0}, {1070, 250, 72, 2}, {1110, 520, 44, 4}} {
		size := spark[2] * amount * (0.65 + 0.35*math.Abs(math.Sin(time*2.6+spark[3])))
		star := new(path).move(size, 0).quad(0, 0, 0, size).quad(0, 0, -size, 0).quad(0, 0, 0, -size).quad(0, 0, size, 0).close()
		b.at(spark[0], spark[1]+drop, 0, 1).halo(star, 5, sparkLine, sparkFill)
	}
}
