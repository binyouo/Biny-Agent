package kit

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Collapse 展开或收起一段内容，高度 240 ms、透明度与微位移同步过渡。收起后内容保留但不接收输入。
func Collapse(open func() bool, content func()) ui.Element {
	closed := func() bool { return !open() }
	return ui.Column().Style(
		st.Width(st.Fill), st.Overflow(st.Clip), st.When(closed, st.Collapse(true), st.Opacity(0), st.Y(-2)),
		ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 240 * time.Millisecond, Ease: EaseEmphasized}, Height: true, Opacity: true, Pose: true}),
	).IgnoreInput(closed).AccessHidden(closed).Children(content)
}

// UnfoldTime 是撑开或收拢一段内容的时长。
const UnfoldTime = 360 * time.Millisecond

// Unfold 让出现的内容从零高度撑开、离开的内容收拢，下方的内容跟着平移而不是跳一下。
// 高度用没有回弹的弹簧。随父级一起首次出现的内容不播放。
var Unfold = st.Of(
	st.NoShrink(true),
	ui.Animate(&ui.Transition{Animation: ui.Animation{Spring: ui.SpringOptions{Duration: UnfoldTime}}, Opacity: true}),
	st.Enter(st.Collapse(true), st.Opacity(0)),
	st.Exit(st.Collapse(true), st.Opacity(0)),
)

// Reveal 按需挂载并撑开高度：收起前不执行 content，避免未展开时触发详情拉取。
func Reveal(open func() bool, content func()) ui.Element {
	return ui.Column().Style(st.Width(st.Fill)).Children(func() {
		ui.Show(open, func() {
			ui.Column().Style(st.Width(st.Fill), Unfold).Children(content)
		})
	})
}
