package app

import (
	"encoding/json"
	"net/url"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/settings"
)

func (s *Store) newSettings() *settings.Center {
	s.settingsNotices = kit.NewNotices()
	s.settingsNotices.Reveal = s.platform.RevealPath
	// 设置里的操作在设置窗口里提示。窗口关掉后才返回的结果改到主窗口提示，不能没有下文。
	notices := func() *kit.Notices {
		if s.SettingsOpen() {
			return s.settingsNotices
		}
		return s.notices
	}
	shell := s.shell
	shell.Tell = func(text string) { notices().Info(text) }
	shell.Fail = func(err error) { notices().Error(err.Error()) }
	shell.Saved = func(text, path string) { notices().Saved(text, path) }
	window := s.platform.Settings
	main := func(run func()) {
		if window.ShowMain != nil {
			window.ShowMain()
		}
		run()
	}
	return settings.New(shell, settings.Hooks{
		Shared: s.platform.Shared, Show: window.Show, Hide: window.Hide, Edited: window.Edited,
		OpenBrowser:  func() { main(func() { s.panels.OpenBrowser("") }) },
		ClearBrowser: func(id string) { s.panels.ClearBrowser(id) },
		Workspace: func() (desk.Workspace, bool) {
			w := s.workspace.Get()
			return w, w.Project.ID != "" && w.Project.ID == s.project.Get()
		},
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
		Version:             func() string { return s.version },
		OpenProject:         func() { main(s.OpenProject) },
		OpenSession:         func(ref desk.SessionRef) { main(func() { s.OpenSession(ref) }) },
		OpenSessionByID:     func(id string) { main(func() { s.openBinyLink("biny://session/?s=" + url.QueryEscape(id)) }) },
		OpenWorkspace:       func(workspace desk.Workspace) { main(func() { s.adoptWorkspace(workspace) }) },
		PersonalMainChanged: func(ref desk.SessionRef) { s.personalMain.Set(ref) },
		CapabilitiesChanged: func(_, project string) {
			if project == "" || project == s.project.Peek() {
				s.loadTools()
			}
		},
		QuickChatChanged: func(body json.RawMessage) { s.client.Emit("quickChatSettings", body) },
		OpenAtLogin:      s.platform.OpenAtLogin,
		SetOpenAtLogin:   s.platform.SetOpenAtLogin,
		Committed:        s.settingsCommitted,
	})
}

// OpenSettings 打开设置窗口。各处共用一个，快速对话里打开的也是它。
func (s *Store) OpenSettings(tab string) {
	if q := s.quick; q != nil {
		q.window.Hide()
		q.main.post(func() { q.main.OpenSettings(tab) })
		return
	}
	s.settings.Open(tab)
}

// SettingsView 是设置窗口的内容。
func (s *Store) SettingsView() {
	s.mountTheme()
	s.zoomShortcuts()
	s.settings.View()
	s.settingsNotices.View()
}

// 设置回执不包含完整的模型列表与运行状态，重读当前项目，保留当前会话和输入框。模型和回复偏好对所有项目生效，设置窗口停在别的项目时也要更新。
func (s *Store) settingsCommitted(body json.RawMessage, scope string, applied []string) {
	var snapshot struct {
		ChatParams struct{ Response json.RawMessage }
	}
	if err := json.Unmarshal(body, &snapshot); err != nil {
		s.fail(err)
		return
	}
	s.applyResponse(snapshot.ChatParams.Response)
	if scope == "preferences" || s.project.Peek() == "" {
		return
	}
	s.RefreshProject(s.project.Peek())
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
