package kit

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var spinnerFrames = []string{"⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"}

// WorkingIndicator 是会话正在运行或等待确认的字符动画。
func WorkingIndicator(waiting bool) ui.Element {
	c := ui.Current()
	frame := ui.NewSignal(0)
	var step func()
	step = func() {
		frame.Set((frame.Peek() + 1) % len(spinnerFrames))
		c.After(80*time.Millisecond, step)
	}
	if !ui.Untrack(func() bool { return c.Preferences().ReduceMotion }) {
		c.After(80*time.Millisecond, step)
	}
	label, color := "运行中", Tertiary
	if waiting {
		label, color = "等待确认", Amber
	}
	return ui.Text(func() string { return spinnerFrames[frame.Get()] }).Label(label).
		Style(Font(12), st.Font(MonoFont), st.LineHeight(1), st.NoShrink(true), st.TextColor(color))
}

// MonoFont 是代码和终端的等宽字体。
const MonoFont = "Menlo"
