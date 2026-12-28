package app

import (
	"encoding/json"
	"slices"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

type appshotEvent struct {
	Type, ID, Target, Error string
	Source                  struct{ AppName string }
}

func (s *Store) listenNativeServices() {
	targets := map[string]string{}
	show := func() {
		s.platform.Window("window.show", json.RawMessage("{}"), func(_ any, err error) {
			if err != nil {
				s.fail(err)
			}
		})
	}
	s.client.On("appshotsEvent", func(event appshotEvent) {
		if event.ID == "" {
			return
		}
		if event.Type == "starting" {
			c := s.currentComposer()
			if c.projectID == "" {
				return
			}
			if event.Target == "new" {
				if main := s.work.overview.Peek()[c.projectID].MainSessionID; main != "" {
					// 有项目对话的，新截图放进那里的草稿。
					targets[event.ID] = draftKey(c.projectID, main)
					s.OpenSession(desk.SessionRef{ProjectID: c.projectID, SessionID: main})
					return
				}
				targets[event.ID] = draftKey(c.projectID, "")
				if c.sessionID != "" {
					s.NewTask(c.projectID, false, false)
				}
			} else {
				targets[event.ID] = c.key
			}
			return
		}
		key, ok := targets[event.ID]
		delete(targets, event.ID)
		if event.Type == "failed" {
			show()
			s.warn(event.Error)
			return
		}
		if event.Type != "captured" {
			return
		}
		show()
		if !ok {
			s.warn("请先选择截图要进入的项目。")
			return
		}
		c := s.composer(key)
		if !c.canReceiveAppshot() {
			return
		}
		s.client.Invoke(func(a Attachment, err error) {
			if err != nil {
				s.fail(err)
				return
			}
			// 等待写入时用户可能已经发送草稿、改换会话或新增附件。
			if s.composers[key] != c {
				s.warn("目标草稿已变更，请重新截图。")
				return
			}
			if !c.canReceiveAppshot() {
				return
			}
			c.files.Set(append(slices.Clone(c.files.Peek()), a))
			c.touch()
			s.tell("已将" + event.Source.AppName + "截图加入草稿")
			if event.Target == "current" && s.currentComposer() != c {
				if c.sessionID == "" {
					s.NewTask(c.projectID, false, false)
				} else {
					s.OpenSession(desk.SessionRef{ProjectID: c.projectID, SessionID: c.sessionID})
				}
			}
			s.FocusInput()
		}, "appshotsAttach", c.projectID, event.ID)
	})
	s.client.On("computerNavigate", func(target struct {
		ProjectID, SessionID string
		RevealBrowser        bool
	}) {
		show()
		if target.SessionID != "" {
			if target.ProjectID == "" {
				for _, session := range s.catalog.sessions.Peek() {
					if session.ID == target.SessionID {
						target.ProjectID = session.ProjectID
						break
					}
				}
			}
			if target.ProjectID == "" {
				s.warn("找不到预览对应的会话。")
				return
			}
			s.OpenSession(desk.SessionRef{ProjectID: target.ProjectID, SessionID: target.SessionID})
		}
		if target.RevealBrowser {
			open := func() { s.panels.Show(panels.Browser) }
			if target.SessionID != "" && s.going != nil {
				s.going.afterOpen = open
			} else if target.ProjectID == "" || target.ProjectID == s.project.Peek() {
				open()
			}
		}
	})
}

func (c *Composer) canReceiveAppshot() bool {
	if len(c.files.Peek())+len(c.uploads.Peek()) >= maxAttachments {
		c.s.warn("聊天附件已满，请移除一个附件后重新截图。")
		return false
	}
	if reason := ui.Untrack(c.addBlocked); reason != "" {
		c.s.warn(reason)
		return false
	}
	return true
}
