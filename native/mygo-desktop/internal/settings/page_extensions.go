package settings

import (
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func extensionList(body func()) {
	ui.ScrollView().Style(kit.Grow, st.Width(st.Fill), st.Padding(0, 4, 24, 0), st.Gap(14)).Children(body)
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
	work := c.task()
	importOpen, importPicked := ui.NewSignal(false), ui.NewSet[string]()
	changed := func(any) { catalog.load(); c.hooks.capabilities("skills", project) }
	extensionToolbar(func() {
		segmented("技能来源", []option{{"skills", "已安装"}, {"import", "可导入"}}, tab.Get, func(v string) { tab.Set(v); selected.Set("") }, never)
		searchBox("搜索技能", "名称、说明或路径", query).Style(kit.Grow)
		ui.Show(func() bool { return catalog.ready.Get() && len(catalog.get().UnmanagedSkills) > 0 }, func() {
			button(func() string { return fmt.Sprintf("导入已有 (%d)", len(catalog.get().UnmanagedSkills)) }, secondary, func() {
				importPicked.Clear()
				work.err.Set("")
				importOpen.Set(true)
			}).Disabled(work.busy)
		})
		iconButton("refresh", "刷新技能", secondary, catalog.load).Disabled(catalog.loading.Get)
	})
	failure(catalog.err.Get, catalog.load)
	alert(work.err.Get)
	extensionList(func() {
		ui.Show(func() bool { return tab.Get() == "skills" && query.Get() == "" }, func() {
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
		ui.Dynamic(func() {
			data := catalog.get()
			if !catalog.ready.Get() {
				note("正在扫描技能…")
				return
			}
			for _, w := range data.Warnings {
				note(w)
			}
			count := 0
			if tab.Get() == "import" {
				for _, item := range data.UnmanagedSkills {
					if !matchesQuery(query.Get(), item.Name, item.Description, item.Path) {
						continue
					}
					count++
					rows(func() {
						row(item.Name, item.Path, func() {
							button("导入", secondary, func() { work.run("import", changed, "skillImportExisting", []string{item.ID}) }).Disabled(work.busy)
						})
					})
				}
			} else {
				for _, s := range data.Skills {
					if !matchesQuery(query.Get(), s.Name, s.Description, s.AbsolutePath) {
						continue
					}
					count++
					enabled := func() bool { return skillEnabled(fields(d.get("skills")), s.Ref) }
					rows(func() {
						row(s.Name, s.Description, func() {
							button(func() string {
								if selected.Get() == s.ID {
									return "收起"
								}
								return "详情"
							}, quiet, func() {
								if selected.Peek() == s.ID {
									selected.Set("")
								} else {
									selected.Set(s.ID)
								}
							})
							toggle("启用 "+s.Name, enabled, func(on bool) { d.set(on, "skills", "projectOverrides", s.Ref) }, d.locked)
						})
						ui.Show(func() bool { return selected.Get() == s.ID }, func() {
							ui.Column().Style(st.Padding(4, 20, 16, 20), st.Gap(10), st.Width(st.Fill)).Children(func() {
								note(s.AbsolutePath)
								note(s.ParseError)
								extensionToolbar(func() {
									note(func() string {
										if d.get("skills", "projectOverrides", s.Ref) != nil {
											return "当前项目单独设置"
										}
										return "继承全局默认值"
									})
									button("恢复继承", quiet, func() { d.clear("skills", "projectOverrides", s.Ref) }).Disabled(func() bool { return d.locked() || d.get("skills", "projectOverrides", s.Ref) == nil })
									button("设为全局默认", secondary, func() {
										d.set(ui.Untrack(enabled), "skills", "globalDefaults", s.Ref)
										d.clear("skills", "projectOverrides", s.Ref)
									}).Disabled(d.locked)
									button("打开目录", quiet, func() { c.Client.Run(c.Fail, "skillOpenDirectory", s.ID, project) })
								})
								version := fetch[doc](c, "skillVersion", s.ID, project)
								failure(version.err.Get, version.load)
								ui.Dynamic(func() {
									v := version.get()
									id := str(v, "id")
									if id == "" {
										return
									}
									extensionToolbar(func() {
										note("版本 " + str(v, "revision"))
										for _, op := range []struct{ label, method string }{{"检查并更新", "skillVersionUpdate"}, {"回滚上一版本", "skillVersionRollback"}} {
											if op.method == "skillVersionRollback" && at(v, "previous") == nil {
												continue
											}
											button(op.label, secondary, func() { work.run(op.method, changed, op.method, s.ID, id, project) }).Disabled(work.busy)
										}
									})
								})
								if len(s.Files) > 0 {
									file := ui.NewSignal(s.Files[0].Path)
									var options []option
									for _, f := range s.Files {
										options = append(options, option{f.Path, f.Path})
										if f.Path == "SKILL.md" {
											file = ui.NewSignal(f.Path)
										}
									}
									choose("技能文件", fixed(options), file.Get, file.Set, never)
									ui.DynamicOn(file.Get, func(name string) {
										preview := fetch[doc](c, "skillFileRead", s.ID, name, project)
										failure(preview.err.Get, preview.load)
										ui.Dynamic(func() {
											v := preview.get()
											if yes(v, "binary") {
												note("二进制文件")
												return
											}
											ui.Text(str(v, "content")).Selectable().PreserveSpaces().Style(st.Width(st.Fill), kit.Font(12), st.LineHeight(1.55))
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
			}
			if count == 0 {
				note("没有匹配的技能")
			}
		})
	})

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
				alert(work.err.Get)
			})
			detailFooter(func() {
				ui.Text(func() string { return fmt.Sprintf("%d 项已选", importPicked.Len()) }).Style(caption, kit.Grow)
				button("取消", secondary, close).Disabled(work.busy)
				button("导入已选", primary, func() {
					ids := importPicked.PeekKeys()
					if len(ids) == 0 {
						return
					}
					work.run("import", func(next skillCatalog) {
						catalog.use(next)
						importOpen.Set(false)
						c.hooks.capabilities("skills", project)
					}, "skillImportExisting", ids)
				}).Disabled(func() bool { return work.busy() || importPicked.Len() == 0 }).Busy(work.busy)
			})
		})
	})
}

type pluginEntry struct {
	ID, PluginID, Name, Description, Scope, Version, Status, Error, Path, Repository, Homepage string
	Enabled, Managed                                                                           bool
	Configuration, Settings                                                                    doc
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
	tab, query, scope, selected := ui.NewSignal("installed"), ui.NewSignal(""), ui.NewSignal("project"), ui.NewSignal("")
	work := c.task()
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
		searchBox("搜索插件", "名称或描述", query).Style(kit.Grow)
		button("刷新", secondary, func() {
			if tab.Peek() == "installed" {
				catalog.load()
			} else {
				work.run("refresh", market.use, "pluginRegistryRefresh", project)
			}
		}).Disabled(work.busy)
	})
	extensionToolbar(func() {
		segmented("插件目录", []option{{"project", "当前项目"}, {"global", "全局"}}, scope.Get, scope.Set, never)
		button("打开插件目录", quiet, func() { c.Client.Run(c.Fail, "pluginOpenDirectory", project, scope.Peek()) })
		ui.Show(func() bool { return tab.Get() == "market" }, func() { note("选择安装范围后再安装插件。") })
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
				note("正在读取插件…")
				return
			}
			data := source.get()
			note(data.LoadingError)
			for _, w := range data.Warnings {
				note(w)
			}
			count := 0
			for _, item := range data.Plugins {
				if !matchesQuery(query.Get(), item.Name, item.Description, item.ID) {
					continue
				}
				count++
				form(func() {
					extensionToolbar(func() {
						labels(item.Name+"  "+item.Version, item.Description)
						if installed {
							if item.Scope == "global" {
								pill("全局", "")
							} else {
								pill("项目", "")
							}
							if item.Managed && item.PluginID != "" {
								toggle("启用 "+item.Name, fixed(item.Enabled), func(on bool) {
									work.run("enabled", func(v any) { changed(v, item.Scope) }, "pluginSetEnabled", project, item.PluginID, on, item.Scope)
								}, work.busy)
							}
						} else {
							button("安装", primary, func() {
								target := scope.Peek()
								c.ask(question{title: "安装 " + item.Name + "？", text: "插件可以执行本地代码。请确认来源可信。\n" + item.Repository + "\n" + item.Path, action: "安装", plain: true, yes: func() {
									work.run("install", func(v any) { changed(v, target); tab.Set("installed") }, "pluginInstall", project, item.ID, target)
								}})
							}).Disabled(work.busy)
						}
					})
					if !installed {
						note(item.Repository)
						return
					}
					note(item.Error)
					note(item.Path)
					if !item.Managed || item.PluginID == "" {
						note("由配置文件管理")
						return
					}
					key := item.Scope + ":" + item.PluginID
					extensionToolbar(func() {
						if len(fields(item.Configuration, "properties")) > 0 {
							button("插件设置", secondary, func() {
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
						button("卸载", quietDanger, func() {
							c.ask(question{title: "卸载 " + item.Name + "？", text: item.Path, action: "卸载", yes: func() {
								work.run("remove", func(v any) { changed(v, item.Scope) }, "pluginUninstall", project, item.PluginID, item.Scope)
							}})
						}).Disabled(work.busy)
					})
					ui.Show(func() bool { return selected.Get() == key }, func() {
						pluginSettings(item, work, func(values doc) {
							work.run("settings", func(v any) { changed(v, item.Scope) }, "pluginSetSettings", project, item.PluginID, values, item.Scope)
						})
					})
				})
			}
			if count == 0 {
				note("没有匹配的插件")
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
			switchRow(title, str(spec, "description"), signal.Get, func(v bool) { signal.Set(v); values[key] = v }, work.busy)
		case "string":
			current, _ := value.(string)
			signal := ui.NewSignal(current)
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
		case "number":
			text := ""
			if value != nil {
				text = fmt.Sprint(value)
			}
			number := ui.NewSignal(text)
			note(title)
			input(title, str(spec, "description"), number).OnChange(func() { numbers[key] = number })
		}
	}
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
}
