package mascot

import "math"

// pose 是一个姿势的全部参数，只有数字。坐标和幅度以原稿像素为准。
type pose struct {
	// 眼睛：open 张开程度，arc 合眼弧线朝上（1）或朝下（-1），gx/gy 视线，iris 虹膜大小，wink 只影响右眼。
	open, wink, arc, gx, gy, iris float64
	// 眉、嘴、脸颊。
	brow, tilt, smile, mouth, round, wave, blush, tear float64
	// 头和身体：roll 歪头，yaw/pitch 转头，lean 前倾，sink 趴下。
	roll, yaw, pitch, lean, sink float64
	// 道具：枕着的胳膊、电脑、举的牌子。
	arms, laptop, card float64
	// 头旁的符号。
	z, dots, spin, sweat, spark, anger, note, bang, check, cross float64
	// dim 是睡着时整体压暗。
	dim float64
}

// parameters 列出每个参数的名字和它的跟随速度。
var parameters = [...]struct {
	name  string
	value func(*pose) *float64
	rate  float64
}{
	{"open", func(p *pose) *float64 { return &p.open }, 26},
	{"wink", func(p *pose) *float64 { return &p.wink }, 22},
	{"arc", func(p *pose) *float64 { return &p.arc }, 9},
	{"gx", func(p *pose) *float64 { return &p.gx }, 15},
	{"gy", func(p *pose) *float64 { return &p.gy }, 15},
	{"iris", func(p *pose) *float64 { return &p.iris }, 14},
	{"brow", func(p *pose) *float64 { return &p.brow }, 9},
	{"tilt", func(p *pose) *float64 { return &p.tilt }, 9},
	{"smile", func(p *pose) *float64 { return &p.smile }, 9},
	{"mouth", func(p *pose) *float64 { return &p.mouth }, 24},
	{"round", func(p *pose) *float64 { return &p.round }, 9},
	{"wave", func(p *pose) *float64 { return &p.wave }, 9},
	{"blush", func(p *pose) *float64 { return &p.blush }, 9},
	{"tear", func(p *pose) *float64 { return &p.tear }, 9},
	{"roll", func(p *pose) *float64 { return &p.roll }, 6},
	{"yaw", func(p *pose) *float64 { return &p.yaw }, 7},
	{"pitch", func(p *pose) *float64 { return &p.pitch }, 7},
	{"lean", func(p *pose) *float64 { return &p.lean }, 9},
	{"sink", func(p *pose) *float64 { return &p.sink }, 6},
	{"arms", func(p *pose) *float64 { return &p.arms }, 7},
	{"laptop", func(p *pose) *float64 { return &p.laptop }, 8},
	{"card", func(p *pose) *float64 { return &p.card }, 9},
	{"z", func(p *pose) *float64 { return &p.z }, 9},
	{"dots", func(p *pose) *float64 { return &p.dots }, 9},
	{"spin", func(p *pose) *float64 { return &p.spin }, 9},
	{"sweat", func(p *pose) *float64 { return &p.sweat }, 9},
	{"spark", func(p *pose) *float64 { return &p.spark }, 9},
	{"anger", func(p *pose) *float64 { return &p.anger }, 9},
	{"note", func(p *pose) *float64 { return &p.note }, 9},
	{"bang", func(p *pose) *float64 { return &p.bang }, 9},
	{"check", func(p *pose) *float64 { return &p.check }, 9},
	{"cross", func(p *pose) *float64 { return &p.cross }, 9},
	{"dim", func(p *pose) *float64 { return &p.dim }, 3},
}

func clamp(value, low, high float64) float64 { return min(high, max(low, value)) }

// before 报告周期为 period 的动作现在是否处在前 share 秒。
func before(t, period, share float64) bool { return math.Mod(t, period) < share }

// compose 把三个值合成一个姿势：情绪先铺底，活动盖住它用到的部件，作息最后压眼皮和姿势。
func compose(state State, t float64) pose {
	p := pose{open: 1, arc: -1, iris: 1}
	ownEyes := p.feel(state.Mood, t)
	looking := false
	switch state.Act {
	case "work", "think", "listen", "wait":
		looking = true
	}
	if actText[state.Act] != "" {
		p.gx, p.gy, p.yaw, p.pitch, p.roll = 0, 0, 0, 0, 0
	}
	// 笑眯眯的合眼留给闲着的时候，做事时要看得见眼睛。
	if (looking || state.Act == "speak") && p.open < 0.3 {
		p.open = 1
	}
	tilt, smile, open := p.tilt, p.smile, p.open
	p.perform(state.Act, t)
	if looking {
		if tilt != 0 {
			p.tilt = tilt
		}
		if smile != 0 {
			p.smile = smile
		}
	}
	if state.Act == "work" && ownEyes {
		p.open = min(p.open, max(0.5, open))
	}
	p.rest(state.Vital, state.Act, t)
	return p
}

// feel 摆出情绪，返回这种情绪是否自己决定眼睛的开合。
func (p *pose) feel(mood string, t float64) bool {
	switch mood {
	case "content":
		p.smile, p.blush = 0.55, 0.2
		return false
	case "happy":
		p.smile, p.arc, p.blush, p.brow, p.roll = 1, 1, 0.55, 0.1, math.Sin(t*2)*0.035
		if before(t+2, 6, 4.4) {
			p.open = 0
		}
	case "excited":
		p.smile, p.mouth, p.open, p.iris, p.brow, p.blush, p.spark = 1, 0.7, 1.06, 1.06, 0.3, 0.5, 1
		p.pitch = -math.Abs(math.Sin(t*4)) * 0.35
	case "shy":
		p.smile, p.open, p.blush, p.tilt, p.roll, p.wave = 0.3, 0.8, 1, 0.35, 0.07, 0.3
		if !before(t, 5, 0.7) {
			p.gx, p.gy = 0.6, 0.6
		}
	case "surprised":
		p.open, p.iris, p.brow, p.mouth, p.round, p.bang, p.pitch = 1.14, 0.74, 1, 0.34, 1, 1, -0.25
	case "nervous":
		p.tilt, p.wave, p.smile, p.sweat, p.open = 0.55, 0.8, -0.15, 1, 1.03
		p.gx = math.Sin(math.Floor(t*1.7)*12.9) * 0.6
	case "annoyed":
		p.tilt, p.smile, p.open, p.anger, p.roll = -1, -0.7, 0.66, 1, -0.03
		if before(t, 5, 1.4) {
			p.gx, p.yaw = 0.85, 0.35
		}
	case "low":
		p.tilt, p.smile, p.open, p.gx, p.gy, p.pitch, p.roll = 0.7, -0.55, 0.74, -0.2, 0.6, 0.3, 0.04
	case "upset":
		p.tilt, p.smile, p.wave, p.open, p.gy, p.tear, p.pitch = 1, -0.85, 0.35, 0.82, 0.45, 1, 0.25
		p.roll = 0.06 + math.Sin(t*2.4)*0.01
	default:
		return false
	}
	return true
}

func (p *pose) perform(act string, t float64) {
	switch act {
	case "listen":
		p.gx, p.gy, p.pitch, p.roll, p.lean, p.brow = 0.05, 0.75, 0.3, -0.075, 1, 0.35
	case "music":
		p.open, p.arc, p.smile, p.blush, p.note = 0.8, -1, 0.65, 0.25, 1
		if before(t, 11, 8.5) {
			p.open = 0
		}
		p.roll, p.yaw, p.pitch = math.Sin(t*2.5)*0.085, math.Sin(t*1.25)*0.12, 0.12+max(0, math.Sin(t*5))*0.22
	case "think":
		p.gx, p.gy, p.roll, p.yaw, p.pitch, p.dots, p.brow, p.mouth = 0.6, -0.85, 0.07, 0.15, -0.2, 1, 0.3, 0
		p.smile = -0.1 + math.Sin(t)*0.02
	case "speak":
		p.mouth, p.roll = 0, math.Sin(t*1.4)*0.03
		if before(t, 3.4, 2.7) {
			p.mouth = max(0, math.Sin(t*13)*0.45+math.Sin(t*8.1)*0.35)
		}
	case "work":
		// 目光从左读到右，再快速折回。
		line := math.Mod(t*0.75, 1)
		p.gx = -0.5 + line/0.85
		if line >= 0.85 {
			p.gx = 0.5 - (line-0.85)/0.15
		}
		p.gy, p.pitch, p.open, p.laptop, p.tilt = 0.85, 0.4+math.Sin(t*5.5)*0.04, 0.86, 1, -0.2
	case "wait":
		p.gx, p.gy, p.brow, p.card, p.roll, p.smile = 0, 0, 0.55, 1, -0.06+math.Sin(t*2.2)*0.02, 0.1
	case "done":
		p.check, p.smile, p.open, p.arc, p.blush, p.brow = 1, 1, 0, 1, 0.4, 0.1
	case "fail":
		p.cross, p.tilt, p.smile, p.gy, p.sweat, p.roll = 1, 0.85, -0.5, 0.3, 1, 0.05
	}
}

func (p *pose) rest(vital, act string, t float64) {
	switch vital {
	case "tired":
		p.open = min(p.open, 0.6)
		p.roll += math.Sin(t*0.5) * 0.03
		p.pitch += 0.12
		p.smile *= 0.6
	case "sleepy":
		phase := math.Mod(t, 9)
		yawning := phase > 6.6 && phase < 8.6
		nod := math.Pow(max(0, math.Sin(t*0.8)), 8)
		p.open = min(p.open, 0.34-nod*0.3)
		if yawning {
			p.open = 0
		}
		p.arc = -1
		p.roll += 0.05 + math.Sin(t*0.45)*0.04
		p.pitch += 0.28 + nod*0.7
		p.smile *= 0.4
		p.spark = 0
		if yawning && act != "speak" {
			p.mouth, p.round, p.tilt = math.Sin((phase-6.6)/2*math.Pi), 1, 0.5
			p.pitch -= 0.5
		}
	case "sleeping":
		p.open, p.arc, p.gx, p.gy, p.yaw, p.pitch, p.roll, p.lean, p.sink, p.arms, p.laptop = 0, -1, 0, 0.3, 0, 0.1, 0.15, 0, 1, 1, 0
		p.dots, p.spark, p.note, p.anger, p.bang, p.sweat, p.tear, p.wave = 0, 0, 0, 0, 0, 0, 0, 0
		p.dim, p.brow, p.round, p.mouth = 1, -0.2, 1, 0.07+math.Sin(t*1.4)*0.05
		p.smile = clamp(p.smile, -0.4, 0.5)
		p.tilt *= 0.4
		p.blush = max(0.25, p.blush*0.6)
		switch act {
		case "wait":
			p.z = 0.8
		case "done", "fail":
			p.z = 0.6
		case "think", "work":
			p.spin = 1
		case "speak":
			// 说梦话：右眼睁一条缝。
			p.mouth, p.wink = 0.2+max(0, math.Sin(t*5))*0.2, -0.3
		default:
			p.z = 1
		}
	}
}

// springs 让每个参数各自跟上目标。用临界阻尼弹簧的精确解，步长再大也不发散，不会来回弹。
type springs struct {
	value pose
	speed [len(parameters)]float64
}

func (s *springs) step(target pose, dt float64) {
	for i, parameter := range parameters {
		value, goal := parameter.value(&s.value), *parameter.value(&target)
		offset, decay := *value-goal, math.Exp(-parameter.rate*dt)
		slope := s.speed[i] + parameter.rate*offset
		*value = goal + (offset+slope*dt)*decay
		s.speed[i] = (s.speed[i] - parameter.rate*slope*dt) * decay
	}
}
