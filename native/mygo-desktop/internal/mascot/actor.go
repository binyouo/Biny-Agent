package mascot

import "math"

const (
	// gazeHold 是指针停下后继续看着它的秒数，stillMoment 是减弱动态效果时停住的那一刻。
	gazeHold    = 3
	stillMoment = 3
)

type reaction struct {
	kind string
	at   float64
}

type look struct{ x, y, at float64 }

// frame 是画一帧需要的全部内容。
type frame struct {
	pose
	// sway 是发梢相对头部的惯性摆动，breath 是呼吸起伏，睡着时更深。
	sway, breath, time float64
}

// actor 在姿势上加眨眼、走神、看指针、点一下的反应和醒来的哈欠，再交给弹簧。时间由外面给，单位是秒。
type actor struct {
	// seed 让动作不总从同一刻开始。
	seed                       float64
	random                     func() float64
	springs                    *springs
	reaction                   *reaction
	look                       *look
	lastVital                  string
	blinkAt                    float64
	sway, swaySpeed, yaw, roll float64
}

// tap 是点一下：醒着笑一下，睡着睁一只眼看看，都不改变状态。
func (a *actor) tap(vital string, now float64) {
	kind := "smile"
	if vital == "sleeping" {
		kind = "peek"
	}
	a.reaction = &reaction{kind, now}
}

func (a *actor) frame(state State, now, dt float64, still bool) frame {
	time := now + a.seed
	if still {
		time = stillMoment
	}
	asleep := state.Vital == "sleeping"
	if a.lastVital == "sleeping" && !asleep {
		a.reaction = &reaction{"wake", now}
	}
	a.lastVital = state.Vital
	target := compose(state, time)
	if !still && !asleep {
		a.live(&target, state, now, time)
	}
	if still {
		a.reaction = nil
	} else {
		a.react(&target, now)
	}
	if a.springs == nil {
		a.springs = &springs{value: target}
	}
	if still {
		// 静止画面没有下一帧，一步走到位。
		a.springs.step(target, 5)
		a.swing(0)
	} else {
		a.springs.step(target, dt)
		a.swing(dt)
	}
	period, depth := 3.9, 1.0
	if asleep {
		period, depth = 5.6, 2.1
	}
	return frame{pose: a.springs.value, sway: a.sway, breath: (math.Sin(time*2*math.Pi/period) + 1) / 2 * depth, time: time}
}

func (a *actor) live(p *pose, state State, now, time float64) {
	idle := actText[state.Act] == ""
	if a.look != nil && now-a.look.at < gazeHold && (idle || state.Act == "wait") {
		p.gx, p.gy = a.look.x, a.look.y
	} else if idle {
		switch state.Mood {
		case "annoyed", "shy", "low", "upset":
			// 这些情绪自己带视线，不再走神。
		default:
			// 每 2.3 秒换一次，大约三分之一的时候看向别处。
			slot := math.Floor(time / 2.3)
			noise := math.Sin(slot*78.23) * 43758.5
			if pick := noise - math.Floor(noise); pick > 0.62 {
				p.gx += (pick - 0.81) * 4
				p.gy += math.Sin(slot) * 0.25
			}
		}
	}
	switch {
	case a.blinkAt == 0:
		a.blinkAt = time + 1.5 + a.random()*3
	case time > a.blinkAt+0.11:
		a.blinkAt = time + 2.2 + a.random()*3.6
	case time >= a.blinkAt:
		p.open = 0
	}
	p.yaw += p.gx*0.55 + math.Sin(time*0.4)*0.06
	p.pitch += p.gy*0.4 + math.Sin(time*0.31)*0.05
	p.roll += math.Sin(time*0.23) * 0.012
}

func (a *actor) react(p *pose, now float64) {
	if a.reaction == nil {
		return
	}
	age := now - a.reaction.at
	switch a.reaction.kind {
	case "smile":
		if age > 1.3 {
			a.reaction = nil
			return
		}
		p.smile, p.blush, p.arc, p.mouth = max(0.7, p.smile), 0.8, 1, 0
		p.roll += math.Sin(age*11) * 0.07 * (1 - age/1.3)
		if age < 0.9 {
			p.open = 0
		}
	case "peek":
		if age > 2.2 {
			a.reaction = nil
			return
		}
		p.wink, p.z, p.tilt, p.smile, p.mouth = 0, 0, -0.5, -0.35, 0
		if age > 0.15 && age < 1.6 {
			p.wink = -0.42
		}
	case "wake":
		if age > 2.6 {
			a.reaction = nil
			return
		}
		p.arc, p.round, p.tilt, p.z = -1, 1, 0.5, 0
		p.open, p.mouth, p.pitch, p.roll = 0.5, 0, 0.1, 0.04
		if age < 1.7 {
			p.open, p.mouth, p.pitch, p.roll = 0, math.Sin(age/1.7*math.Pi), -0.6, -0.05
		}
	}
}

// swing 让发梢在转头时慢半拍再荡回来。
func (a *actor) swing(dt float64) {
	p := &a.springs.value
	push := 0.0
	if dt > 0 {
		push = -(p.yaw-a.yaw)/dt*0.16 - (p.roll-a.roll)/dt*1.1
	}
	a.yaw, a.roll = p.yaw, p.roll
	if dt == 0 {
		a.sway, a.swaySpeed = 0, 0
		return
	}
	step := min(dt, 0.04)
	a.swaySpeed += (-46*a.sway - 4.2*a.swaySpeed + push*34) * step
	a.sway = clamp(a.sway+a.swaySpeed*step, -1, 1)
}
