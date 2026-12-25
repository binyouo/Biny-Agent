package app

import (
	"slices"
	"strconv"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type briefThread struct{ SessionID, ProjectID, Title string }

// projectSuggestion 是后台整理会话后给出的项目草稿：新建一个项目，或归入已有项目。
type projectSuggestion struct {
	ID, Kind, Status, Name, Brief, Focus, Reason, Location string
	Threads                                                []briefThread
}

func (p projectSuggestion) links() bool { return p.Kind == "link" }

type briefSnapshot struct {
	Briefs []struct {
		SessionID string
		Brief     struct {
			Topic       string
			Conclusions []string
		}
	}
	Suggestions []projectSuggestion
	Projects    []struct{ ProjectID string }
}

func (b briefSnapshot) suggestion(id string) (projectSuggestion, bool) {
	index := slices.IndexFunc(b.Suggestions, func(p projectSuggestion) bool { return p.ID == id })
	if index < 0 {
		return projectSuggestion{}, false
	}
	return b.Suggestions[index], true
}

func (b briefSnapshot) topic(sessionID string) string {
	for _, brief := range b.Briefs {
		if brief.SessionID == sessionID {
			return brief.Brief.Topic
		}
	}
	return ""
}

func (b briefSnapshot) conclusions(keep func(string) bool) []string {
	var all []string
	for _, brief := range b.Briefs {
		if !keep(brief.SessionID) {
			continue
		}
		for _, text := range brief.Brief.Conclusions {
			if !slices.Contains(all, text) {
				all = append(all, text)
			}
		}
	}
	return all[:min(len(all), 12)]
}

type projectSuggestions struct {
	s        *Store
	snapshot *ui.Signal[briefSnapshot]
	// draft 是正在查看的草稿 ID，open 控制弹窗。
	open       *ui.Signal[bool]
	draft      string
	busy       *ui.Signal[bool]
	failure    *ui.Signal[string]
	generation int
}

func newProjectSuggestions(s *Store) *projectSuggestions {
	p := &projectSuggestions{s: s, snapshot: ui.NewSignalFunc(briefSnapshot{}, nil), open: ui.NewSignal(false), busy: ui.NewSignal(false), failure: ui.NewSignal("")}
	s.client.On("threadBriefChanged", func(struct{}) { p.load() })
	return p
}

// load 在后台刷新。简报只是附加提示，读取失败时保留上一份，不打断对话。
func (p *projectSuggestions) load() { p.request(params{"action": "overview"}, nil) }

func (p *projectSuggestions) request(in params, done func(briefSnapshot, error)) {
	p.generation++
	generation := p.generation
	p.s.client.Invoke(func(next briefSnapshot, err error) {
		if err == nil && generation == p.generation {
			p.snapshot.Set(next)
			for _, project := range next.Projects {
				if _, known := p.s.catalog.project(project.ProjectID); !known {
					p.s.RefreshProject(project.ProjectID)
				}
			}
		}
		if done != nil {
			done(next, err)
		}
	}, "threadBriefRequest", in)
}

// run 执行一次修改，期间禁用全部操作，失败留在原处显示。
func (p *projectSuggestions) run(in params, done func(briefSnapshot)) {
	p.busy.Set(true)
	p.failure.Set("")
	p.request(in, func(next briefSnapshot, err error) {
		p.busy.Set(false)
		if err != nil {
			p.failure.Set(err.Error())
			return
		}
		if done != nil {
			done(next)
		}
	})
}

// current 是与当前会话有关的第一条建议。
func (p *projectSuggestions) current() (projectSuggestion, bool) {
	session := p.s.session.Get()
	for _, item := range p.snapshot.Get().Suggestions {
		if item.Status == "open" && session != "" && slices.ContainsFunc(item.Threads, func(thread briefThread) bool { return thread.SessionID == session }) {
			return item, true
		}
	}
	return projectSuggestion{}, false
}

func (p *projectSuggestions) banner() {
	ui.Dynamic(func() {
		item, ok := p.current()
		if !ok {
			return
		}
		title := "你有几段对话看起来是同一件事"
		if item.links() {
			title = "这段对话像是你已有项目的一部分"
		}
		noticeCard(func() {
			kit.Icon("folder", 16).Style(st.NoShrink(true), st.TextColor(kit.Secondary))
			ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(3)).Children(func() {
				ui.Text(title).Style(kit.Font(12), st.FontWeight(st.Semibold), st.SingleLine(true))
				ui.Text(item.Reason).Style(kit.Font(11), st.TextColor(kit.Secondary), st.MaxLines(2))
				ui.Show(func() bool { return !p.open.Get() }, func() { kit.ErrorText(p.failure) })
			})
			kit.Button("看看草稿", func() {
				p.draft = item.ID
				p.failure.Set("")
				p.open.Set(true)
			}).Disabled(p.busy)
			kit.FilledIconButton("close", 24, 14, "先不处理", func() { p.run(params{"action": "dismiss", "id": item.ID}, nil) }).Disabled(p.busy)
		}).Label("项目建议")
	})
}

func (p *projectSuggestions) dialog() {
	kit.Dialog(p.open, 560, "项目草稿", p.busy.Get, func() {
		draft, ok := ui.Untrack(p.snapshot.Get).suggestion(p.draft)
		if !ok {
			return
		}
		p.editor(draft)
	})
}

func (p *projectSuggestions) editor(draft projectSuggestion) {
	name, brief, focus, feedback := ui.NewSignal(draft.Name), ui.NewSignal(draft.Brief), ui.NewSignal(draft.Focus), ui.NewSignal("")
	location, reason := ui.NewSignal(draft.Location), ui.NewSignal(draft.Reason)
	threads, dropped := ui.NewSignalFunc(draft.Threads, slices.Equal), ui.NewSet[string]()
	link, id := draft.links(), draft.ID
	kept := func() []string {
		var ids []string
		for _, thread := range threads.Get() {
			if !dropped.Has(thread.SessionID) {
				ids = append(ids, thread.SessionID)
			}
		}
		return ids
	}
	trimmed := func(value *ui.Signal[string]) string { return strings.TrimSpace(value.Get()) }
	incomplete := func() bool {
		return p.busy.Get() || len(kept()) == 0 || trimmed(name) == "" || trimmed(brief) == ""
	}
	dismiss := func() {
		if !p.busy.Peek() {
			p.open.Set(false)
		}
	}
	// 重写和接受都以界面上的草稿为准，先保存再执行。
	revise := func(then func()) {
		p.run(params{"action": "revise", "id": id, "name": trimmed(name), "brief": trimmed(brief), "focus": trimmed(focus), "sessionIds": kept()}, func(briefSnapshot) { then() })
	}
	rewrite := func() {
		text := strings.TrimSpace(feedback.Peek())
		if text == "" || ui.Untrack(incomplete) {
			return
		}
		revise(func() {
			p.run(params{"action": "rewrite", "id": id, "feedback": text}, func(next briefSnapshot) {
				revised, ok := next.suggestion(id)
				if !ok {
					p.open.Set(false)
					return
				}
				name.Set(revised.Name)
				brief.Set(revised.Brief)
				focus.Set(revised.Focus)
				reason.Set(revised.Reason)
				location.Set(revised.Location)
				threads.Set(revised.Threads)
				dropped.Clear()
				feedback.Set("")
			})
		})
	}
	title := "把这几段对话变成一个项目？"
	accept := "创建项目"
	if link {
		title, accept = "把这段对话归到某个项目？", "归入项目"
	}
	kit.Header(title, dismiss)
	ui.ScrollView().Style(st.MaxHeight(520), st.Shrink(1)).Children(func() {
		ui.Column().Style(st.Padding(16), st.Gap(14)).Children(func() {
			ui.Text(func() string { return firstOf(reason.Get(), "这几段对话一直在绕同一件事。") }).Style(kit.Font(12), st.TextColor(kit.Secondary))
			if !link {
				labelled("项目名", func() { kit.Field(name, "项目名", "").MaxLength(120).Disabled(p.busy) })
			}
			labelled("Biny 对这件事的理解", func() {
				draftArea(brief, "Biny 对这件事的理解", 2000, 3).Disabled(func() bool { return link || p.busy.Get() })
			})
			if !link {
				labelled("目前进展", func() { draftArea(focus, "目前进展", 500, 2).Disabled(p.busy) })
			}
			p.threadList(threads, dropped, kept)
			ui.Dynamic(func() {
				ids := kept()
				texts := p.snapshot.Get().conclusions(func(session string) bool { return slices.Contains(ids, session) })
				if len(texts) == 0 {
					return
				}
				labelled("已有结论", func() {
					for _, text := range texts {
						ui.Text("· " + text).Style(st.TextColor(kit.Secondary))
					}
				})
			})
			labelled("保存位置", func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
					ui.Text(func() string {
						if link {
							return firstOf(location.Get(), "已有项目目录")
						}
						return firstOf(location.Get(), "创建时选择")
					}).Style(kit.Grow, st.MinWidth(0), st.SingleLine(true), st.TextColor(kit.Secondary))
					if !link {
						kit.Button("选择…", func() {
							p.run(params{"action": "choose-location", "id": id}, func(next briefSnapshot) {
								if chosen, ok := next.suggestion(id); ok {
									location.Set(chosen.Location)
								}
							})
						}).Label("选择保存位置").Disabled(p.busy)
					}
				})
			})
			hintText("只是把这些对话关联到项目，不会移动或复制任何文件。")
			labelled("哪里理解偏了？直接告诉 Biny，它会重写这张卡片。", func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
					kit.Field(feedback, "修改意见", "例如：这两段不是同一件事").MaxLength(4000).OnSubmit(rewrite).Style(kit.Grow, st.MinWidth(0)).Disabled(p.busy)
					kit.Button("重写", rewrite).Disabled(func() bool { return trimmed(feedback) == "" || incomplete() })
				})
			})
		})
	})
	ui.Column().Style(st.Padding(12, 16), st.Gap(8), st.NoShrink(true), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Border)).Children(func() {
		kit.ErrorText(p.failure)
		kit.Actions(func() {
			kit.GhostButton("先不处理", func() {
				p.run(params{"action": "dismiss", "id": id}, func(briefSnapshot) { p.open.Set(false) })
			}).Disabled(p.busy)
			kit.PrimaryButton(accept, func() {
				revise(func() {
					// 没有选位置又取消了系统面板时，草稿仍在，弹窗保持打开。
					p.run(params{"action": "accept", "id": id}, func(next briefSnapshot) {
						if _, still := next.suggestion(id); !still {
							p.open.Set(false)
						}
					})
				})
			}).Disabled(incomplete).Busy(p.busy)
		})
	})
}

func (p *projectSuggestions) threadList(threads *ui.Signal[[]briefThread], dropped *ui.Set[string], kept func() []string) {
	ui.Column().Style(st.Gap(7), kit.Font(12)).Children(func() {
		ui.Text(func() string { return "包含的对话（" + strconv.Itoa(len(kept())) + "）" })
		ui.Dynamic(func() {
			list := threads.Get()
			ui.Column().Style(st.Gap(4)).Children(func() {
				for _, thread := range list {
					out := func() bool { return dropped.Has(thread.SessionID) }
					ui.Row().Style(st.Align(st.Center), st.Gap(8), st.Padding(6, 6, 6, 10), st.Radius(8), st.Background(kit.Surface)).Children(func() {
						ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(2), st.When(out, st.Opacity(0.45))).Children(func() {
							ui.Text(thread.Title).Style(st.SingleLine(true))
							ui.Show(func() bool { return p.snapshot.Get().topic(thread.SessionID) != "" }, func() {
								ui.Text(func() string { return p.snapshot.Get().topic(thread.SessionID) }).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.SingleLine(true))
							})
						})
						ui.DynamicOn(out, func(removed bool) {
							label := "不是这件事"
							if removed {
								label = "放回来"
							}
							kit.GhostButton(label, func() {
								if removed {
									dropped.Delete(thread.SessionID)
								} else {
									dropped.Add(thread.SessionID)
								}
							}).Label(label + "：" + thread.Title).Disabled(p.busy)
						})
					})
				}
			})
		})
	})
}

func draftArea(text *ui.Signal[string], label string, limit, lines int) *ui.TextAreaElement {
	area := ui.TextAreaBase(text).Lines(lines, 8).MaxLength(limit)
	area.Label(label).FocusRing(false).Style(kit.FieldStyle, st.LineHeight(1.5))
	return area
}
