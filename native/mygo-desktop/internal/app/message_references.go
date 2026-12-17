package app

import (
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

// resolveMessageReference 把一条已保存的消息换算成可插入草稿的本地引用。
func (s *Store) resolveMessageReference(messageID string, done func(reference)) {
	project, session := s.project.Peek(), s.session.Peek()
	if messageID == "" || project == "" || session == "" {
		return
	}
	s.client.Invoke(func(value reference, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		if project != s.project.Peek() || session != s.session.Peek() {
			return
		}
		if value.ProjectID == "" {
			value.ProjectID = project
		}
		done(value)
	}, "referenceForMessage", project, session, messageID)
}

// referenceMessage 在输入框里插入指向这条消息的本地引用。
func (s *Store) referenceMessage(messageID string) {
	s.resolveMessageReference(messageID, func(value reference) {
		s.currentComposer().AppendReference(value)
		s.focusComposer()
	})
}

// showMessageReferences 在检查器里打开这条消息对应的引用详情。
func (s *Store) showMessageReferences(messageID string) {
	s.resolveMessageReference(messageID, func(value reference) {
		s.panels.PreviewReference(panels.Reference{
			ProjectID: value.ProjectID, URI: value.URI, Kind: value.Kind, Label: value.Label, Content: value.Content,
		})
	})
}

// quoteMessage 把选中的文字保存为本地引用片段，放进输入框。
func (s *Store) quoteMessage(messageID, quote string) {
	quote = strings.TrimSpace(quote)
	if quote == "" || strings.TrimSpace(messageID) == "" {
		return
	}
	s.resolveMessageReference(messageID, func(source reference) {
		project, session := source.ProjectID, s.session.Peek()
		if project == "" {
			project = s.project.Peek()
		}
		if project == "" || session == "" {
			return
		}
		s.client.Invoke(func(value reference, err error) {
			if err != nil {
				s.fail(err)
				return
			}
			if project != s.project.Peek() || session != s.session.Peek() {
				return
			}
			if value.ProjectID == "" {
				value.ProjectID = project
			}
			s.currentComposer().AppendReference(value)
			s.focusComposer()
		}, "referenceCaptureSelectionQuote", project, source.URI, quote)
	})
}
