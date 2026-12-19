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
	seq   int
}

// Notices 保存当前提示，同一时间只显示一条，错误优先于普通提示。
type Notices struct{ current *ui.Signal[Notice] }

func NewNotices() *Notices { return &Notices{current: ui.NewSignal(Notice{})} }

func (n *Notices) Info(text string)  { n.show(text, false) }
func (n *Notices) Error(text string) { n.show(text, true) }
func (n *Notices) Current() Notice   { return n.current.Get() }

func (n *Notices) show(text string, failed bool) {
	previous := n.current.Peek()
	if !failed && previous.Error {
		return
	}
	n.current.Set(Notice{Text: compactNotice(text), Error: failed, seq: previous.seq + 1})
}

func (n *Notices) dismiss(seq int) {
	if current := n.current.Peek(); current.seq == seq {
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

var (
	noticeBackground = pair("#0a1317", "#ffffff")
	noticeText       = pair("#ffffff", "#171717")
	noticeError      = pair("#aa071e", "#e3193b")
)

// View 把提示放在右下角，避开输入区。
func (n *Notices) View() {
	c := ui.Current()
	ui.Watch(n.current.Get, func(notice, _ Notice) {
		if notice.Text == "" {
			return
		}
		hide := 2 * time.Second
		if notice.Error {
			hide = 6 * time.Second
		}
		c.After(hide, func() { n.dismiss(notice.seq) })
	})
	ui.Show(func() bool { return n.current.Get().Text != "" }, func() {
		ui.Overlay(func() {
			ui.DynamicOn(n.current.Get, func(notice Notice) {
				if notice.Text == "" {
					return
				}
				background, role := noticeBackground, ui.RoleStatus
				if notice.Error {
					background, role = noticeError, ui.RoleAlert
				}
				ui.Row().Role(role).Label(notice.Text).Style(
					st.Position(st.Absolute), st.Right(20), st.Bottom(88), st.Width(400), st.MaxWidth(st.Percent(94)), st.Align(st.Start), st.Gap(12), st.Padding(16), st.Radius(10),
					st.Background(background), st.TextColor(noticeText), st.Shadow(st.BoxShadow{Y: 8, Blur: 24, Color: ShadowHeavy}), Font(SizeSmall), st.LineHeight(1.45),
					ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 125 * time.Millisecond, Ease: ui.CubicBezier(0.24, 1, 0.4, 1)}, Opacity: true, Pose: true}),
					st.Enter(st.Opacity(0), st.Y(8)), st.Exit(st.Opacity(0), st.Y(-8)),
				).Children(func() {
					if notice.Error {
						Icon("warning", 14).Style(st.MarginTop(1))
					}
					ui.Text(notice.Text).Style(Grow, st.MaxLines(2)).TooltipTruncated()
					IconButton("close", 20, 13, "关闭提示", func() { n.dismiss(notice.seq) }).Style(st.TextColor(noticeText), st.Hover(st.TextColor(noticeText)), st.Margin(-2, -4, -2, 0))
				})
			})
		})
	})
}
