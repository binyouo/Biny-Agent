package app

import (
	"errors"
	"slices"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type recipeSlot struct {
	Key, Label string
	Filled     bool
}

type recipeNotice struct {
	ID, Title, Description, ExtractPrompt string
	Slots                                 []recipeSlot
	SessionID                             string
}

type skillExtractionState struct {
	SessionID, RunID, Stage, SkillName, SkillDescription string
	Updated                                              bool
}

func (s *Store) listenChatNotices() {
	s.client.On("recipeReady", func(value recipeNotice) {
		if value.SessionID == "" || value.SessionID != s.session.Peek() || value.ID == "" {
			return
		}
		notices := s.recipeNotices.Peek()
		for _, existing := range notices {
			if existing.ID == value.ID {
				return
			}
		}
		s.recipeNotices.Set(append(append([]recipeNotice{}, notices...), value))
	})
	s.client.On("memoryExtractionFailing", func(value struct{ Model, Error, StoodIn string }) {
		// 提取在回复结束后进行，和当前打开的是哪个会话无关。
		title := "记忆提取失败"
		if value.StoodIn != "" {
			title = "记忆工具模型用不了，这次改用了 " + value.StoodIn
		}
		reason := value.Error
		if value.Model != "" {
			reason = value.Model + "：" + reason
		}
		s.shell.Fail(errors.New(title + "。" + reason + "。可在「设置 → 记忆」里更换模型。"))
	})
	s.client.On("skillExtraction", func(value skillExtractionState) {
		if value.SessionID == "" || value.SessionID != s.session.Peek() {
			return
		}
		if value.Stage == "analyzing" {
			return
		}
		if value.Stage == "skipped" {
			if current := s.skillExtraction.Peek(); current != nil && current.SessionID == value.SessionID && current.RunID == value.RunID {
				s.skillExtraction.Set(nil)
			}
			return
		}
		s.skillExtraction.Set(&value)
	})
}

func (s *Store) setRecipeState(notice recipeNotice, state string) {
	project := s.project.Peek()
	if project == "" || notice.SessionID == "" {
		return
	}
	s.client.Run(s.fail, "recipeState", project, notice.SessionID, notice.ID, state)
}

func (s *Store) dismissRecipe(notice recipeNotice) {
	s.dropRecipe(notice.ID)
	s.setRecipeState(notice, "dismissed")
}

func (s *Store) extractRecipe(notice recipeNotice) {
	s.dropRecipe(notice.ID)
	s.setRecipeState(notice, "extracted")
	s.currentComposer().Prefill(notice.ExtractPrompt)
	s.tell("提取指令已填入输入框 — 确认后发送")
}

func (s *Store) dropRecipe(id string) {
	s.handledRecipes[id] = true
	notices := s.recipeNotices.Peek()
	next := make([]recipeNotice, 0, len(notices))
	for _, notice := range notices {
		if notice.ID != id {
			next = append(next, notice)
		}
	}
	s.recipeNotices.Set(next)
}

// restoreRecipes 取回会话里还没处理的提取建议。期间可能已收到同一条推送，按 ID 去重。
func (s *Store) restoreRecipes() {
	nav, here := s.nav, s.here()
	s.client.Invoke(func(saved []recipeNotice, err error) {
		if nav != s.nav || here != s.here() {
			return
		}
		if err != nil {
			s.fail(err)
			return
		}
		notices := slices.Clone(s.recipeNotices.Peek())
		for _, notice := range saved {
			if s.handledRecipes[notice.ID] || slices.ContainsFunc(notices, func(existing recipeNotice) bool { return existing.ID == notice.ID }) {
				continue
			}
			notice.SessionID = here.SessionID
			notices = append(notices, notice)
		}
		s.recipeNotices.Set(notices)
	}, "recipeSuggestions", here.ProjectID, here.SessionID)
}

func (s *Store) chatNotices() {
	s.recipeBanner()
	s.projects.banner()
	s.skillExtractionCard()
}

// noticeCard 是输入区上方提示共用的外框。
func noticeCard(content func()) ui.Element {
	return ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(12), st.Padding(10, 12), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), kit.FadeRise(kit.Base, 4)).Children(content)
}

func (s *Store) recipeBanner() {
	ui.Show(func() bool { return len(s.recipeNotices.Get()) > 0 }, func() {
		ui.Dynamic(func() {
			notices := s.recipeNotices.Get()
			ui.Column().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
				for _, item := range notices {
					item := item
					noticeCard(func() {
						ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(3)).Children(func() {
							ui.Text("「"+item.Title+"」— 这些材料现在可以提取成一个可重复任务").Style(kit.Font(12), st.FontWeight(st.Semibold), st.SingleLine(true))
							if item.Description != "" {
								ui.Text(item.Description).Style(kit.Font(11), st.TextColor(kit.Secondary), st.MaxLines(2))
							}
							if len(item.Slots) > 0 {
								var slots []string
								for _, slot := range item.Slots {
									mark := "○"
									if slot.Filled {
										mark = "●"
									}
									slots = append(slots, mark+" "+slot.Label)
								}
								ui.Text(strings.Join(slots, "  ")).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.SingleLine(true))
							}
						})
						kit.Button("提取", func() { s.extractRecipe(item) })
						kit.FilledIconButton("close", 24, 14, "忽略此提示", func() { s.dismissRecipe(item) })
					})
				}
			})
		})
	})
}

func skillExtractionLabel(state skillExtractionState) string {
	switch state.Stage {
	case "extracting":
		return "正在提取技能…"
	case "saving":
		return "正在保存技能…"
	case "done":
		if state.Updated {
			return "已更新技能"
		}
		return "已提取新技能"
	case "failed":
		return "技能提取失败"
	}
	return "技能提取"
}

func (s *Store) skillExtractionCard() {
	ui.Show(func() bool { return s.skillExtraction.Get() != nil }, func() {
		ui.Dynamic(func() {
			state := s.skillExtraction.Get()
			if state == nil {
				return
			}
			running := state.Stage != "done" && state.Stage != "failed"
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(10), st.Padding(10, 12), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), kit.FadeRise(kit.Base, 4)).Children(func() {
				if running {
					kit.Orb(kit.OrbShaping, 16)
				} else {
					icon := "wand"
					if state.Stage == "failed" {
						icon = "info"
					}
					kit.Icon(icon, 15).Style(st.NoShrink(true), st.TextColor(kit.Secondary))
				}
				ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(2)).Children(func() {
					ui.Text(skillExtractionLabel(*state)).Style(kit.Font(12), st.FontWeight(st.Medium))
					if state.SkillName != "" {
						description := state.SkillName
						if state.SkillDescription != "" {
							description += " — " + state.SkillDescription
						}
						ui.Text(description).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.SingleLine(true))
					}
				})
				ui.Show(func() bool { return !running }, func() {
					kit.FilledIconButton("close", 24, 14, "关闭技能提取提示", func() { s.skillExtraction.Set(nil) })
				})
			})
		})
	})
}
