package kit

import (
	"regexp"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Notice 是窗口右下角的一条提示。
type Notice struct {
	Text  string
	Error bool
	// Path 是刚保存的文件，提示里多一个定位按钮。
	Path string
	seq  int
}

// Notices 保存当前提示及待展示队列；错误优先展示，后续提示依次排队不丢弃。
type Notices struct {
	// Reveal 在系统文件管理器里定位文件。
	Reveal  func(path string)
	current *ui.Signal[Notice]
	queue   []Notice
	seq     int
}

func NewNotices() *Notices { return &Notices{current: ui.NewSignal(Notice{})} }

func (n *Notices) Info(text string)  { n.show(Notice{Text: text}) }
func (n *Notices) Error(text string) { n.show(Notice{Text: text, Error: true}) }

// Saved 提示文件已经保存，并可以直接定位到它。
func (n *Notices) Saved(text, path string) { n.show(Notice{Text: text, Path: path}) }
func (n *Notices) Current() Notice         { return n.current.Get() }

func (n *Notices) show(next Notice) {
	next.Text = compactNotice(next.Text)
	if next.Text == "" {
		return
	}
	previous := n.current.Peek()
	if previous.Text != "" && !next.Error && previous.Error {
		n.queue = append(n.queue, next)
		return
	}
	n.seq++
	next.seq = n.seq
	n.current.Set(next)
}

func (n *Notices) dismiss(seq int) {
	if current := n.current.Peek(); current.seq == seq {
		if len(n.queue) > 0 {
			next := n.queue[0]
			n.queue = n.queue[1:]
			n.seq++
			next.seq = n.seq
			n.current.Set(next)
			return
		}
		n.current.Set(Notice{seq: seq})
	}
}

var noticePrefix = regexp.MustCompile(`(?i)^(?:Error invoking remote method '[^']+':\s*)?(?:Error:\s*)?`)

func compactNotice(text string) string {
	normalized := strings.Join(strings.Fields(text), " ")
	if compact := noticePrefix.ReplaceAllString(normalized, ""); compact != "" {
		return compact
	}
	return normalized
}

// View 把提示放在右下角，避开输入区。悬停时暂停自动消失，错误提示支持复制。
func (n *Notices) View() {
	c := ui.Current()
	hovered := ui.NewSignal(false)
	var cancel func()
	schedule := func(notice Notice) {
		if cancel != nil {
			cancel()
			cancel = nil
		}
		if notice.Text == "" || hovered.Peek() {
			return
		}
		hide := 2 * time.Second
		if notice.Error || notice.Path != "" {
			hide = 6 * time.Second
		}
		cancel = c.After(hide, func() { n.dismiss(notice.seq) })
	}
	ui.Watch(n.current.Get, func(notice, _ Notice) { schedule(notice) })
	ui.Watch(hovered.Get, func(in, _ bool) {
		if in {
			if cancel != nil {
				cancel()
				cancel = nil
			}
			return
		}
		schedule(n.current.Peek())
	})
	ui.OnCleanup(func() {
		if cancel != nil {
			cancel()
		}
	})
	ui.Show(func() bool { return n.current.Get().Text != "" }, func() {
		ui.Overlay(func() {
			ui.DynamicOn(n.current.Get, func(notice Notice) {
				if notice.Text == "" {
					return
				}
				role, icon, color := ui.RoleStatus, "circle-check", Green
				if notice.Error {
					role, icon, color = ui.RoleAlert, "circle-alert", Red
				}
				ui.Row().Style(st.Position(st.Absolute), st.Top(12), st.Left(0), st.Right(0), st.Justify(st.Center)).PassThrough(true).Children(func() {
					ui.Row().Role(role).Label(notice.Text).OnHover(hovered.Set).Material(Glass{}).Style(
						st.MaxWidth(400), st.Align(st.Start), st.Gap(9), st.Padding(10, 14), st.Radius(14),
						st.TextColor(Text), Float, Font(SizeSmall), st.LineHeight(1.45),
						ui.Animate(&ui.Transition{Animation: ui.Animation{Spring: ui.SpringOptions{Duration: 380 * time.Millisecond, Bounce: 0.22}}, Opacity: true, Pose: true, ExitDuration: 140 * time.Millisecond}),
						st.Enter(st.Opacity(0), st.Y(-22), st.Scale(0.92)), st.Exit(st.Opacity(0), st.Y(-10), st.Scale(0.96)),
					).Children(func() {
						Icon(icon, 16).Style(st.MarginTop(1), st.TextColor(color))
						ui.Text(notice.Text).Selectable().Style(Grow, st.MaxLines(4)).TooltipTruncated()
						if notice.Error {
							IconButton("copy", 20, 13, "复制错误信息", func() { c.WriteClipboard(notice.Text) }).Style(st.Margin(-2, 0))
						}
						if notice.Path != "" && n.Reveal != nil {
							IconButton("folder", 20, 13, RevealLabel(), func() { n.Reveal(notice.Path) }).Style(st.Margin(-2, 0))
						}
						IconButton("close", 20, 13, "关闭提示", func() { n.dismiss(notice.seq) }).Style(st.Margin(-2, -4, -2, 0))
					})
				})
			})
		})
	})
}
