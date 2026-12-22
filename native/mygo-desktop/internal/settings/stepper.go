package settings

import (
	"math"
	"strconv"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// wheelStep 是触控板调整一步所需的滚动距离。滚轮的一格不论系统给出多远都算一步。
const wheelStep = 16

// stepper 让数字框按 step 增减：上下方向键、右侧箭头，以及输入框聚焦时的滚轮。
type stepper struct {
	label           string
	text            *ui.Signal[string]
	low, high, step float64
	// apply 在每次调整后收到新值，此时文字已经更新。
	apply func(float64)
}

// move 从正在编辑的文字出发调整一步，空着或不是数字时从最小值开始。
func (s stepper) move(steps float64) {
	next := s.low
	if typed, err := strconv.ParseFloat(strings.TrimSpace(s.text.Peek()), 64); err == nil && !math.IsNaN(typed) {
		next = math.Round(min(max(typed+steps*s.step, s.low), s.high)*1e6) / 1e6
	}
	if formatNumber(next) == s.text.Peek() {
		return
	}
	s.text.Set(formatNumber(next))
	s.apply(next)
}

// keys 接收 field 的方向键，以及它聚焦时 box 上的滚轮。未聚焦时滚轮照常滚动页面。
func (s stepper) keys(box, field ui.Element) {
	field.OnKey(func(e ui.KeyEvent) bool {
		switch {
		case e.Mods != 0:
			return false
		case e.Key == ui.KeyUp:
			s.move(1)
		case e.Key == ui.KeyDown:
			s.move(-1)
		default:
			return false
		}
		return true
	})
	var travelled float32
	box.OnScroll(func(e ui.ScrollEvent) bool {
		if !ui.Untrack(field.Focused) || e.DY == 0 {
			return false
		}
		// 手指离开后的惯性不再调值，但也不放给页面滚动。
		if e.Momentum {
			return true
		}
		travelled += e.DY
		if !e.Precise {
			travelled = float32(math.Copysign(wheelStep, float64(e.DY)))
		}
		if steps := math.Trunc(float64(travelled / wheelStep)); steps != 0 {
			travelled -= float32(steps) * wheelStep
			s.move(-steps)
		}
		return true
	})
}

// arrows 是输入框右侧的一对箭头，指向或编辑时才显示。按下后聚焦输入框，离开时照常规整；按住连续调整。
func (s stepper) arrows(field ui.Element) {
	ui.Column().Style(st.Width(20), st.AlignSelf(st.Stretch), st.NoShrink(true), st.Padding(3, 3, 3, 0), st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), colors(fast)).Children(func() {
		for _, side := range []struct {
			label string
			steps float64
		}{{"增加", 1}, {"减少", -1}} {
			stop := func() {}
			var again func()
			again = func() {
				s.move(side.steps)
				stop = ui.Current().After(80*time.Millisecond, again)
			}
			held := false
			ui.OnCleanup(func() { stop() })
			ui.ButtonBase().Label(side.label+s.label).TabStop(false).FocusRing(false).KeepFocus().OnPointer(func(p ui.PointerEvent) {
				switch p.Kind {
				case ui.PointerPress:
					if p.Button == 0 {
						stop()
						held = true
						field.Focus()
						s.move(side.steps)
						stop = ui.Current().After(400*time.Millisecond, again)
					}
				case ui.PointerRelease, ui.PointerCancel:
					stop()
				}
			}).OnClick(func() {
				// 指针按下时已经调整过，这里只处理辅助功能触发的点击。
				if !held {
					s.move(side.steps)
				}
				held = false
			}).Style(st.Width(st.Fill), st.Grow(1), st.Basis(0), st.MinHeight(0), st.Align(st.Center), st.Justify(st.Center), st.Radius(4), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text), st.Background(actionBg)), st.Pressed(st.Background(actionHover))).Children(func() {
				kit.Icon("chevron", 9).Style(st.When(side.steps > 0, st.Rotate(180)))
			})
		}
	})
}
