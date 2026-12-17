package kit

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Collapse 展开或收起一段内容，高度 240 ms、透明度 180 ms，与 Collapse.tsx 一致。收起后内容保留但不接收输入。
func Collapse(open func() bool, content func()) ui.Element {
	closed := func() bool { return !open() }
	return ui.Column().Style(
		st.Width(st.Fill), st.Overflow(st.Clip), st.When(closed, st.Collapse(true), st.Opacity(0), st.Y(-2)),
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 240 * time.Millisecond, Ease: EaseEmphasized}, Height: true, Opacity: true, Pose: true}),
	).IgnoreInput(closed).AccessHidden(closed).Children(content)
}
