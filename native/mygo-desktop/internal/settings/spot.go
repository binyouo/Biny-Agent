package settings

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// setting 是可以单独搜到的一项设置。at 是页面上对应的小节或设置行的名称，为空时与 label 相同。
type setting struct{ label, at, keywords string }

func (s setting) place() string {
	if s.at != "" {
		return s.at
	}
	return s.label
}

// lit 是刚从搜索跳到的设置行。同时只有一个设置窗口，行的构造函数拿不到 Center，所以放在包里。
var lit = ui.NewSignal("")

// litFor 是标出的时长，够视线从导航移到内容区。pulseFor 是到达时外圈扩开再收回的时长。
const (
	litFor   = 2 * time.Second
	pulseFor = 250 * time.Millisecond
)

// spot 让一行设置可以从搜索直接到达：滚动到内容区中间并短暂标出。读取较慢时，行出现后才开始计时。
func spot[L ui.StringValue](label L, el ui.Element) ui.Element {
	name, ok := any(label).(string)
	if !ok {
		return el
	}
	on := func() bool { return lit.Get() == name }
	// pulse 让外圈在到达时扩开一下再收回，滚动停下后视线能马上找到这一行。
	pulse := ui.NewSignal(false)
	window := ui.Current()
	ui.Watch(on, func(now, _ bool) {
		if !now {
			return
		}
		el.ScrollIntoView(ui.ScrollIntoViewOptions{Align: st.Center, Animation: &ui.Animation{Duration: steady, Ease: easeOut}})
		pulse.Set(true)
		window.After(pulseFor, func() { pulse.Set(false) })
		window.After(litFor, func() {
			if lit.Peek() == name {
				lit.Set("")
			}
		})
	})
	return el.Style(st.When(on, st.Background(kit.Fade(kit.Accent, 0.16)), st.Radius(8)),
		st.When(pulse, st.Shadow(st.BoxShadow{Spread: 4, Color: kit.Fade(kit.Accent, 0.3)})),
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: steady, Ease: easeOut}, Colors: true, Shadow: true}))
}
