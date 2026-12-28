package app

import (
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// approvalForm 是一张审批卡片的输入。按 requestId 保存，切走再回来、重连后都还在。
type approvalForm struct {
	project, session string
	reasoning        *ui.Signal[bool]
	reason           *ui.Signal[string]
	confirm          *ui.Signal[string]
	// submitting 在成功后保持为真，直到时间线把卡片换成已处理，避免重复提交。
	submitting *ui.Signal[bool]
	err        *ui.Signal[string]
	// settled 在后台收下决定后调用；不在时间线里的卡片据此换成下一件。
	settled func()
}

func (s *Store) approvalForm(requestID string) *approvalForm {
	form := s.approvals[requestID]
	if form == nil {
		form = &approvalForm{
			project: s.project.Peek(), session: s.session.Peek(), reasoning: ui.NewSignal(false), reason: ui.NewSignal(""),
			confirm: ui.NewSignal(""), submitting: ui.NewSignal(false), err: ui.NewSignal(""),
		}
		s.approvals[requestID] = form
	}
	return form
}

func confirmedYes(raw string) bool {
	return strings.EqualFold(strings.Join(strings.Fields(raw), " "), "yes")
}

// Resolve 提交审批决定。重复点击只提交一次，失败后可以重试。
func (s *Store) Resolve(permission Permission, decision string) {
	form := s.approvalForm(permission.RequestID)
	if form.submitting.Peek() {
		return
	}
	if permission.RequireFullYes && decision != "deny" && !confirmedYes(form.confirm.Peek()) {
		form.err.Set("请先输入 yes 确认。")
		return
	}
	in := params{"projectId": form.project, "sessionId": form.session, "requestId": permission.RequestID, "decision": decision}
	if reason := strings.TrimSpace(form.reason.Peek()); decision == "deny" && reason != "" {
		in["message"] = reason
	}
	if permission.RequireFullYes && decision != "deny" {
		in["confirmation"] = "yes"
	}
	form.submitting.Set(true)
	form.err.Set("")
	s.call("permission.resolve", in, nil, func(err error) {
		if err != nil {
			form.submitting.Set(false)
			form.err.Set(err.Error())
			return
		}
		if form.settled != nil {
			form.settled()
		}
	})
}

var cardStyle = st.Of(
	st.Gap(10), st.Padding(12, 14), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), st.Width(st.Fill),
	kit.Lift, kit.Unfold,
)

func (v *timelineView) permission(row *Row) {
	s := v.s
	ui.DynamicOn(func() string {
		p := row.data.Get().Permission
		if p == nil {
			return ""
		}
		if p.Resolved {
			return "resolved"
		}
		return p.RequestID
	}, func(state string) {
		if state == "" {
			return
		}
		permission := *row.data.Peek().Permission
		if state == "resolved" {
			s.resolvedPermission(permission)
			return
		}
		s.pendingPermission(permission)
	})
}

var resolvedLabels = map[string]string{"allow_always": "已在本会话允许", "allow_once": "已允许一次", "deny_with_reason": "已拒绝并说明理由"}

func (s *Store) resolvedPermission(permission Permission) {
	delete(s.approvals, permission.RequestID)
	label, svg, color := "已允许", "check", kit.Green
	if !permission.Approved {
		label, svg, color = "已拒绝", "ban", kit.Red
	}
	label = firstOf(resolvedLabels[permission.Action], label)
	ui.Row().Style(st.Align(st.Center), st.Gap(6), st.MinHeight(24), st.Padding(2, 0), st.TextColor(kit.Tertiary), kit.Unfold).Children(func() {
		kit.Icon(svg, 13).Style(st.TextColor(color))
		ui.Text(label).Style(kit.Font(12), st.NoWrap(true), st.NoShrink(true))
		target := firstOf(permission.Command, permission.Path, permission.Title)
		ui.Text(target).Style(kit.Font(12), kit.Mono, st.SingleLine(true), st.MinWidth(0))
		if permission.Message != "" && !permission.Approved {
			ui.Text("理由："+permission.Message).Style(kit.Font(12), st.SingleLine(true), st.MinWidth(0))
		}
	})
}

func firstOf(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func (s *Store) pendingPermission(permission Permission) {
	ui.Column().Role(ui.RoleGroup).Label("等待确认："+permission.Title).Style(cardStyle, st.Margin(4, 0, 8, 0)).Children(func() { s.permissionBody(permission, false) })
}

// permissionBody 是审批卡片的内容；keys 为真时在按钮上写明数字键：1 允许一次，2 拒绝。
func (s *Store) permissionBody(permission Permission, keys bool) {
	form := s.approvalForm(permission.RequestID)
	allowKey, denyKey := 0, 0
	if keys {
		allowKey, denyKey = 1, 2
	}
	ui.Column().Style(st.Width(st.Fill), st.Gap(10)).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(10)).Children(func() {
			ui.Box().Style(st.Size(30), st.Radius(8), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Background(kit.AmberBg), st.TextColor(kit.Amber)).Children(func() { kit.Icon("shield", 15) })
			ui.Column().Style(kit.Grow, st.Gap(1)).Children(func() {
				ui.Text("Biny 想要").Style(kit.Font(11), st.LineHeight(1.35), st.TextColor(kit.Tertiary))
				ui.Text(permission.Title).Style(kit.Font(13), st.LineHeight(1.4), st.FontWeight(st.Semibold), st.MinWidth(0))
			})
			ui.Text(permission.Tool).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.NoWrap(true), st.AlignSelf(st.Start))
		})
		if permission.Critical {
			ui.Text("高风险操作，请核对以下内容。").Style(kit.Font(12), st.TextColor(kit.Red))
		}
		if permission.Preview != "" {
			s.toolCodeBlock(toolCodeOpts{GroupLabel: "预览", CopyLabel: "复制预览", Text: permission.Preview, Target: permission.Path, MaxHeight: 250})
		} else if permission.Command != "" {
			s.toolCodeBlock(toolCodeOpts{GroupLabel: "命令", CopyLabel: "复制命令", Text: permission.Command, Language: "bash", MaxHeight: 180})
		} else if permission.Path != "" {
			ui.Text(permission.Path).Selectable().Style(kit.Font(12), kit.Mono, st.TextColor(kit.Secondary))
		} else if permission.Details != "" {
			ui.Text(permission.Details).Selectable().Style(kit.Font(12), st.TextColor(kit.Secondary), st.MaxLines(12))
		}
		if permission.Diff != "" {
			s.codeBlock(permission.Diff, true, permission.Path, 260)
		}
		if permission.Reason != "" {
			ui.Text(permission.Reason).Style(kit.Font(12), st.TextColor(kit.Secondary))
		}
		if permission.RequireFullYes {
			ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
				ui.Text("输入 yes 确认此操作").Style(kit.Font(12))
				confirm := ui.TextInput(form.confirm).OnSubmit(func() {
					if confirmedYes(form.confirm.Peek()) {
						s.Resolve(permission, "once")
					}
				})
				confirm.Label("输入 yes 确认此操作").Style(st.Width(90))
			})
		}
		if permission.CanRemember && permission.RememberScope != "" {
			ui.Text("本会话允许的范围："+permission.RememberScope).Style(kit.Font(11), st.TextColor(kit.Tertiary))
		} else if !permission.CanRemember {
			ui.Text("此操作按设置需要逐次确认。").Style(kit.Font(11), st.TextColor(kit.Tertiary))
		}
		kit.Reveal(form.reasoning.Get, func() {
			area := ui.TextArea(form.reason).Lines(2, 5).MaxLength(500).Placeholder("告诉 Biny 为什么拒绝，或应该怎么做")
			area.Label("拒绝理由").Style(st.Width(st.Fill), st.MinHeight(0)).AutoFocus().OnKey(func(e ui.KeyEvent) bool {
				switch {
				case e.Key == ui.KeyEscape:
					form.reasoning.Set(false)
					return true
				case e.Key == ui.KeyEnter && e.Mods == 0 && !area.Composing():
					if strings.TrimSpace(form.reason.Peek()) != "" {
						s.Resolve(permission, "deny")
					}
					return true
				}
				return false
			})
		})
		ui.Show(func() bool { return form.err.Get() != "" }, func() {
			ui.Text(form.err).Role(ui.RoleAlert).Style(kit.Font(12), st.TextColor(kit.Red))
		})
		allowDisabled := func() bool {
			return form.submitting.Get() || permission.RequireFullYes && !confirmedYes(form.confirm.Get())
		}
		ui.Row().Style(st.Width(st.Fill), st.Wrap(true), st.Gap(8), st.Justify(st.End), st.Align(st.Center)).Children(func() {
			ui.Show(form.reasoning, func() {
				ui.Spacer()
			}, func() {
				kit.Button("拒绝并说明理由", func() { form.reasoning.Set(true) }).Disabled(form.submitting).Style(kit.GhostLook, st.MarginLeft(-12))
				ui.Spacer()
			})
			ui.Show(form.submitting, func() {
				kit.Ring(13, 1.5, kit.Tertiary, kit.Border, 750*time.Millisecond)
				ui.Text("正在提交…").Style(kit.Font(12), st.TextColor(kit.Tertiary))
			})
			ui.Show(form.reasoning, func() {
				kit.Button("取消", func() { form.reasoning.Set(false) }).Disabled(form.submitting)
				kit.PrimaryButton("提交拒绝理由", func() { s.Resolve(permission, "deny") }).
					Disabled(func() bool { return form.submitting.Get() || strings.TrimSpace(form.reason.Get()) == "" })
			}, func() {
				kit.KeyButton("拒绝", denyKey, false, func() { s.Resolve(permission, "deny") }).Disabled(form.submitting)
				if permission.CanRemember {
					kit.Button("本会话允许", func() { s.Resolve(permission, "always") }).Tooltip(permission.RememberScope).Disabled(allowDisabled)
				}
				kit.KeyButton("允许一次", allowKey, true, func() { s.Resolve(permission, "once") }).Disabled(allowDisabled)
			})
		})
	})
}

// questionForm 是一张提问卡片的答案，按会话、runId、toolCallId 保存。
type questionForm struct {
	project, session string
	selected         map[string]*ui.Set[string]
	text             map[string]*ui.Signal[string]
	submitting       *ui.Signal[bool]
	err              *ui.Signal[string]
	settled          func()
}

func (s *Store) questionForm(at desk.SessionRef, question Question) *questionForm {
	key := strings.Join([]string{at.SessionID, question.RunID, question.ToolCallID}, "|")
	form := s.forms[key]
	if form == nil {
		form = &questionForm{
			project: at.ProjectID, session: at.SessionID, selected: map[string]*ui.Set[string]{}, text: map[string]*ui.Signal[string]{},
			submitting: ui.NewSignal(false), err: ui.NewSignal(""),
		}
		for _, item := range question.Questions {
			form.selected[item.ID], form.text[item.ID] = ui.NewSet[string](), ui.NewSignal("")
		}
		s.forms[key] = form
	}
	return form
}

func (f *questionForm) complete(question Question) bool {
	for _, item := range question.Questions {
		if f.selected[item.ID].Len() == 0 && strings.TrimSpace(f.text[item.ID].Get()) == "" {
			return false
		}
	}
	return true
}

func (f *questionForm) choose(item QuestionItem, label string) {
	set := f.selected[item.ID]
	chosen := set.PeekHas(label)
	if !item.MultiSelect {
		set.Clear()
		f.text[item.ID].Set("")
	}
	if chosen {
		set.Delete(label)
	} else {
		set.Add(label)
	}
}

// Answer 提交回答；skip 为真时跳过。失败后保留已填内容。
func (s *Store) Answer(at desk.SessionRef, question Question, skip bool) {
	form := s.questionForm(at, question)
	if form.submitting.Peek() {
		return
	}
	response := params{"status": "skipped"}
	if !skip {
		answers := make([]Answer, 0, len(question.Questions))
		for _, item := range question.Questions {
			answer := Answer{ID: item.ID, Selected: []string{}, Text: strings.TrimSpace(form.text[item.ID].Peek())}
			for _, option := range item.Options {
				if form.selected[item.ID].PeekHas(option.Label) {
					answer.Selected = append(answer.Selected, option.Label)
				}
			}
			answers = append(answers, answer)
		}
		response = params{"status": "answered", "answers": answers}
	}
	form.submitting.Set(true)
	form.err.Set("")
	in := params{"projectId": form.project, "sessionId": form.session, "runId": question.RunID, "toolCallId": question.ToolCallID, "response": response}
	s.call("question.answer", in, nil, func(err error) {
		if err != nil {
			form.submitting.Set(false)
			form.err.Set(err.Error())
			return
		}
		if form.settled != nil {
			form.settled()
		}
	})
}

func (v *timelineView) question(row *Row) {
	s := v.s
	ui.DynamicOn(func() string {
		q := row.data.Get().Question
		if q == nil {
			return ""
		}
		// runId 在重连后才补齐时需要重建卡片，旧值不能用来提交。
		return q.State + "|" + q.RunID
	}, func(state string) {
		if state == "" {
			return
		}
		question := *row.data.Peek().Question
		if question.State == "pending" {
			s.pendingQuestion(question)
			return
		}
		s.settledQuestion(question)
	})
}

var questionStates = map[string]string{"answered": "已回答", "skipped": "已跳过", "waiting_permission": "等待确认", "pending": "等待你的回答", "ended": "提问已结束", "invalid": "提问内容无法显示"}

func (s *Store) settledQuestion(question Question) {
	ui.Column().Role(ui.RoleGroup).Label(questionStates[question.State]).Style(cardStyle, st.Gap(8), st.Margin(4, 0)).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(6), st.TextColor(kit.Tertiary)).Children(func() {
			kit.Icon("help", 14)
			ui.Text(questionStates[question.State]).Style(kit.Font(12))
		})
		for _, item := range question.Questions {
			ui.Text(item.Question).Selectable().Style(st.FontWeight(st.Medium))
			for _, answer := range question.Answers {
				if answer.ID != item.ID {
					continue
				}
				parts := slices.Clone(answer.Selected)
				if answer.Text != "" {
					parts = append(parts, answer.Text)
				}
				ui.Text(strings.Join(parts, "；")).Selectable().Style(st.TextColor(kit.Secondary))
			}
		}
		if question.Error != "" && question.State != "answered" && question.State != "skipped" {
			ui.Text(question.Error).Style(kit.Font(12), st.TextColor(kit.Red))
		}
	})
}

func (s *Store) pendingQuestion(question Question) {
	ui.Column().Role(ui.RoleGroup).Label("等待你的回答").Style(cardStyle, st.Gap(12), st.Margin(4, 0)).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
			kit.Icon("help", 16).Style(st.TextColor(kit.Secondary))
			ui.Text("等待你的回答").Style(st.FontWeight(st.Semibold))
		})
		s.questionBody(s.here(), question, false)
	})
}

// singleChoice 表示点一个选项就能答完。
func (q Question) singleChoice() bool {
	return len(q.Questions) == 1 && !q.Questions[0].MultiSelect && len(q.Questions[0].Options) > 0
}

// questionBody 是提问卡片的内容。quick 用在一次只看一件的地方：单选题点一下就提交，选项上写明数字键。
func (s *Store) questionBody(at desk.SessionRef, question Question, quick bool) {
	form := s.questionForm(at, question)
	quick = quick && question.singleChoice()
	ui.Column().Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
		for _, item := range question.Questions {
			ui.Column().Style(st.Gap(6)).Children(func() {
				ui.Text(item.Question).Selectable().Style(st.FontWeight(st.Medium))
				for i, option := range item.Options {
					if quick {
						s.questionOption(form, item, option, i+1, func() { s.answerWith(at, question, i) })
					} else {
						s.questionOption(form, item, option, 0, func() { form.choose(item, option.Label) })
					}
				}
				hint := "你的回答"
				if len(item.Options) > 0 {
					hint = "其他答案"
					if item.MultiSelect {
						hint = "补充或填写其他答案"
					}
				}
				ui.TextArea(form.text[item.ID]).Lines(1, 5).MaxLength(4000).Placeholder(hint).Label(hint).OnChange(func() {
					if !item.MultiSelect && form.text[item.ID].Peek() != "" {
						form.selected[item.ID].Clear()
					}
				}).Style(st.Width(st.Fill), st.MinHeight(0))
			})
		}
		ui.Show(func() bool { return form.err.Get() != "" }, func() {
			ui.Text(form.err).Role(ui.RoleAlert).Style(kit.Font(12), st.TextColor(kit.Red))
		})
		ui.Row().Style(st.Justify(st.End), st.Align(st.Center), st.Gap(8)).Children(func() {
			ui.Show(form.submitting, func() { kit.Ring(13, 1.5, kit.Tertiary, kit.Border, 750*time.Millisecond) })
			kit.Button("跳过", func() { s.Answer(at, question, true) }).Disabled(form.submitting)
			kit.PrimaryButton("提交回答", func() { s.Answer(at, question, false) }).Disabled(func() bool { return form.submitting.Get() || !form.complete(question) })
		})
	})
}

// answerWith 选中唯一一道单选题的第 i 项并提交。
func (s *Store) answerWith(at desk.SessionRef, question Question, i int) {
	item, form := question.Questions[0], s.questionForm(at, question)
	if form.submitting.Peek() || i >= len(item.Options) {
		return
	}
	if !form.selected[item.ID].PeekHas(item.Options[i].Label) {
		form.choose(item, item.Options[i].Label)
	}
	s.Answer(at, question, false)
}

func (s *Store) questionOption(form *questionForm, item QuestionItem, option QuestionOption, key int, choose func()) {
	chosen := func() bool { return form.selected[item.ID].Has(option.Label) }
	role := ui.RoleRadio
	if item.MultiSelect {
		role = ui.RoleCheckBox
	}
	ui.ButtonBase().Role(role).Checked(chosen).Label(option.Label).Disabled(form.submitting).
		Style(st.Direction(st.Horizontal), st.Align(st.Start), st.Gap(8), st.Padding(8, 10), st.Radius(9), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Width(st.Fill),
			st.Hover(st.Background(kit.Soft), st.BorderColor(kit.Border)), st.When(chosen, st.BorderColor(kit.Primary), st.Background(kit.Soft)),
			st.Pressed(st.Scale(0.99)), kit.FocusRing, kit.Interactive(kit.Quick)).
		OnClick(choose).Children(func() {
		ui.Box().Style(st.Size(14), st.NoShrink(true), st.MarginTop(2), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Primary)).Children(func() {
			ui.Show(chosen, func() { kit.Icon("check", 14) }, func() {
				ui.Box().Style(st.Size(12), st.Radius(6), st.BorderWidth(1), st.BorderColor(kit.BorderStrong))
			})
		})
		ui.Column().Style(st.Grow(1), st.MinWidth(0), st.Gap(1)).Children(func() {
			ui.Text(option.Label)
			if option.Description != "" {
				ui.Text(option.Description).Style(kit.Font(12), st.TextColor(kit.Tertiary))
			}
		})
		if key > 0 {
			kit.KeyNumber(key)
		}
	})
}
