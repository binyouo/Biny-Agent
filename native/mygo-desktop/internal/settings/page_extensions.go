package settings

import (
	"cmp"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func extensionList(body func()) ui.Element {
	return ui.ScrollView().Style(
		kit.Grow, st.MinHeight(0), st.Width(st.Fill), st.MarginTop(px(-12)), st.Padding(16, 4, 24, 0), st.Gap(px(20)),
		st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle),
	).Children(body)
}

func extensionToolbar(body func()) {
	ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8), st.Wrap(true)).Children(body)
}

func matchesQuery(q string, values ...string) bool {
	return strings.Contains(strings.ToLower(strings.Join(values, " ")), strings.ToLower(strings.TrimSpace(q)))
}

func skillEnabled(skills doc, ref string) bool {
	for _, key := range []string{"projectOverrides", "globalDefaults"} {
		if value, ok := at(skills, key, ref).(bool); ok {
			return value
		}
	}
	return true
}

func skillGroupOf(s skillEntry) string {
	switch strings.ToLower(strings.TrimSpace(s.Scope)) {
	case "builtin":
		return "builtin"
	case "global", "user":
		return "global"
	case "project", "workspace":
		return "project"
	}
	switch {
	case strings.HasPrefix(s.Ref, "builtin:"):
		return "builtin"
	case strings.HasPrefix(s.Ref, "global:"), strings.HasPrefix(s.Ref, "user:"):
		return "global"
	default:
		return "project"
	}
}

func stripFrontmatter(content string) string {
	normalized := strings.ReplaceAll(content, "\r\n", "\n")
	if !strings.HasPrefix(normalized, "---\n") {
		return content
	}
	rest := normalized[4:]
	end := strings.Index(rest, "\n---\n")
	if end >= 0 {
		return strings.TrimLeft(rest[end+5:], "\n")
	}
	if strings.HasSuffix(rest, "\n---") {
		return ""
	}
	return content
}

func formatSkillVersion(v doc) string {
	revision := str(v, "revision")
	return str(v, "source", "owner") + "/" + str(v, "source", "repository") + " · " + revision[:min(12, len(revision))]
}

type skillEntry struct {
	ID, Ref, Name, Description, AbsolutePath, Scope, Source, ParseError, ShadowedBy string
	Files                                                                           []struct{ Path, Name string }
}
type skillCatalog struct {
	Skills          []skillEntry
	UnmanagedSkills []struct{ ID, Name, Description, Path string }
	Warnings        []string
}

func (c *Center) skillsPage() {
	d := c.draft
	project := d.project
	catalog := fetch[skillCatalog](c, "skillCatalog", project)
	query, selected, tab := ui.NewSignal(""), ui.NewSignal(""), ui.NewSignal("skills")
	scroll := ui.NewScrollState()
	ui.Watch(func() string { return tab.Get() + ":" + query.Get() }, func(_, _ string) {
		scroll.ScrollTo(0, 0)
	})
	work := c.task()
	importOpen, importPicked := ui.NewSignal(false), ui.NewSet[string]()
	// 导入的技能和能更新的技能都在全局目录里，影响全部项目。
	changed := func(any) { catalog.load(); c.hooks.capabilities("skills", "") }
	// 选中的技能可能只有一部分能导入，失败时也刷新列表。
	importSkills := func(ids []string) {
		if !work.start("import") {
			return
		}
		c.Client.Invoke(func(result any, err error) {
			work.finish(err)
			importOpen.Set(false)
			changed(result)
		}, "skillImportExisting", ids)
	}

	extensionToolbar(func() {
		segmented("技能来源", []option{{"skills", "已安装"}, {"import", "可导入"}}, tab.Get, func(v string) { tab.Set(v); selected.Set("") }, never)
		toolbarSearch("搜索技能", "名称、说明或路径", query).Style(kit.Grow)
		ui.Show(func() bool { return catalog.ready.Get() && len(catalog.get().UnmanagedSkills) > 0 }, func() {
			button(func() string { return fmt.Sprintf("导入已有 (%d)", len(catalog.get().UnmanagedSkills)) }, secondary, func() {
				importPicked.Clear()
				work.err.Set("")
				importOpen.Set(true)
			}).Disabled(work.busy)
		})
		refreshButton("刷新技能", catalog.load, catalog.loading.Get)
	})
	failure(catalog.err.Get, catalog.load)
	alert(work.err.Get)

	filteredSkills := func(group string) []skillEntry {
		var out []skillEntry
		q := query.Get()
		for _, s := range catalog.get().Skills {
			if skillGroupOf(s) != group {
				continue
			}
			if !matchesQuery(q, s.Name, s.Description, s.AbsolutePath) {
				continue
			}
			out = append(out, s)
		}
		return out
	}
	filteredUnmanaged := func() []struct{ ID, Name, Description, Path string } {
		var out []struct{ ID, Name, Description, Path string }
		q := query.Get()
		for _, item := range catalog.get().UnmanagedSkills {
			if matchesQuery(q, item.Name, item.Description, item.Path) {
				out = append(out, item)
			}
		}
		return out
	}

	extensionList(func() {
		ui.Show(func() bool { return tab.Get() == "skills" && strings.TrimSpace(query.Get()) == "" }, func() {
			enabled := func() bool { return yes(d.get("chatParams", "skillExtraction", "enabled")) }
			rows(func() {
				switchRow("自动技能提取", "从包含多次工具调用的对话中提取可复用的技能。", enabled, func(on bool) { d.set(on, "chatParams", "skillExtraction", "enabled") }, d.locked)
				ui.Show(enabled, func() {
					ui.Column().Style(st.Width(st.Fill), st.Padding(4, 20, 14, 20), st.Gap(6)).Children(func() {
						threshold := func() float64 { return num(d.get("chatParams", "skillExtraction", "minToolCalls")) }
						gauge("最少工具调用次数", func() string { return formatNumber(threshold()) })
						slider("最少工具调用次数", threshold, func(v float64) { d.set(v, "chatParams", "skillExtraction", "minToolCalls") }, 1, 100, 1, d.locked)
					})
				})
			})
		})

		ui.Show(func() bool { return !catalog.ready.Get() }, func() {
			ui.Show(func() bool { return catalog.err.Get() == "" }, func() {
				note("正在扫描技能…")
			})
		}, func() {
			ui.For(func() []string { return catalog.get().Warnings }, func(w string) string { return w }, func(w string) {
				note(w)
			})
			ui.Show(func() bool { return tab.Get() == "import" }, func() {
				ui.Column().Style(st.Width(st.Fill), st.Gap(10)).Children(func() {
					ui.For(filteredUnmanaged, func(item struct{ ID, Name, Description, Path string }) string { return item.ID }, func(item struct{ ID, Name, Description, Path string }) {
						rows(func() {
							row(item.Name, item.Path, func() {
								button("导入", secondary, func() { importSkills([]string{item.ID}) }).Disabled(work.busy)
							})
						})
					})
				})
				ui.Show(func() bool { return len(filteredUnmanaged()) == 0 }, func() {
					skillEmptyState()
				})
			}, func() {
				groups := []struct {
					key, label, icon string
				}{
					{"builtin", "内置技能", "cube"},
					{"global", "全局技能", "globe"},
					{"project", "项目技能", "folder"},
				}
				for _, g := range groups {
					g := g
					items := func() []skillEntry { return filteredSkills(g.key) }
					ui.Show(func() bool { return len(items()) > 0 }, func() {
						ui.Column().Style(st.Width(st.Fill), st.Gap(10)).Children(func() {
							ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Padding(0, 2)).Children(func() {
								kit.Icon(g.icon, 16).Style(st.TextColor(kit.Secondary))
								ui.Text(g.label).Role(ui.RoleHeading).Style(kit.Font(13), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))
								ui.Row().Style(st.NoShrink(true), st.Height(18), st.Align(st.Center), st.Padding(0, 7), st.Radius(999), st.Background(kit.Soft)).Children(func() {
									ui.Text(func() string { return strconv.Itoa(len(items())) }).Style(kit.Font(10), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))
								})
							})
							ui.For(items, func(s skillEntry) string { return s.ID }, func(s skillEntry) {
								c.skillCard(s, project, selected, work, changed)
							})
						})
					})
				}
				ui.Show(func() bool {
					return len(filteredSkills("builtin")) == 0 && len(filteredSkills("global")) == 0 && len(filteredSkills("project")) == 0
				}, func() {
					skillEmptyState()
				})
			})
		})
	}).TrackScroll(scroll)

	ui.DynamicOn(importOpen.Get, func(open bool) {
		if !open {
			return
		}
		close := func() {
			if !work.busy() {
				importOpen.Set(false)
			}
		}
		c.layer(detail{label: "导入已有技能", width: 560, busy: work.busy, close: close}, func() {
			detailHeader("导入已有", "选择要导入到 Biny 统一管理的技能", close)
			detailBody(func() {
				items := catalog.value.Peek().UnmanagedSkills
				if len(items) == 0 {
					note("没有发现待导入的技能")
				}
				for _, item := range items {
					item := item
					ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(10), st.Padding(6, 0)).Children(func() {
						kit.CheckBox(func() bool { return importPicked.Has(item.ID) }, "选择 "+item.Name, func() { importPicked.Toggle(item.ID) })
						ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(2)).Children(func() {
							ui.Text(item.Name).Style(kit.Font(13), st.FontWeight(st.Medium), st.SingleLine(true))
							if item.Description != "" {
								ui.Text(item.Description).Style(caption, st.MaxLines(2))
							}
							ui.Text(item.Path).Style(faint, st.SingleLine(true))
						})
					})
				}
			})
			detailFooter(func() {
				ui.Text(func() string { return fmt.Sprintf("%d 项已选", importPicked.Len()) }).Style(caption, kit.Grow)
				button("取消", secondary, close).Disabled(work.busy)
				button("导入已选", primary, func() {
					if ids := importPicked.PeekKeys(); len(ids) > 0 {
						importSkills(ids)
					}
				}).Disabled(func() bool { return work.busy() || importPicked.Len() == 0 }).Busy(work.busy)
			})
		})
	})
}

func skillEmptyState() {
	stateBox(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.TextColor(kit.Secondary)).Children(func() {
			kit.Icon("wand", 18)
			ui.Text("没有匹配的技能").Style(stateTitle)
		})
		note("换一个搜索词或刷新技能目录试试")
	})
}

func (c *Center) skillCard(s skillEntry, project string, selected *ui.Signal[string], work *task, changed func(any)) {
	d := c.draft
	enabled := func() bool { return skillEnabled(fields(d.get("skills")), s.Ref) }
	expanded := func() bool { return selected.Get() == s.ID }
	desc := strings.TrimSpace(s.Description)
	if desc == "" {
		desc = "暂无描述"
	}
	ui.Column().Style(card, st.Overflow(st.Clip)).Children(func() {
		ui.Column().Style(st.Width(st.Fill), st.Padding(14, 20), st.Gap(10)).Children(func() {
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Justify(st.SpaceBetween), st.Gap(16)).Children(func() {
				ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(4), st.When(func() bool { return !enabled() }, st.Opacity(0.6))).Children(func() {
					ui.Text(s.Name).Style(kit.Font(kit.SizeSettings), st.FontWeight(st.Medium), st.SingleLine(true), st.TextColor(kit.Text))
					ui.Text(desc).Style(kit.Font(kit.SizeLabel), st.LineHeight(1.5), st.TextColor(kit.Secondary), st.MaxLines(2))
				})
				ui.Box().Style(st.NoShrink(true), st.MarginTop(px(1))).Children(func() {
					toggle("启用 "+s.Name, enabled, func(on bool) { d.set(on, "skills", "projectOverrides", s.Ref) }, d.locked)
				})
			})
			if s.ParseError != "" {
				errorLine(s.ParseError)
			}
			if s.ShadowedBy != "" {
				note("已被覆盖：" + s.ShadowedBy)
			}
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
				ui.ButtonBase().Label(func() string {
					if expanded() {
						return "收起内容"
					}
					return "查看内容"
				}).Expanded(expanded).FocusRing(false).OnClick(func() {
					if selected.Peek() == s.ID {
						selected.Set("")
					} else {
						selected.Set(s.ID)
					}
				}).Style(
					st.Direction(st.Horizontal), st.NoShrink(true), st.Align(st.Center), st.Gap(4), st.Padding(2, 4), st.Radius(6),
					st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text), st.Background(actionBg)), focusOutline, colors(fast),
				).Children(func() {
					kit.Icon("chevron", 12).Style(st.When(expanded, st.Rotate(180)))
					ui.Text(func() string {
						if expanded() {
							return "收起内容"
						}
						return "查看内容"
					}).Style(kit.Font(12), st.NoWrap(true))
				})
				pathBadge(s.AbsolutePath)
			})
		})

		ui.Show(expanded, func() {
			ui.Column().Style(st.Width(st.Fill), st.Padding(12, 20, 16, 20), st.Gap(10), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8), st.Wrap(true)).Children(func() {
					note(func() string {
						if d.get("skills", "projectOverrides", s.Ref) != nil {
							return "当前项目单独设置"
						}
						return "继承全局默认值"
					})
					ui.Box().Style(kit.Grow)
					button("恢复继承", quiet, func() { d.clear("skills", "projectOverrides", s.Ref) }).Disabled(func() bool { return d.locked() || d.get("skills", "projectOverrides", s.Ref) == nil })
					button("设为全局默认", secondary, func() {
						d.set(ui.Untrack(enabled), "skills", "globalDefaults", s.Ref)
						d.clear("skills", "projectOverrides", s.Ref)
					}).Disabled(d.locked)
					iconButton("folder-open", "打开目录", quiet, func() { c.Client.Run(c.Fail, "skillOpenDirectory", s.ID, project) })
				})
				version := fetch[doc](c, "skillVersion", s.ID, project)
				failure(version.err.Get, version.load)
				// 换了版本后重新读取正在看的文件。
				contents := ui.NewSignal(0)
				replaced := func(result any) {
					changed(result)
					version.load()
					contents.Set(contents.Peek() + 1)
				}
				ui.Dynamic(func() {
					v := version.get()
					id := str(v, "id")
					if id == "" {
						return
					}
					extensionToolbar(func() {
						note(formatSkillVersion(v))
						ui.Box().Style(kit.Grow)
						button("检查并更新", secondary, func() {
							work.run("skillVersionUpdate", func(result doc) {
								replaced(result)
								if str(result, "version", "id") == id {
									c.notify("技能", "已是最新版本", false)
								} else {
									c.notify("技能", "技能已更新", false)
								}
							}, "skillVersionUpdate", s.ID, id, project)
						}).Disabled(work.busy)
						if at(v, "previous") != nil {
							button("回滚上一版本", secondary, func() {
								work.run("skillVersionRollback", func(result any) {
									replaced(result)
									c.notify("技能", "已回滚到上一版本", false)
								}, "skillVersionRollback", s.ID, id, project)
							}).Disabled(work.busy)
						}
					})
				})
				if len(s.Files) > 0 {
					defaultPath := s.Files[0].Path
					var options []option
					for _, f := range s.Files {
						options = append(options, option{f.Path, f.Path})
						if strings.EqualFold(f.Path, "SKILL.md") {
							defaultPath = f.Path
						}
					}
					file := ui.NewSignal(defaultPath)
					if len(options) > 1 {
						choose("技能文件", fixed(options), file.Get, file.Set, never).Style(st.AlignSelf(st.Start))
					}
					ui.Dynamic(func() {
						contents.Get()
						name := file.Get()
						preview := fetch[doc](c, "skillFileRead", s.ID, name, project)
						failure(preview.err.Get, preview.load)
						ui.Dynamic(func() {
							if !preview.ready.Get() {
								if preview.err.Get() == "" {
									note("正在读取文件…")
								}
								return
							}
							v := preview.get()
							if yes(v, "binary") {
								note("二进制文件")
								return
							}
							body := str(v, "content")
							if strings.HasSuffix(strings.ToLower(name), ".md") {
								body = stripFrontmatter(body)
							}
							ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(300), st.Padding(12, 14), st.Radius(10), st.Background(kit.Code)).Children(func() {
								ui.Text(body).Selectable().PreserveSpaces().Style(st.Width(st.Fill), kit.Font(11.5), st.Font(kit.MonoFont), st.LineHeight(1.6), st.TextColor(kit.Text))
							})
							if yes(v, "truncated") {
								note("仅显示文件的前半部分")
							}
						})
					})
				}
			})
		})
	})
}

type pluginEntry struct {
	ID, PluginID, Name, Description, Details, Category, Scope, Version, Status, Error, Path, Repository, Branch, Homepage, Entry string
	Enabled, Managed, Featured                                                                                                   bool
	Configuration, Settings                                                                                                      doc
	Tags                                                                                                                         []string
	InstalledAt                                                                                                                  time.Time
	// Author 在市场里是带姓名的对象，已安装的插件只有姓名。
	Author any
	Source struct{ Repository, Path, Branch string }
}

// facts 是卡片里的一行附加信息。
func (p pluginEntry) facts() string {
	author, _ := p.Author.(string)
	if name := str(p.Author, "name"); name != "" {
		author = name
	}
	var parts []string
	add := func(label, value string) {
		if value != "" {
			parts = append(parts, label+value)
		}
	}
	add("作者 ", author)
	for _, tag := range p.Tags[:min(3, len(p.Tags))] {
		add("#", tag)
	}
	if p.PluginID != "" {
		add("ID ", p.PluginID)
	}
	add("入口 ", p.Entry)
	if !p.InstalledAt.IsZero() {
		add("安装于 ", p.InstalledAt.Local().Format("2006-01-02 15:04"))
	}
	return strings.Join(parts, " · ")
}

// sourceURL 是插件代码所在的目录，装好的插件用安装时记下的位置。
func (p pluginEntry) sourceURL() string {
	repository, path, branch := p.Source.Repository, p.Source.Path, p.Source.Branch
	if repository == "" {
		repository, path, branch = p.Repository, p.Path, p.Branch
	}
	if repository == "" {
		return ""
	}
	return repository + "/tree/" + cmp.Or(branch, "main") + "/" + path
}

func (c *Center) pluginLinks(p pluginEntry) {
	for _, item := range []option{{p.sourceURL(), "查看源码"}, {p.Homepage, "主页"}} {
		// 插件清单由作者填写，只打开网页地址。
		if strings.HasPrefix(item.value, "https://") || strings.HasPrefix(item.value, "http://") {
			c.link(item.label, item.value)
		}
	}
}

type pluginList struct {
	Plugins      []pluginEntry
	Warnings     []string
	LoadingError string
}

func (c *Center) pluginsPage() {
	project := ui.Untrack(c.hooks.project)
	catalog := fetch[pluginList](c, "pluginCatalog", project)
	market := newRemote[pluginList](c, "pluginRegistry", func() []any { return []any{project} })
	tab, query, scope, selected := ui.NewSignal("installed"), ui.NewSignal(""), ui.NewSignal("global"), ui.NewSignal("")
	category := ui.NewSignal("")
	work := c.task()
	shown := func() []pluginEntry {
		if tab.Get() == "installed" {
			return catalog.get().Plugins
		}
		return market.get().Plugins
	}
	outdated := func() []pluginEntry { return outdatedPlugins(catalog.get().Plugins, market.get().Plugins) }
	changed := func(_ any, scope string) {
		catalog.load()
		if scope == "project" {
			c.hooks.capabilities("all", project)
		} else {
			c.hooks.capabilities("all", "")
		}
	}
	extensionToolbar(func() {
		segmented("插件列表", []option{{"installed", "已安装"}, {"market", "插件市场"}}, tab.Get, func(v string) {
			tab.Set(v)
			if v == "market" && !market.ready.Peek() {
				market.load()
			}
		}, never)
		toolbarSearch("搜索插件", "名称或描述", query).Style(kit.Grow)
		refreshButton("刷新插件", func() {
			if tab.Peek() == "installed" {
				catalog.load()
			} else {
				work.run("refresh", market.use, "pluginRegistryRefresh", project)
			}
		}, func() bool { return work.busy() || tab.Get() == "installed" && catalog.loading.Get() })
	})
	extensionToolbar(func() {
		categoryFilter(func() []string {
			var names []string
			for _, p := range shown() {
				if p.Category != "" && !slices.Contains(names, p.Category) {
					names = append(names, p.Category)
				}
			}
			slices.Sort(names)
			return names
		}, category)
		ui.Show(func() bool { return len(outdated()) > 0 }, func() {
			button(func() string { return fmt.Sprintf("全部更新（%d）", len(outdated())) }, secondary, func() {
				if !work.start("update") {
					return
				}
				// 一个插件更新失败时继续更新其余的，最后列出没有更新的。
				var failed []string
				var next func([]pluginEntry)
				next = func(rest []pluginEntry) {
					if len(rest) == 0 {
						var err error
						if len(failed) > 0 {
							err = errors.New("以下插件没有更新：\n" + strings.Join(failed, "\n"))
						}
						work.finish(err)
						return
					}
					c.Client.Invoke(func(v any, err error) {
						if err != nil {
							failed = append(failed, rest[0].Name+"："+err.Error())
						} else {
							changed(v, rest[0].Scope)
						}
						next(rest[1:])
					}, "pluginInstall", project, rest[0].PluginID, rest[0].Scope)
				}
				next(ui.Untrack(outdated))
			}).Disabled(work.busy)
		})
	})
	ui.Watch(tab.Get, func(string, string) { category.Set("") })
	ui.Show(func() bool { return tab.Get() == "market" }, func() {
		extensionToolbar(func() {
			note("安装位置")
			segmented("安装位置", []option{{"global", "全局"}, {"project", "当前项目"}}, scope.Get, scope.Set, never)
			button("打开插件目录", quiet, func() { c.Client.Run(c.Fail, "pluginOpenDirectory", project, scope.Peek()) })
		})
		note("插件代码将在本地直接执行（无沙箱隔离），请仅安装来源可信的插件。")
	})
	alert(work.err.Get)

	extensionList(func() {
		ui.Dynamic(func() {
			installed := tab.Get() == "installed"
			source := catalog
			if !installed {
				source = market
			}
			failure(source.err.Get, source.load)
			if !source.ready.Get() {
				if source.err.Get() == "" {
					note("正在读取插件…")
				}
				return
			}
			data := source.get()
			if data.LoadingError != "" {
				errorLine(data.LoadingError)
			}
			for _, w := range data.Warnings {
				note(w)
			}
			// 全局和项目各装各的，只看当前选择的安装位置。
			installedByID := map[string]pluginEntry{}
			if !installed {
				for _, p := range catalog.get().Plugins {
					if p.Managed && p.PluginID != "" && p.Scope == scope.Get() {
						installedByID[p.PluginID] = p
					}
				}
			}
			filter, chosen := query.Get(), category.Get()
			count := 0
			ui.Column().Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
				for _, item := range data.Plugins {
					item := item
					if chosen != "" && item.Category != chosen {
						continue
					}
					if !matchesQuery(filter, item.Name, item.Description, item.Details, item.ID) {
						continue
					}
					count++
					form(func() {
						ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Justify(st.SpaceBetween), st.Gap(12)).Children(func() {
							ui.Column().Style(kit.Grow, st.MinWidth(0), st.Gap(4)).Children(func() {
								ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Wrap(true)).Children(func() {
									ui.Text(item.Name).Style(kit.Font(kit.SizeSettings), st.FontWeight(st.Semibold), st.TextColor(kit.Text))
									if item.Version != "" {
										v := item.Version
										if !strings.HasPrefix(v, "v") {
											v = "v" + v
										}
										pill(v, "")
									}
									if installed {
										if item.Scope == "global" {
											pill("全局", "")
										} else {
											pill("项目", "")
										}
										switch item.Status {
										case "failed":
											pill("加载失败", "error")
										case "missing":
											pill("路径不可用", "error")
										}
										if !item.Managed || item.PluginID == "" {
											pill("配置文件管理", "")
										}
									} else if _, ok := installedByID[item.ID]; ok {
										pill("已安装", "ok")
									}
									if item.Category != "" {
										pill(item.Category, "")
									}
									if item.Featured {
										pill("精选", "accent")
									}
								})
								if item.Description != "" {
									ui.Text(item.Description).Style(caption, st.MaxLines(2))
								}
								if item.Details != "" {
									ui.Text(item.Details).Style(caption, st.MaxLines(3))
								}
								if facts := item.facts(); facts != "" {
									ui.Text(facts).Selectable().Style(faint)
								}
							})
							if installed {
								if item.Managed && item.PluginID != "" {
									ui.Box().Style(st.NoShrink(true), st.MarginTop(px(1))).Children(func() {
										toggle("启用 "+item.Name, fixed(item.Enabled), func(on bool) {
											work.run("enabled", func(v any) { changed(v, item.Scope) }, "pluginSetEnabled", project, item.PluginID, on, item.Scope)
										}, work.busy)
									})
								}
							} else {
								existing, exists := installedByID[item.ID]
								btnLabel := "安装"
								btnKind := primary
								if exists {
									if newerVersion(item.Version, existing.Version) {
										btnLabel = "更新到 v" + strings.TrimPrefix(item.Version, "v")
									} else {
										btnLabel = "重新安装"
										btnKind = secondary
									}
								}
								button(btnLabel, btnKind, func() {
									target := scope.Peek()
									c.ask(question{title: btnLabel + " " + item.Name + "？", text: "插件可以执行本地代码（无沙箱隔离）。请确认来源可信。\n" + item.Repository + "\n" + item.Path, action: btnLabel, plain: true, yes: func() {
										work.run("install", func(v any) { changed(v, target); tab.Set("installed") }, "pluginInstall", project, item.ID, target)
									}})
								}).Disabled(work.busy)
							}
						})
						if !installed {
							codeBar(item.Repository)
							ui.Row().Style(st.Align(st.Center), st.Gap(12)).Children(func() { c.pluginLinks(item) })
							return
						}
						if item.Error != "" {
							errorLine(item.Error)
						}
						codeBar(item.Path)
						if !item.Managed || item.PluginID == "" {
							note("由配置文件管理")
							c.pluginLinks(item)
							return
						}
						key := item.Scope + ":" + item.PluginID
						ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(8)).Children(func() {
							ui.Row().Style(st.Align(st.Center), st.Gap(8), st.Wrap(true)).Children(func() {
								if len(fields(item.Configuration, "properties")) > 0 {
									button("插件设置", quiet, func() {
										if selected.Peek() == key {
											selected.Set("")
										} else {
											selected.Set(key)
										}
									})
								}
								button("检查并更新", quiet, func() {
									work.run("update", func(v any) { changed(v, item.Scope) }, "pluginInstall", project, item.PluginID, item.Scope)
								}).Disabled(work.busy)
								c.pluginLinks(item)
							})
							squareButton("trash", "卸载 "+item.Name, quietDanger, func() {
								c.ask(question{title: "卸载 " + item.Name + "？", text: item.Path, action: "卸载", yes: func() {
									work.run("remove", func(v any) { changed(v, item.Scope) }, "pluginUninstall", project, item.PluginID, item.Scope)
								}})
							}).Disabled(work.busy)
						})
						ui.Show(func() bool { return selected.Get() == key }, func() {
							ui.Column().Style(st.Width(st.Fill), st.PaddingTop(10), st.Gap(12), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
								pluginSettings(item, work, func(values doc) {
									work.run("settings", func(v any) { changed(v, item.Scope) }, "pluginSetSettings", project, item.PluginID, values, item.Scope)
								})
							})
						})
					})
				}
			})
			if count == 0 {
				stateBox(func() {
					ui.Row().Style(st.Align(st.Center), st.Gap(8), st.TextColor(kit.Secondary)).Children(func() {
						kit.Icon("puzzle", 18)
						ui.Text("没有匹配的插件").Style(stateTitle)
					})
					note("换一个搜索词或刷新插件列表试试")
				})
			}
		})
	})
}

func pluginSettings(item pluginEntry, work *task, save func(doc)) {
	values := maps.Clone(item.Settings)
	if values == nil {
		values = doc{}
	}
	props := fields(item.Configuration, "properties")
	numbers := map[string]*ui.Signal[string]{}
	for _, key := range slices.Sorted(maps.Keys(props)) {
		spec := fields(props, key)
		title := str(spec, "title")
		if title == "" {
			title = key
		}
		value := values[key]
		if value == nil {
			value = spec["default"]
		}
		switch str(spec, "type") {
		case "boolean":
			on, _ := value.(bool)
			signal := ui.NewSignal(on)
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(16)).Children(func() {
				labels(title, str(spec, "description"))
				toggle(title, signal.Get, func(v bool) { signal.Set(v); values[key] = v }, work.busy)
			})
		case "string":
			current, _ := value.(string)
			signal := ui.NewSignal(current)
			ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
				note(title)
				if list := texts(spec, "enum"); len(list) > 0 {
					options := []option{}
					for _, v := range list {
						options = append(options, option{v, v})
					}
					choose(title, fixed(options), signal.Get, func(v string) { signal.Set(v); values[key] = v }, work.busy)
				} else {
					input(title, str(spec, "description"), signal).OnChange(func() { values[key] = signal.Peek() })
				}
			})
		case "number":
			text := ""
			if value != nil {
				text = fmt.Sprint(value)
			}
			number := ui.NewSignal(text)
			ui.Column().Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
				note(title)
				input(title, str(spec, "description"), number).OnChange(func() { numbers[key] = number })
			})
		}
	}
	ui.Row().Style(st.Width(st.Fill), st.Justify(st.End)).Children(func() {
		button("保存插件设置", primary, func() {
			for key, signal := range numbers {
				if blank(signal.Peek()) {
					delete(values, key)
					continue
				}
				v, err := strconv.ParseFloat(signal.Peek(), 64)
				if err != nil {
					work.err.Set("请输入有效数字")
					return
				}
				values[key] = v
			}
			save(maps.Clone(values))
		}).Disabled(work.busy)
	})
}

// outdatedPlugins 找出市场里有更新版本的已安装插件。
func outdatedPlugins(installed, market []pluginEntry) []pluginEntry {
	latest := map[string]string{}
	for _, p := range market {
		latest[p.ID] = p.Version
	}
	var out []pluginEntry
	for _, p := range installed {
		if p.Managed && p.PluginID != "" && newerVersion(latest[p.PluginID], p.Version) {
			out = append(out, p)
		}
	}
	return out
}

// newerVersion 按语义化版本比较，任何一边认不出时都不算更新。
func newerVersion(next, current string) bool {
	split := func(v string) ([]int, []string, bool) {
		v, _, _ = strings.Cut(strings.TrimPrefix(v, "v"), "+")
		core, pre, tagged := strings.Cut(v, "-")
		numbers := make([]int, 3)
		for i, part := range strings.Split(core, ".") {
			n, err := strconv.Atoi(part)
			if err != nil || i > 2 {
				return nil, nil, false
			}
			numbers[i] = n
		}
		if !tagged {
			return numbers, nil, true
		}
		return numbers, strings.Split(pre, "."), true
	}
	a, aPre, ok := split(next)
	b, bPre, known := split(current)
	if !ok || !known {
		return false
	}
	if order := slices.Compare(a, b); order != 0 {
		return order > 0
	}
	if aPre == nil || bPre == nil {
		return aPre == nil && bPre != nil // 正式版比预发布版新。
	}
	return slices.CompareFunc(aPre, bPre, func(x, y string) int {
		m, errM := strconv.Atoi(x)
		n, errN := strconv.Atoi(y)
		switch {
		case errM == nil && errN == nil:
			return cmp.Compare(m, n)
		case errM == nil:
			return -1
		case errN == nil:
			return 1
		}
		return strings.Compare(x, y)
	}) > 0
}
