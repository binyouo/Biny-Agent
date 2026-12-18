package app

import (
	"fmt"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func (v *timelineView) react(id, emoji string, remove bool) {
	if id == "" {
		return
	}
	in := v.s.target()
	in["messageId"], in["emoji"], in["remove"] = id, emoji, remove
	v.s.run("message.react", in)
}

func (v *timelineView) reactionStrip(row *Row) {
	ui.Dynamic(func() {
		id := row.data.Get().MessageID
		reactions := v.s.state.Get().Reactions[id]
		if len(reactions) == 0 {
			return
		}
		ui.Row().Style(st.Wrap(true), st.Gap(5)).Children(func() {
			for _, reaction := range reactions {
				kit.Button(reaction.Emoji, func() { v.react(id, reaction.Emoji, true) }).Label("移除回应 " + reaction.Emoji).Tooltip("移除回应")
			}
		})
	})
}

func (v *timelineView) reactionMenu(row *Row, open *ui.Signal[bool]) {
	size, icon := float32(28), float32(16)
	if row.Kind == "user" {
		size, icon = 24, 14
	}
	kit.DropMenu(kit.IconButton("smile", size, icon, "添加回应", nil), open, kit.MenuOption{Label: "表情回应", Width: 158}, func(m *kit.Menu) {
		id := row.data.Peek().MessageID
		for _, choice := range []string{"👍 同意", "❤️ 喜欢", "🎉 庆祝", "🤔 思考", "👀 关注", "😂 好笑", "🔥 厉害"} {
			emoji, _, _ := strings.Cut(choice, " ")
			found := false
			for _, r := range v.s.state.Peek().Reactions[id] {
				if r.Emoji == emoji {
					found = true
					break
				}
			}
			m.Choice(choice, found, func() { v.react(id, emoji, found) })
		}
	})
}

func (v *timelineView) copyTurnText(turn, format string) {
	s, context := v.s, ui.Current()
	in := s.target()
	in["turn"], in["side"], in["format"] = turn, "assistant", format
	var result struct{ Text string }
	s.call("turn.text", in, &result, func(err error) {
		if err != nil {
			s.fail(err)
			return
		}
		context.WriteClipboard(result.Text)
	})
}

func (v *timelineView) userMenu(row *Row) {
	s := v.s
	kit.DropMenu(kit.IconButton("more", 24, 14, "更多消息操作", nil), ui.NewSignal(false), kit.MenuOption{Label: "消息操作", Width: 200}, func(m *kit.Menu) {
		data := row.data.Peek()
		text := row.text.Peek()
		m.Item("copy", "复制为 Markdown", func() { ui.Current().WriteClipboard(text) })
		m.Item("file-text", "复制为纯文本", func() { ui.Current().WriteClipboard(text) })
		m.Item("copy", "复制整个会话", func() { s.BranchSession(s.here()) }).Disabled(s.state.Peek().Busy)
		if data.MessageID != "" {
			m.Item("at", "引用消息", func() { s.referenceMessage(data.MessageID) })
			m.Item("network", "查看引用来源", func() { s.showMessageReferences(data.MessageID) })
		}
	})
}

func (v *timelineView) replyMenu(row *Row, open, reactionsOpen *ui.Signal[bool]) {
	s := v.s
	ui.Show(func() bool {
		return row.data.Get().MessageID != ""
	}, func() { v.reactionMenu(row, reactionsOpen) })
	kit.DropMenu(kit.IconButton("more", 28, 16, "回复操作", nil), open, kit.MenuOption{Label: "回复菜单", Width: 200}, func(m *kit.Menu) {
		data := row.data.Peek()
		m.Item("copy", "复制为 Markdown", func() { v.copyTurnText(data.Turn, "markdown") })
		m.Item("file-text", "复制为纯文本", func() { v.copyTurnText(data.Turn, "plain") })
		m.Item("activity", "执行详情", func() { s.showTrace(data.Turn) })
		if data.Tokens != "" && s.showTokens.Peek() {
			m.Item("gauge", "令牌用量", func() {
				s.slashResult.Set(&slashResult{Title: "令牌用量", Command: data.Duration, Content: data.Tokens})
			})
		}
		m.Item("copy", "复制整个会话", func() { s.BranchSession(s.here()) }).Disabled(s.state.Peek().Busy)
		if data.MessageID != "" {
			m.Item("at", "引用消息", func() { s.referenceMessage(data.MessageID) })
			m.Item("network", "查看引用来源", func() { s.showMessageReferences(data.MessageID) })
		}
	})
}

func (s *Store) showTrace(turn string) {
	in, nav := s.target(), s.nav
	in["turn"] = turn
	var trace struct {
		Model, Reason, Totals, Error string
		Steps                        []struct {
			Reason, Usage, Preview, Error string
			Calls                         []string
		}
	}
	s.call("turn.trace", in, &trace, func(err error) {
		if nav != s.nav {
			return
		}
		if err != nil {
			s.fail(err)
			return
		}
		var lines []string
		lines = append(lines, trace.Totals, "结束原因  "+trace.Reason)
		if trace.Error != "" {
			lines = append(lines, trace.Error)
		}
		for i, step := range trace.Steps {
			lines = append(lines, "", fmt.Sprintf("%d  %s  ·  %s", i+1, step.Reason, step.Usage))
			for _, text := range []string{strings.Join(step.Calls, "、"), step.Preview, step.Error} {
				if text != "" {
					lines = append(lines, text)
				}
			}
		}
		s.slashResult.Set(&slashResult{Title: "执行详情", Command: trace.Model, Content: strings.Join(lines, "\n")})
	})
}
