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
	stopped := false
	var cancel func()
	var step func()
	step = func() {
		if stopped {
			return
		}
		frame.Set((frame.Peek() + 1) % len(spinnerFrames))
		cancel = c.After(80*time.Millisecond, step)
	}
	if !ui.Untrack(func() bool { return c.Preferences().ReduceMotion }) {
		cancel = c.After(80*time.Millisecond, step)
	}
	ui.OnCleanup(func() {
		stopped = true
		if cancel != nil {
			cancel()
		}
	})
	label, color := "运行中", Tertiary
	if waiting {
		label, color = "等待确认", Amber
	}
	return ui.Text(func() string { return spinnerFrames[frame.Get()] }).Label(label).
		Style(Font(12), st.Font(MonoFont), st.LineHeight(1), st.NoShrink(true), st.TextColor(color))
}
