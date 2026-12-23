package settings

import (
	"fmt"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type applicationImportItem struct {
	ID, Category, Label, Detail string
}

type applicationImportPreview struct {
	ID, Source, Label string
	Items             []applicationImportItem
	Warnings          []string
}

type applicationImportResult struct {
	ID, Category, Label, Status, Detail, SessionID string
}

type applicationImportHistory struct {
	ID, Source, Label, Time, WorkspaceRoot string
	Results                                []applicationImportResult
}

type applicationImportSelection struct {
	Source, Label, WorkspaceRoot, ProjectID string
	ItemIDs                                 []string
}

type applicationImportSync struct {
	Enabled      bool
	HasSelection bool
	LastError    string
	Selections   []applicationImportSelection
}

type applicationImportSnapshot struct {
	Sources []struct {
		Source, Label, Description string
		Detected                   bool
	}
	History []applicationImportHistory
	Sync    applicationImportSync
}

var importSourceLabels = map[string]string{"settings": "模型设置", "mcp": "MCP 服务器", "sessions": "会话"}
var importResultLabels = map[string]string{"imported": "已导入", "skipped": "已跳过", "failed": "失败", "unknown": "结果待确认"}

func (c *Center) importsPage() {
	snapshot := newRemote[applicationImportSnapshot](c, "applicationImports", nil)
	work := c.task()
	dialog := ui.NewSignal[*applicationImportPreview](nil)
	selectionOnly := ui.NewSignal(false)
	target := ui.NewSignal("")
	selected := ui.NewSet[string]()
	customize := ui.NewSignal(false)
	ui.Current().After(0, snapshot.load)
	ui.Watch(c.importsVersion.Get, func(_, _ int) { snapshot.load() })

	projects := func() []option {
		var found []option
		for _, project := range c.hooks.projects() {
			if !project.Missing {
				found = append(found, option{project.ID, project.Name})
			}
		}
		return found
	}
	defaultTarget := func(preferred string) string {
		projects := c.hooks.projects()
		for _, project := range projects {
			if !project.Missing && (preferred == "" || project.Path == preferred || project.ID == preferred) {
				return project.ID
			}
		}
		for _, project := range projects {
			if !project.Missing {
				return project.ID
			}
		}
		return ""
	}
	selectionProject := func(selection applicationImportSelection) string {
		for _, project := range c.hooks.projects() {
			if !project.Missing && (project.ID == selection.ProjectID || selection.ProjectID == "" && project.Path == selection.WorkspaceRoot) {
				return project.ID
			}
		}
		return ""
	}
	chooseSource := func(source string, sync bool, projectID string, savedIDs []string) {
		if !work.start("preview") {
			return
		}
		c.Client.Invoke(func(preview *applicationImportPreview, err error) {
			work.finish(err)
			if err != nil || preview == nil {
				return
			}
			selectionOnly.Set(sync)
			if projectID != "" {
				target.Set(projectID)
			} else if current := c.hooks.project(); current != "" {
				target.Set(defaultTarget(current))
			} else {
				target.Set(defaultTarget(""))
			}
			targetID := target.Peek()
			chosen := savedIDs
			hasSaved := savedIDs != nil
			if !hasSaved && targetID != "" {
				for _, selection := range snapshot.get().Sync.Selections {
					if selection.Source != source || selectionProject(selection) != targetID {
						continue
					}
					found := false
					for _, item := range preview.Items {
						if slices.Contains(selection.ItemIDs, item.ID) {
							found = true
							break
						}
					}
					if found {
						chosen = selection.ItemIDs
						hasSaved = true
						break
					}
				}
			}
			var ids []string
			for _, item := range preview.Items {
				if !hasSaved || slices.Contains(chosen, item.ID) {
					ids = append(ids, item.ID)
				}
			}
			selected.Replace(ids...)
			dialog.Set(preview)
		}, "previewApplicationImport", source)
	}
	run := func() {
		preview := dialog.Peek()
		if preview == nil || target.Peek() == "" || work.busy() || (!selectionOnly.Peek() && selected.PeekLen() == 0) {
			return
		}
		ids := append([]string{}, selected.PeekKeys()...)
		input := doc{"previewId": preview.ID, "itemIds": ids, "projectId": target.Peek()}
		if selectionOnly.Peek() {
			if !work.start("import") {
				return
			}
			c.Client.Invoke(func(next applicationImportSnapshot, err error) {
				work.finish(err)
				if err != nil {
					return
				}
				dialog.Set(nil)
				snapshot.use(next)
			}, "configureApplicationImportSync", input)
			return
		}
		if !work.start("import") {
			return
		}
		c.Client.Invoke(func(_ applicationImportHistory, err error) {
			work.finish(err)
			if err != nil {
				return
			}
			dialog.Set(nil)
			snapshot.load()
		}, "runApplicationImport", input)
	}

	sectionAbout("从其他 AI 应用导入", "导入模型设置、MCP 配置与会话。选择来源后，可预览并勾选内容。", func() {
		rows(func() {
			for _, source := range []struct{ source, label, description string }{
				{"claude", "Claude Code", "读取本机设置、MCP 与项目会话。"},
				{"codex", "Codex", "读取本机设置、MCP 与 rollout 会话。"},
				{"chatgpt", "ChatGPT", "选择导出的 JSON 文件，不自动检测本机数据。"},
			} {
				source := source
				unavailable := func() bool {
					if source.source == "chatgpt" {
						return false
					}
					for _, candidate := range snapshot.get().Sources {
						if candidate.Source == source.source && !candidate.Detected {
							return true
						}
					}
					return false
				}
				label := func() string {
					if unavailable() {
						return "未检测到"
					}
					if source.source == "chatgpt" {
						return "选择文件"
					}
					return "预览导入"
				}
				importBlocked := func() bool { return c.draft.busy() || c.draft.dirtyCount() > 0 }
				row(source.label, source.description, func() {
					button(label, secondary, func() { chooseSource(source.source, false, "", nil) }).Disabled(func() bool {
						return work.busy() || unavailable() || importBlocked()
					})
				})
			}
		})
		ui.Show(func() bool { return c.draft.busy() || c.draft.dirtyCount() > 0 }, func() {
			note("任务运行中或有未保存的设置更改，暂不能执行导入。")
		})
	})
	failure(snapshot.err.Get, func() {
		work.err.Set("")
		snapshot.load()
	})
	alert(work.err.Get)
	section("自动同步", func() {
		sync := func() applicationImportSync { return snapshot.get().Sync }
		rows(func() {
			switchRow("保持导入同步", func() string {
				switch {
				case !sync().HasSelection:
					return "首次导入后，可开启已选内容的自动同步。"
				case sync().Enabled:
					return "每分钟检查。来源的新消息会接到已导入的会话里；已在 Biny 里继续的会话不变，新内容另存一份。"
				default:
					return "同步已暂停。所选内容与导入历史保留。"
				}
			}, func() bool { return sync().Enabled }, func(on bool) {
				work.run("sync", func(next applicationImportSnapshot) { snapshot.use(next) }, "setApplicationImportSync", on)
			}, func() bool { return work.busy() || !sync().HasSelection || !snapshot.ready.Get() })
			row("要同步的内容", func() string {
				if sync().HasSelection {
					return "沿用首次导入选择；重新导入可更新选择。"
				}
				return "首次导入后可用。"
			}, func() {
				button("自定义", secondary, func() { customize.Set(true) }).Disabled(func() bool { return work.busy() || !sync().HasSelection })
			})
			ui.Show(func() bool { return sync().HasSelection }, func() {
				row("检查已选择的来源内容", "", func() {
					button("立即检查", secondary, func() {
						work.run("syncNow", func(next applicationImportSnapshot) { snapshot.use(next) }, "syncApplicationImports")
					}).Disabled(func() bool { return work.busy() || !sync().Enabled })
				})
			})
		})
		ui.Show(func() bool { return sync().LastError != "" }, func() {
			ui.Text(func() string { return sync().LastError }).Role(ui.RoleAlert).Style(kit.Font(12), st.TextColor(kit.Red), st.LineHeight(1.5))
		})
	})
	section("导入历史", func() {
		ui.Dynamic(func() {
			history := snapshot.get().History
			if len(history) == 0 {
				note("尚未导入内容。")
				return
			}
			for _, item := range history {
				item := item
				open := ui.NewSignal(false)
				imported := 0
				for _, result := range item.Results {
					if result.Status == "imported" {
						imported++
					}
				}
				rows(func() {
					ui.Column().Style(st.Width(st.Fill)).Children(func() {
						ui.ButtonBase().Label("从 "+item.Label+" 导入").Expanded(open).FocusRing(false).OnClick(func() { open.Set(!open.Peek()) }).Style(
							st.Width(st.Fill), st.Align(st.Center), st.Gap(8), st.Padding(12, 20), st.Hover(st.Background(kit.Hover)), kit.FocusRing,
						).Children(func() {
							ui.Text("从 "+item.Label+" 导入").Style(kit.Font(13), st.FontWeight(st.Medium), kit.Grow)
							ui.Text(formatImportTime(item.Time) + fmt.Sprintf(" · 已导入 %d 项", imported)).Style(caption)
							kit.Icon("chevron", 13).Style(st.TextColor(kit.Tertiary), st.Rotate(-90), st.When(open, st.Rotate(0)))
						})
						ui.Show(open, func() {
							ui.Column().Style(st.Width(st.Fill), st.Padding(12, 20, 14, 20), st.Gap(6)).Children(func() {
								ui.Text(item.WorkspaceRoot).Style(caption)
								for _, result := range item.Results {
									ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
										ui.Text(importResultLabels[result.Status]).Style(faint, st.Width(64), st.NoShrink(true), st.TextColor(func() st.Color {
											switch result.Status {
											case "failed":
												return kit.Red
											case "imported":
												return kit.Green
											default:
												return kit.Tertiary
											}
										}()))
										ui.Text(importSourceLabels[result.Category]+" · "+result.Label).Style(caption, kit.Grow, st.SingleLine(true))
									})
									if result.Detail != "" {
										ui.Text(result.Detail).Style(faint, st.PaddingLeft(72))
									}
								}
							})
						})
					})
				})
			}
		})
	})

	ui.DynamicOn(customize.Get, func(on bool) {
		if !on {
			return
		}
		c.layer(detail{label: "要同步的内容", width: 520, close: func() { customize.Set(false) }}, func() {
			detailHeader("要同步的内容", "", func() { customize.Set(false) })
			detailBody(func() {
				ui.Dynamic(func() {
					selections := snapshot.get().Sync.Selections
					if len(selections) == 0 {
						note("尚未选择同步内容。")
						return
					}
					for _, selection := range selections {
						selection := selection
						projectID := selectionProject(selection)
						rows(func() {
							row(selection.Label, selection.WorkspaceRoot+" · "+fmt.Sprintf("%d 项", len(selection.ItemIDs)), func() {
								if projectID == "" {
									ui.Text("目标项目不可用").Style(caption)
									return
								}
								button("调整", secondary, func() {
									customize.Set(false)
									chooseSource(selection.Source, true, projectID, selection.ItemIDs)
								})
							})
						})
					}
					note("ChatGPT 的同步范围调整需要重新选择同一份导出文件。")
				})
			})
		})
	})
	ui.DynamicOn(dialog.Get, func(preview *applicationImportPreview) {
		if preview == nil {
			return
		}
		title := "从 " + preview.Label + " 导入"
		c.layer(detail{label: title, width: 560, busy: work.busy, close: func() {
			if !work.busy() {
				dialog.Set(nil)
			}
		}}, func() {
			detailHeader(title, "会话保存到所选项目；模型设置和 MCP 配置保存为全局配置。", func() {
				if !work.busy() {
					dialog.Set(nil)
				}
			})
			detailBody(func() {
				ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
					ui.Text("导入到项目").Style(heading)
					choose("导入到项目", projects, target.Get, target.Set, func() bool { return work.busy() || selectionOnly.Get() }).Style(st.Width(st.Fill))
				})
				if selectionOnly.Peek() {
					note("取消全部勾选并保存，即可移除此同步选择。")
				} else {
					note("同名配置会跳过，MCP 导入后默认关闭。")
				}
				for _, warning := range preview.Warnings {
					ui.Text(warning).Style(caption, st.TextColor(kit.Amber))
				}
				if len(preview.Items) == 0 {
					note("没有可导入的内容。")
				}
				for _, item := range preview.Items {
					item := item
					ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(10), st.Padding(6, 0)).Children(func() {
						kit.CheckBox(func() bool { return selected.Has(item.ID) }, "选择 "+item.Label, func() { selected.Toggle(item.ID) })
						ui.Column().Style(kit.Grow, st.Gap(2)).Children(func() {
							ui.Text(importSourceLabels[item.Category]).Style(faint)
							ui.Text(item.Label).Style(kit.Font(13), st.FontWeight(st.Medium))
							if item.Detail != "" {
								ui.Text(item.Detail).Style(caption)
							}
						})
					})
				}
				alert(work.err.Get)
			})
			detailFooter(func() {
				ui.Text(func() string { return fmt.Sprintf("%d 项已选", selected.Len()) }).Style(caption)
				button(func() string {
					if selected.Len() > 0 {
						return "全部取消"
					}
					return "全选"
				}, secondary, func() {
					if selected.PeekLen() > 0 {
						selected.Clear()
						return
					}
					for _, item := range preview.Items {
						selected.Add(item.ID)
					}
				}).Disabled(func() bool { return work.busy() || len(preview.Items) == 0 })
				ui.Column().Style(kit.Grow)
				button(func() string {
					if selectionOnly.Get() {
						return "保存同步选择"
					}
					return "导入所选内容"
				}, primary, run).Disabled(func() bool {
					return work.busy() || target.Get() == "" || (!selectionOnly.Get() && selected.Len() == 0)
				}).Busy(work.busy)
			})
		})
	})
}

func formatImportTime(value string) string {
	if parsed, err := time.Parse(time.RFC3339, value); err == nil {
		return parsed.Local().Format("2006-01-02 15:04")
	}
	if parsed, err := time.Parse(time.RFC3339Nano, value); err == nil {
		return parsed.Local().Format("2006-01-02 15:04")
	}
	return strings.TrimSpace(value)
}
