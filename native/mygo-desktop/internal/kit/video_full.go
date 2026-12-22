package kit

import (
	"fmt"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// VideoFull 是把视频铺满窗口的按钮。沿用同一个播放器，进出时进度和音量不变。
func VideoFull(p *ui.VideoPlayer, name string) {
	open, black := ui.NewSignal(false), st.RGB(0, 0, 0)
	FilledIconButton("expand", 28, 14, "铺满窗口播放", func() { open.Set(true) })
	ui.DialogBase(open, func(backdrop, panel ui.Element) {
		backdrop.Style(st.Background(black))
		panel.Label("视频 "+name).Style(st.Width(st.Percent(100)), st.Height(st.Percent(100)), st.Background(black), st.TextColor(st.RGB(255, 255, 255)))
		ui.Video(p).Fit(ui.Contain).Style(st.Width(st.Fill), Grow, st.MinHeight(0))
		ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(10), st.Padding(10, 16)).Children(func() {
			ui.Show(p.IsPlaying, func() { IconButton("pause", 32, 16, "暂停播放", p.Pause) }, func() { IconButton("play", 32, 16, "继续播放", p.Play) })
			ui.Show(func() bool { return p.Duration() > 0 }, func() { VideoSeek(p).Style(Grow, st.MinWidth(0)) }, func() { ui.Spacer() })
			ui.Text(func() string { return VideoTime(p.Position()) + " / " + VideoTime(p.Duration()) }).Style(Font(12), Tabular)
			IconButton("close", 32, 16, "退出铺满窗口", func() { open.Set(false) })
		})
	})
}

// VideoSeek 是跟随播放位置的进度条。
func VideoSeek(p *ui.VideoPlayer) ui.Element {
	total := func() float64 { return max(1, float64(ui.Untrack(p.Duration))) }
	elapsed := ui.NewSignal(float64(ui.Untrack(p.Position)) / total())
	ui.Watch(p.Position, func(now, _ time.Duration) { elapsed.Set(float64(now) / total()) })
	return ui.Slider(elapsed, 0, 1).Label("播放进度").OnChange(func() { p.Seek(time.Duration(elapsed.Peek() * total())) })
}

func VideoTime(d time.Duration) string {
	return fmt.Sprintf("%d:%02d", int(d/time.Minute), int(d/time.Second)%60)
}
