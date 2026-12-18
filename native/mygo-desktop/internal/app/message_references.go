package app

import (
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

// resolveMessageReference 把一条已保存的消息换算成可插入草稿的本地引用。
func (s *Store) resolveMessageReference(messageID string, done func(reference)) {
	project, session := s.project.Peek(), s.session.Peek()
	if messageID == "" || project == "" || session == "" {
		return
	}
	nav := s.nav
	s.client.Invoke(func(value reference, err error) {
		if nav != s.nav || project != s.project.Peek() || session != s.session.Peek() {
			return
		}
		if err != nil {
			s.fail(err)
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

// 反向引用指向引用了当前消息的来源，不能用当前消息自身的预览替代。
func (s *Store) showMessageReferences(messageID string) {
	s.resolveMessageReference(messageID, s.dialogs.sources.Set)
}

func (s *Store) referenceSourcesDialog(target reference, dismiss func()) {
	kit.Header("引用来源", dismiss)
	loading, failure := ui.NewSignal(true), ui.NewSignal("")
	var sources []panels.Reference
	s.client.Invoke(func(links []struct{ SourceURI string }, err error) {
		if s.dialogs.sources.Peek() != target {
			return
		}
		if err != nil {
			failure.Set(err.Error())
			loading.Set(false)
			return
		}
		seen := map[string]bool{}
		for _, link := range links {
			if link.SourceURI != "" && !seen[link.SourceURI] {
				seen[link.SourceURI] = true
				sources = append(sources, panels.Reference{URI: link.SourceURI})
			}
		}
		pending := len(sources)
		if pending == 0 {
			loading.Set(false)
			return
		}
		for i, source := range sources {
			s.client.Invoke(func(ref panels.Reference, err error) {
				if err == nil {
					sources[i] = ref
				}
				pending--
				if pending == 0 {
					loading.Set(false)
				}
			}, "referenceResolve", target.ProjectID, source.URI)
		}
	}, "referenceBacklinks", target.ProjectID, target.URI)
	ui.ScrollView().Style(st.MaxHeight(380), st.Padding(16), st.Gap(6)).Children(func() {
		ui.Dynamic(func() {
			if loading.Get() {
				hintText("正在读取…")
				return
			}
			if failure.Get() != "" {
				ui.Text(failure.Get()).Role(ui.RoleAlert).Style(st.TextColor(kit.Red))
				return
			}
			if len(sources) == 0 {
				hintText("尚无引用来源。")
				return
			}
			for _, source := range sources {
				if source.Label == "" {
					hintText("引用已失效")
					continue
				}
				ui.ButtonBase().Label(source.Label).Style(listRow).OnClick(func() {
					dismiss()
					if source.ProjectID == "" {
						source.ProjectID = target.ProjectID
					}
					s.openResolvedReference(source)
				}).Children(func() {
					kit.Icon(kit.ReferenceInfo(source.Kind).Icon, 14)
					ui.Text(source.Label).Style(kit.Grow, st.SingleLine(true))
					hintText(kit.ReferenceInfo(source.Kind).Label)
				})
			}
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
		nav := s.nav
		s.client.Invoke(func(value reference, err error) {
			if nav != s.nav || project != s.project.Peek() || session != s.session.Peek() {
				return
			}
			if err != nil {
				s.fail(err)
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
