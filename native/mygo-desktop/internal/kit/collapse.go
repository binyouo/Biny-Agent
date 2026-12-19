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

// Reveal 按需挂载并带平滑渐显与微位移过渡：收起前不执行 content，避免未展开时触发详情拉取，且展开首帧即可点击不裁切。
func Reveal(open func() bool, content func()) ui.Element {
	return ui.Column().Style(st.Width(st.Fill)).Children(func() {
		ui.Show(open, func() {
			ui.Column().Style(
				st.Width(st.Fill),
				ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 180 * time.Millisecond, Ease: EaseEmphasized}, Opacity: true, Pose: true, ExitDuration: 110 * time.Millisecond}),
				st.Enter(st.Opacity(0), st.Y(-5)),
				st.Exit(st.Opacity(0), st.Y(-3)),
			).Children(content)
		})
	})
}
