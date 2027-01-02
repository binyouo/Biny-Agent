package app

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"strconv"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type pendingApproval struct {
	ProjectID, ProjectName, SessionID, Title string
}

func (s *Store) isPersonalViewing() bool {
	if s.viewingMain() {
		return true
	}
	workspace := s.workspace.Get()
	return s.personalPath != "" && workspace.Project.Path == s.personalPath
}

func (s *Store) pendingApprovalItems() []pendingApproval {
	if !s.isPersonalViewing() {
		return nil
	}
	here := desk.SessionRef{ProjectID: s.project.Get(), SessionID: s.session.Get()}
	// 主对话里能直接批准的后台运行已经列在输入框上方，不再重复提示。
	listed := map[desk.SessionRef]bool{}
	if p := s.personal.Get(); p != nil {
		for _, item := range p.approvals() {
			listed[desk.SessionRef{ProjectID: item.ProjectID, SessionID: item.SessionID}] = true
		}
	}
	var items []pendingApproval
	for _, session := range s.catalog.sessions.Get() {
		if session.Status != "waiting_permission" || (session.ProjectID == here.ProjectID && session.ID == here.SessionID) || listed[session.Ref()] {
			continue
		}
		project, _ := s.catalog.project(session.ProjectID)
		items = append(items, pendingApproval{ProjectID: session.ProjectID, ProjectName: project.Name, SessionID: session.ID, Title: session.Title})
	}
	return items
}

// pendingApprovalsBanner 在个人助手里汇总其他项目中等待授权的会话。
func (s *Store) pendingApprovalsBanner() {
	ui.Dynamic(func() {
		items := s.pendingApprovalItems()
		if len(items) == 0 {
			return
		}
		ui.Column().Role(ui.RoleStatus).Label("等待授权的会话").Style(st.Width(st.Fill), st.Gap(4), st.Padding(8, 12), st.Radius(10), st.Background(kit.AmberBg), st.BorderWidth(1), st.BorderColor(kit.Amber)).Children(func() {
			ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
				kit.Icon("lock", 13).Style(st.TextColor(kit.Amber))
				ui.Text(func() string { return strconv.Itoa(len(items)) + " 个会话在等你授权" }).Style(kit.Font(12), st.FontWeight(st.Medium), st.TextColor(kit.Amber))
			})
			ui.Row().Style(st.Wrap(true), st.Gap(6)).Children(func() {
				for _, item := range items {
					item := item
					ui.ButtonBase().Label(item.Title+" · "+item.ProjectName).FocusRing(false).OnClick(func() {
						s.OpenSession(desk.SessionRef{ProjectID: item.ProjectID, SessionID: item.SessionID})
					}).Style(st.Padding(4, 8), st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), kit.Font(11), st.Hover(st.Background(kit.Hover)), kit.FocusRing).Children(func() {
						ui.Text(item.Title).Style(st.SingleLine(true), st.MaxWidth(200))
						ui.Text(item.ProjectName).Style(st.TextColor(kit.Tertiary), st.SingleLine(true), st.MaxWidth(120))
					})
				}
			})
		})
	})
}
