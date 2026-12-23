package app

import (
	"encoding/json"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/settings"
)

func (s *Store) newSettings() *settings.Center {
	return settings.New(s.shell, settings.Hooks{
		Shared:       s.platform.Shared,
		OpenBrowser:  func() { s.panels.OpenBrowser("") },
		ClearBrowser: func(id string) { s.panels.ClearBrowser(id) },
		Workspace: func() (desk.Workspace, bool) {
			w := s.workspace.Get()
			return w, w.Project.ID != "" && w.Project.ID == s.project.Get()
		},
		SessionID:      s.session.Get,
		SessionRunning: func() bool { return s.state.Get().Busy || s.state.Get().Compacting },
		TasksRunning:   s.HasRunningTasks,
		Projects:       s.catalog.projects.Get,
		PersonalProjectID: func() string {
			for _, p := range s.catalog.projects.Get() {
				if p.Path != "" && p.Path == s.personalPath {
					return p.ID
				}
			}
			return s.personalMain.Get().ProjectID
		},
		Appearance: func() desk.Appearance {
			return desk.Appearance{Theme: s.theme.Get(), Font: desk.FontPreference{Family: firstOf(kit.FontFamily.Get(), "system"), Size: kit.FontSize.Get()}}
		},
		Version:     func() string { return s.version },
		OpenProject: s.OpenProject, OpenSession: s.OpenSession,
		OpenWorkspace:       func(workspace desk.Workspace) { s.adoptWorkspace(workspace) },
		PersonalMainChanged: func(ref desk.SessionRef) { s.personalMain.Set(ref) },
		CapabilitiesChanged: func(_, project string) {
			if project == "" || project == s.project.Peek() {
				s.loadTools()
			}
		},
		QuickChatChanged: func(body json.RawMessage) { s.client.Emit("quickChatSettings", body) },
		Committed:        s.settingsCommitted,
	})
}

func (s *Store) OpenSettings(tab string) {
	if q := s.quick; q != nil {
		q.raise(func() { q.main.OpenSettings(tab) })
		return
	}
	s.settings.Open(tab)
}

// 设置回执不包含完整的模型列表与运行状态，按项目重读，保留当前会话和输入框。
func (s *Store) settingsCommitted(body json.RawMessage, scope string, applied []string) {
	var snapshot struct {
		ProjectID  string
		ChatParams struct{ Response json.RawMessage }
	}
	if err := json.Unmarshal(body, &snapshot); err != nil {
		s.fail(err)
		return
	}
	if snapshot.ProjectID == "" || snapshot.ProjectID != s.project.Peek() {
		return
	}
	s.applyResponse(snapshot.ChatParams.Response)
	if scope == "preferences" {
		return
	}
	s.RefreshProject(snapshot.ProjectID)
	for _, field := range applied {
		if field == "skills" || field == "chatParams" {
			s.loadTools()
			break
		}
	}
}

func (s *Store) applyResponse(raw json.RawMessage) {
	var response struct {
		ShowTokenUsage, CollapseThinking, SingleDollarMath *bool
		OpenLinksInBrowser                                 bool
		Markdown                                           *bool
		ToolDetailExpansion                                string
		ShowEditDiffPreview                                *bool
		Streaming                                          *bool
	}
	if len(raw) > 0 && json.Unmarshal(raw, &response) != nil {
		return
	}
	s.browserLinks = response.OpenLinksInBrowser
	s.toolDetailExpansion.Set(firstOf(response.ToolDetailExpansion, "auto"))
	s.showEditDiffPreview.Set(response.ShowEditDiffPreview == nil || *response.ShowEditDiffPreview)
	s.showTokens.Set(response.ShowTokenUsage == nil || *response.ShowTokenUsage)
	s.collapseThinking.Set(response.CollapseThinking == nil || *response.CollapseThinking)
	s.dollarMath.Set(response.SingleDollarMath == nil || *response.SingleDollarMath)
	s.renderMarkdown.Set(response.Markdown == nil || *response.Markdown)
	s.streaming.Set(response.Streaming == nil || *response.Streaming)
}
