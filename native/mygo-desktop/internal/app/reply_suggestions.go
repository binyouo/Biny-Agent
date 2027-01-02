package app

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
)

// replySuggestions 是从一条回复里抽取的选项，MessageID 指明是哪条回复。
type replySuggestions struct {
	MessageID string
	List      []string
}

// replyTarget 是可以接着选的那条回复：会话空闲，并且它后面没有新的用户消息。
func (s *Store) replyTarget() string {
	if state := s.state.Get(); s.session.Get() == "" || state.Busy || state.ExternalAgent || state.Recovery != nil || len(state.Queued) > 0 {
		return ""
	}
	rows := s.rows.Get()
	for i := len(rows) - 1; i >= 0; i-- {
		switch rows[i].Kind {
		case "user":
			return ""
		case "assistant":
			if data := rows[i].data.Get(); data.Done {
				return data.MessageID
			}
			return ""
		}
	}
	return ""
}

// watchReplies 在一轮回复结束后读取它列出的选项，repliesAsked 记下最近读取的是哪条回复。
func (s *Store) watchReplies() {
	ui.Effect(func() {
		id := s.replyTarget()
		if id == "" || s.phase.Get() != bridge.Ready || s.repliesAsked == id {
			return
		}
		s.repliesAsked = id
		var result struct {
			Suggestions []string `json:"suggestions"`
		}
		in := params{"projectId": s.project.Peek(), "sessionId": s.session.Peek(), "messageId": id}
		s.call("reply.suggestions", in, &result, func(err error) {
			if s.repliesAsked != id {
				return
			}
			if err != nil {
				// 只是少了快捷回复，不打断用户。下次打开会话时再读。
				s.repliesAsked = ""
				return
			}
			s.replies.Set(replySuggestions{id, result.Suggestions})
		})
	})
}

// replies 是这个输入区现在可以给出的选项。正在编辑旧消息或把话交给某件事时不给。
func (c *Composer) replies() []string {
	if found := c.s.replies.Get(); len(found.List) > 0 && c.sessionID == c.s.session.Get() && !c.editing() && c.s.work.target() == nil && found.MessageID == c.s.replyTarget() {
		return found.List
	}
	return nil
}

// offered 是由输入框显示的第一条。是否已经打字不影响它，否则一打字它就变成气泡，把对话往上顶。
func (c *Composer) offered() string {
	if list := c.replies(); len(list) > 0 && c.attachments() == 0 && !c.locked() {
		return list[0]
	}
	return ""
}

// takeOffered 把占位的建议填进空输入框，改好再发。
func (c *Composer) takeOffered(f *field) bool {
	text := ui.Untrack(c.offered)
	if text == "" || f.text.Peek() != "" {
		return false
	}
	f.apply(draftText{Value: text}, len([]rune(text)))
	return true
}

// replyBubbles 是输入框上方的选项，点一下直接发送。
func (c *Composer) replyBubbles() {
	list := func() []string {
		all := c.replies()
		if c.offered() != "" {
			return all[1:]
		}
		return all
	}
	ui.Show(func() bool { return len(list()) > 0 }, func() {
		ui.Row().Role(ui.RoleGroup).Label("快捷回复").Style(st.Wrap(true), st.Align(st.Center), st.Gap(6), st.Width(st.Fill)).Children(func() {
			ui.For(list, func(text string) string { return text }, func(text string) {
				suggestionBubble(text, func() { c.s.sendText(text) })
			})
		})
	})
}
