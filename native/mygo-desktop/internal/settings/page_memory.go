package settings

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const (
	memoryPageSize  = 20
	archivePageSize = 25
)

type memoryEntry struct {
	ID, Content, Source, Durability, UpdatedAt, ArchivedAt, ArchivedReason, MergedInto string
	AccessCount                                                                        int
}

type memoryEntries struct {
	Entries       []memoryEntry
	Total, Offset int
	Chains        map[string]struct {
		FinalID string
		Depth   int
	}
}

type editing struct{ id, value string }

// memories 是记忆页的数据和动作。
type memories struct {
	*Center
	stats, embedding      *remote[doc]
	runs                  *remote[[]doc]
	entries, archive      *remote[memoryEntries]
	status                *ui.Signal[doc]
	statusError           *ui.Signal[string]
	work, index           *task
	preview               *ui.Signal[doc]
	editor                *ui.Signal[editing]
	archiveOpen, runsOpen *ui.Signal[bool]
	restored              *ui.Signal[string]
	// wanted 和 archiveWanted 是正在读取的页码，读取失败时退回到当前显示的页。
	wanted, archiveWanted int
	lastRun               string
}

func (c *Center) memoryPage() {
	d := c.draft
	project := d.project
	m := &memories{
		Center: c, status: ui.NewSignalFunc[doc](nil, nil), statusError: ui.NewSignal(""), work: c.task(), index: c.task(), preview: ui.NewSignalFunc[doc](nil, nil), editor: ui.NewSignal(editing{}),
		archiveOpen: ui.NewSignal(false), runsOpen: ui.NewSignal(false), restored: ui.NewSignal(""),
	}
	only := func() []any { return []any{project} }
	m.stats, m.embedding = newRemote[doc](c, "memoryStats", only), newRemote[doc](c, "memoryEmbeddingStatus", only)
	m.runs = newRemote[[]doc](c, "memorySleepRuns", only)
	m.entries = newRemote[memoryEntries](c, "memoryEntries", func() []any { return []any{project, m.wanted * memoryPageSize, memoryPageSize} })
	m.archive = newRemote[memoryEntries](c, "archivedMemoryEntries", func() []any { return []any{project, m.archiveWanted * archivePageSize, archivePageSize, true} })
	turn := func(list *remote[memoryEntries], size int, wanted *int) {
		ui.Watch(func() int { list.get(); list.err.Get(); return list.seq }, func(int, int) {
			shown := list.value.Peek()
			if last := max(0, (shown.Total-1)/size); len(shown.Entries) == 0 && shown.Total > 0 && *wanted > last {
				// 删除最后一条后当前页已经不存在，退回最后一页。
				*wanted = last
				list.load()
			} else if list.err.Peek() != "" {
				*wanted = shown.Offset / size
			}
		})
	}
	turn(m.entries, memoryPageSize, &m.wanted)
	turn(m.archive, archivePageSize, &m.archiveWanted)
	ui.Current().After(0, func() {
		m.stats.load()
		m.entries.load()
		m.embedding.load()
	})
	ui.Watch(func() int { m.stats.get(); return m.stats.seq }, func(int, int) {
		if stats := m.stats.value.Peek(); stats != nil {
			m.adopt(fields(stats, "maintenance"))
		}
	})
	poll(func() time.Duration {
		if str(m.status.Peek(), "state") == "running" {
			return time.Second
		}
		return 10 * time.Second
	}, func(done func()) {
		c.Client.Invoke(func(next doc, err error) {
			defer done()
			if err != nil {
				m.status.Set(nil)
				m.statusError.Set(err.Error())
				return
			}
			running, last := str(m.status.Peek(), "state") == "running", m.lastRun
			m.adopt(next)
			if str(next, "state") != "running" && (running || last != m.lastRun) {
				m.refresh()
			}
		}, "memorySleepStatus", project)
	})
	poll(func() time.Duration { return 750 * time.Millisecond }, func(done func()) {
		action := m.index.name.Peek()
		if action != "download" && action != "rebuild" && str(m.embedding.value.Peek(), "operation", "state") != "running" {
			done()
			return
		}
		seq := m.embedding.seq
		c.Client.Invoke(func(next doc, err error) {
			defer done()
			// 操作回执可能先于进度轮询到达。已完成的下载、取消或删除不能被旧状态覆盖。
			if err == nil && seq == m.embedding.seq {
				m.embedding.use(next)
			}
		}, "memoryEmbeddingStatus", project)
	})

	flag := func(key string) func() bool { return func() bool { return yes(d.get("memory", key)) } }
	change := func(key string) func(bool) { return func(on bool) { d.set(on, "memory", key) } }
	enabled := flag("enabled")
	rows(func() {
		switchRow("启用记忆", func() string {
			if !enabled() {
				return "已暂停使用记忆，已有内容不会被删除。"
			}
			if d.get("memory", "useMemories") == false {
				return "已关闭对话中的自动引用。"
			}
			return "对话时自动参考相关记忆。"
		}, enabled, change("enabled"), d.locked)
		ui.Show(enabled, func() {
			ui.Show(func() bool { return d.get("memory", "useMemories") == false }, func() {
				line(func() {
					textButton("恢复自动引用", func() { d.set(true, "memory", "useMemories") }).Disabled(d.locked)
				})
			})
			switchRow("自动总结对话", "把对话中的重要信息保存为记忆。", flag("generateMemories"), change("generateMemories"), d.locked)
		})
	})
	m.savedEntries()
	m.sleep()
	ui.Show(enabled, func() {
		m.toolModel()
		m.embeddingModel()
		m.counts()
	})
}

func (m *memories) savedEntries() {
	manage := ui.NewSignal(false)
	ui.Show(manage.Get, func() {
		textButton("返回记忆概览", func() {
			manage.Set(false)
			if m.wanted != 0 || m.entries.get().Offset != 0 {
				m.wanted = 0
				m.entries.load()
			}
		})
		m.search()
		m.entryList()
		m.add()
	}, func() {
		sectionWith("已保存的记忆", func() {
			textButton("管理全部", func() { manage.Set(true) })
		}, func() {
			rows(func() {
				retryLine(m.entries.err.Get, m.entries.load)
				ui.Show(func() bool { return !m.entries.ready.Get() && m.entries.loading.Get() }, func() {
					line(func() { ui.Text("加载中…").Role(ui.RoleStatus).Style(faint) })
				})
				ui.Show(func() bool { return m.entries.ready.Get() && m.entries.get().Total == 0 }, func() {
					line(func() { ui.Text("暂无记忆，可在「管理全部」中添加。").Style(faint) })
				})
				ui.For(func() []memoryEntry {
					entries := m.entries.get().Entries
					return entries[:min(2, len(entries))]
				}, func(e memoryEntry) string { return e.ID }, func(e memoryEntry) {
					line(func() {
						ui.Text(e.Content).Selectable().Style(kit.Grow, st.SingleLine(true))
						kit.FilledIconButton("edit", 28, 14, "编辑记忆", func() {
							m.editor.Set(editingOf(e))
							manage.Set(true)
						}).Disabled(m.busy)
					})
				})
			})
		})
	})
}

// plainSwitch 是卡片里没有行内边距的开关。
func plainSwitch(label, detail string, on func() bool, set func(bool), disabled func() bool) ui.Element {
	return ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(px(16))).Children(func() {
		labels(label, detail)
		toggle(label, on, set, disabled)
	})
}

// poll 在页面显示期间反复执行 run，上一次完成后才计算下一次的间隔。
func poll(every func() time.Duration, run func(done func())) {
	window := ui.Current()
	stopped, cancel := false, func() {}
	var next func()
	next = func() {
		if !stopped {
			cancel = window.After(every(), func() { run(next) })
		}
	}
	window.After(0, next)
	ui.OnCleanup(func() { stopped = true; cancel() })
}

func (m *memories) adopt(status doc) {
	m.status.Set(status)
	m.statusError.Set("")
	last := fields(status, "lastRun")
	m.lastRun = str(last, "id") + ":" + str(last, "status") + ":" + str(last, "finishedAt")
}

func (m *memories) refresh() {
	m.stats.load()
	m.entries.load()
	if m.archiveOpen.Peek() {
		m.archive.load()
	}
	if m.runsOpen.Peek() {
		m.runs.load()
	}
}

func (m *memories) busy() bool   { return m.work.busy() }
func (m *memories) paused() bool { return m.busy() || m.draft.hooks.running() }

// act 执行一个会改变记忆的动作，成功后刷新列表，结果显示在顶部。
func (m *memories) act(name string, done func(doc) string, method string, args ...any) {
	if !m.work.start(name) {
		return
	}
	m.Client.Invoke(func(next doc, err error) {
		m.work.finish(nil)
		if err != nil {
			m.notify("记忆", err.Error(), true)
			return
		}
		message := done(next)
		m.refresh()
		if message != "" {
			m.notify("记忆", message, strings.HasPrefix(message, "记忆整理失败"))
		}
	}, method, append([]any{m.draft.project}, args...)...)
}

// field 是名称、说明在左，输入框在右的一行。
func fieldRow(label, about string, control func()) {
	ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(20)).Children(func() {
		ui.Column().Style(kit.Grow, st.Gap(4)).Children(func() {
			ui.Text(label).Style(kit.Font(13), st.FontWeight(st.Bold))
			ui.Text(about).Style(faint, st.LineHeight(1.45))
		})
		control()
	})
}

func (m *memories) count(label, about, key string, low, high float64) {
	d := m.draft
	fieldRow(label, about, func() {
		number(label, "", func() (float64, bool) { value, ok := d.get("memory", key).(float64); return value, ok }, func(value float64, ok bool) {
			if ok {
				d.set(value, "memory", key)
			}
		}, low, high, 1).Disabled(d.locked).Style(st.Width(px(76)), st.NoShrink(true))
	})
}

type memoryMatch struct {
	ID, Excerpt string
	Score       float64
}

func (m *memories) search() {
	query := ui.NewSignal("")
	found := newRemote[[]memoryMatch](m.Center, "searchMemory", func() []any { return []any{m.draft.project, strings.TrimSpace(query.Peek())} })
	ui.Watch(query.Get, func(string, string) {
		// 改动关键词后，之前的结果和进行中的搜索都作废。
		found.reset()
	})
	ui.Watch(found.err.Get, func(message, _ string) {
		if message != "" {
			m.notify("记忆", message, true)
		}
	})
	section("搜索记忆", func() {
		form(func() {
			input("搜索记忆", "按语义相似度搜索...", query).OnSubmit(func() {
				if !blank(query.Peek()) && !found.loading.Peek() {
					found.load()
				}
			})
			ui.Show(found.loading.Get, func() { ui.Text("搜索中…").Role(ui.RoleStatus).Style(faint) })
			ui.Show(func() bool { return found.ready.Get() && !found.loading.Get() && len(found.get()) == 0 }, func() { ui.Text("没有匹配的记忆。").Role(ui.RoleStatus).Style(faint) })
			ui.Show(func() bool { return len(found.get()) > 0 }, func() {
				ui.Column().Style(st.Width(st.Fill), st.Gap(10)).Children(func() {
					ui.Text(func() string { return fmt.Sprintf("搜索结果 (%d)", len(found.get())) }).Style(kit.Font(13), st.FontWeight(st.Medium), st.TextColor(kit.Tertiary))
					ui.For(found.get, func(match memoryMatch) string { return match.ID }, func(match memoryMatch) {
						ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(12), st.Padding(12), st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.Border)).Children(func() {
							ui.Text(match.Excerpt).Selectable().Style(kit.Grow, st.LineHeight(1.5))
							ui.Text(fmt.Sprintf("%.0f%% 匹配", match.Score*100)).Style(faint, st.NoShrink(true))
						})
					})
				})
			})
		})
	})
}

var entryBox = st.Of(st.Width(st.Fill), st.Align(st.Start), st.Justify(st.SpaceBetween), st.Gap(12), st.Padding(12), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Soft))

func (m *memories) entryList() {
	nothing := func() bool {
		return m.entries.get().Total == 0 && m.archive.ready.Get() && m.archive.get().Total == 0
	}
	sectionWith("记忆列表", func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.MarginRight(-18)).Children(func() {
			kit.FilledIconButton("refresh", 28, 14, "刷新记忆", m.refresh).Disabled(func() bool { return m.entries.loading.Get() || m.busy() }).Style(st.Radius(999))
			button("清空全部", secondary, func() {
				m.ask(question{title: "确定要删除所有记忆吗？", text: "此操作无法撤销。", action: "清空全部", yes: func() {
					m.act("clear", func(doc) string { return "" }, "clearMemory")
				}})
			}).Disabled(func() bool { return !m.stats.ready.Get() || m.busy() || nothing() })
		})
	}, func() {
		form(func() {
			alert(func() string {
				if message := m.entries.err.Get(); message != "" {
					return message
				}
				return m.stats.err.Get()
			})
			ui.Show(func() bool { return m.entries.loading.Get() && !m.entries.ready.Get() }, func() { ui.Text("加载中...").Role(ui.RoleStatus).Style(faint) })
			ui.Show(func() bool { return m.entries.ready.Get() && len(m.entries.get().Entries) == 0 }, func() {
				ui.Text("暂无记忆。可手动添加，也可从对话自动提取。").Style(faint, st.Width(st.Fill), st.Padding(26, 8), st.LineHeight(1.5), st.TextAlign(st.Center))
			})
			ui.Show(func() bool { return len(m.entries.get().Entries) > 0 }, func() {
				ui.Column().Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
					ui.For(func() []memoryEntry { return m.entries.get().Entries }, func(e memoryEntry) string { return e.ID }, m.entryRow)
				})
			})
			ui.Show(func() bool { // 正在编辑的记忆不在当前页时单独显示，避免丢掉已输入的内容。
				id := m.editor.Get().id
				return id != "" && !slices.ContainsFunc(m.entries.get().Entries, func(e memoryEntry) bool { return e.ID == id })
			}, func() {
				ui.Column().Style(entryBox, st.Gap(8)).Children(func() {
					ui.Text("正在编辑不在当前页的记忆").Style(caption)
					m.entryEditor()
				})
			})
			ui.Show(func() bool { return m.entries.get().Total > memoryPageSize }, func() {
				ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Padding(16, 4, 0, 4)).Children(func() {
					ui.Text(func() string {
						page := m.entries.get()
						return fmt.Sprintf("第 %d–%d 条，共 %d 条", page.Offset+1, min(page.Offset+memoryPageSize, page.Total), page.Total)
					}).Style(faint)
					pager("", func() (int, int) {
						page := m.entries.get()
						return page.Offset / memoryPageSize, (page.Total + memoryPageSize - 1) / memoryPageSize
					}, m.entries.loading.Get, func(next int) { m.wanted = next; m.entries.load() })
				})
			})
		})
	})
}

// pager 是翻页按钮，position 返回当前页和总页数。
func pager(what string, position func() (page, pages int), disabled func() bool, move func(int)) {
	arrow := func(icon, label string, step int) {
		ui.ButtonBase().Label(label).FocusRing(false).OnClick(func() {
			move(ui.Untrack(func() int { page, _ := position(); return page }) + step)
		}).Disabled(func() bool {
			page, pages := position()
			return disabled() || page+step < 0 || page+step >= pages
		}).Style(buttonStyle(secondary)).Children(func() { kit.Icon(icon, 14) })
	}
	ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
		arrow("arrow-left", "上一页"+what, -1)
		ui.Text(func() string { page, pages := position(); return fmt.Sprintf("%d / %d", page+1, pages) }).Style(faint, st.MinWidth(52), st.TextAlign(st.Center))
		arrow("arrow-right", "下一页"+what, 1)
	})
}

func (m *memories) entryRow(e memoryEntry) {
	editing := func() bool { return m.editor.Get().id == e.ID }
	ui.Row().Role(ui.RoleGroup).Label(e.Content).Style(entryBox).Children(func() {
		ui.Show(editing, m.entryEditor, func() {
			ui.Column().Style(kit.Grow, st.Gap(7)).Children(func() {
				ui.Row().Style(st.Gap(5), st.Wrap(true)).Children(func() {
					tags := []string{"自动", "长期", moment(e.UpdatedAt)}
					if e.Source == "manual" {
						tags[0] = "手动"
					}
					if e.Durability == "temporary" {
						tags[1] = "临时"
					}
					if e.AccessCount > 0 {
						tags = append(tags, fmt.Sprintf("已访问 %d 次", e.AccessCount))
					}
					for _, tag := range tags {
						ui.Text(tag).Style(faint)
					}
				})
				ui.Text(e.Content).Selectable().Style(st.LineHeight(1.5))
			})
			ui.Row().Style(st.NoShrink(true), st.Gap(3)).Children(func() {
				kit.FilledIconButton("edit", 28, 14, "编辑记忆", func() { m.editor.Set(editingOf(e)) }).Disabled(m.busy).Style(st.Radius(999))
				kit.FilledIconButton("trash", 28, 14, "删除记忆", func() {
					m.ask(question{title: "删除这条记忆？", text: e.Content, action: "删除", yes: func() {
						m.act("delete", func(doc) string { return "记忆已删除" }, "deleteMemoryEntry", e.ID)
					}})
				}).Disabled(m.busy).Style(st.Radius(999))
			})
		})
	})
}

func editingOf(e memoryEntry) editing { return editing{e.ID, e.Content} }

func (m *memories) entryEditor() {
	text := ui.NewSignal(m.editor.Peek().value)
	ui.Column().Style(kit.Grow, st.Gap(8)).Children(func() {
		textArea("编辑记忆", "", text).OnChange(func() { m.editor.Update(func(e editing) editing { e.value = text.Peek(); return e }) }).Style(st.MinHeight(px(80)))
		ui.Row().Style(st.Width(st.Fill), st.Justify(st.End), st.Gap(8)).Children(func() {
			button("取消", quiet, func() { m.editor.Set(editing{}) })
			button("保存", primary, m.saveEntry).Label("保存记忆").Disabled(m.busy)
		})
	})
}

func (m *memories) saveEntry() {
	current := m.editor.Peek()
	value := strings.TrimSpace(current.value)
	if value == "" || !m.stats.ready.Peek() {
		return
	}
	done := func(message string) func(doc) string {
		return func(doc) string {
			if m.editor.Peek() == current {
				m.editor.Set(editing{})
			}
			return message
		}
	}
	if current.id != "" {
		m.act("save", done("记忆已更新"), "updateMemoryEntry", current.id, doc{"content": value})
	} else {
		m.act("save", done("记忆已添加"), "addMemoryEntry", doc{"content": value, "importance": 0.5})
	}
}

func (m *memories) add() {
	const label = "输入您希望 AI 记住的内容..."
	text := ui.NewSignal("")
	ui.Watch(m.editor.Get, func(next, _ editing) {
		if next.id != "" {
			next.value = ""
		}
		if text.Peek() != next.value {
			text.Set(next.value)
		}
	})
	other := func() bool { return m.editor.Get().id != "" }
	section("添加记忆", func() {
		form(func() {
			textArea(label, label, text).OnChange(func() { m.editor.Set(editing{value: text.Peek()}) }).Disabled(func() bool { return m.paused() || other() })
			button("添加记忆", primary, m.saveEntry).Disabled(func() bool { return m.busy() || other() || blank(m.editor.Get().value) }).Busy(func() bool { return m.work.doing("save") && !other() }).Style(st.AlignSelf(st.Start))
		})
	})
}

func (m *memories) toolModel() {
	d := m.draft
	test := m.modelTest()
	resolved := func() string { return str(d.saved("models", "resolvedToolModel")) }
	model := func(alias string) *desk.Model {
		for _, item := range as[[]desk.Model](d.saved("models", "configured")) {
			if item.Alias == alias && alias != "" {
				return &item
			}
		}
		return nil
	}
	chosen := func() *desk.Model {
		if alias := str(d.get("memory", "memoryModel")); alias != "" {
			return model(alias)
		}
		return model(resolved())
	}
	section("记忆工具模型", func() {
		form(func() {
			ui.Text("为记忆操作指定专用工具模型。留空则使用通用工具模型。").Style(caption)
			ui.Row().Style(st.Width(st.Fill), st.Gap(12)).Children(func() {
				modelPicker{
					label: "记忆工具模型", placeholder: "使用默认工具模型", inherit: "使用默认工具模型", disabled: d.locked, resolved: resolved,
					groups: func() []modelGroup { return modelGroups(m.configured(), m.connections()) },
					value:  func() string { return str(d.get("memory", "memoryModel")) },
					detail: func() string {
						if active := model(resolved()); active != nil {
							return active.Model
						}
						return ""
					},
					set: func(alias string) {
						test.clear()
						if alias == "" {
							d.clear("memory", "memoryModel")
						} else {
							d.set(alias, "memory", "memoryModel")
						}
					},
				}.view().Style(kit.Grow)
				test.button("测试模型", func() bool { return chosen() == nil }, func() {
					if active := ui.Untrack(chosen); active != nil {
						test.run(testInput(*active))
					}
				})
			})
			test.result()
		})
	})
}

func (m *memories) counts() {
	section("统计", func() {
		form(func() {
			ui.Box().Style(st.Width(st.Fill), st.Columns(st.Repeat(3, st.Fr(1))), st.Gap(12)).Children(func() {
				for _, item := range []struct{ key, label string }{{"total", "记忆总数"}, {"autoGenerated", "自动生成"}, {"manualAdded", "手动添加"}} {
					ui.Column().Style(st.Align(st.Center), st.Justify(st.Center), st.Gap(6), st.MinHeight(76), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.Border)).Children(func() {
						ui.Text(func() string { return formatNumber(num(m.stats.get(), "memoryStats", item.key)) }).Style(kit.Font(24), st.LineHeight(1.4), st.FontWeight(st.Medium))
						ui.Text(item.label).Style(faint)
					})
				}
			})
		})
	})
}

// moment 是带时间的日期，无法识别时原样显示。
func moment(value string) string {
	at, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return value
	}
	return at.Local().Format("2006/1/2 15:04:05")
}

var clockTime = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)

// timeField 编辑 24 小时制的时间，格式不对时恢复原值。
func timeField(label string, value func() string, set func(string), disabled func() bool) ui.Element {
	text := bind(value)
	commit := func() {
		next := strings.TrimSpace(text.Peek())
		if len(next) == 4 && next[1] == ':' {
			next = "0" + next
		}
		if !clockTime.MatchString(next) {
			next = ui.Untrack(value)
		}
		text.Set(next)
		if next != ui.Untrack(value) {
			set(next)
		}
	}
	return input(label, "HH:MM", text).OnChange(func() {
		next := strings.TrimSpace(text.Peek())
		if len(next) == 4 && next[1] == ':' {
			next = "0" + next
		}
		if clockTime.MatchString(next) && next != ui.Untrack(value) {
			set(next)
		}
	}).OnSubmit(commit).OnFocus(func(in bool) {
		if !in {
			commit()
		}
	}).Disabled(disabled).Style(st.Width(px(128)), st.NoShrink(true))
}

// nextSleep 是下一次整理的日期：今天已经完成或已过触发时间就是明天。
func nextSleep(now time.Time, at string, runs []any) string {
	clock, err := time.Parse("15:04", at)
	if err != nil {
		return ""
	}
	sort.SliceStable(runs, func(i, j int) bool { return str(runs[i], "startedAt") > str(runs[j], "startedAt") })
	done := now.Hour()*60+now.Minute() >= clock.Hour()*60+clock.Minute()
	for _, run := range runs[:min(5, len(runs))] {
		started, err := time.Parse(time.RFC3339, str(run, "startedAt"))
		if err == nil && str(run, "status") == "completed" && started.In(now.Location()).Format(time.DateOnly) == now.Format(time.DateOnly) {
			done = true
		}
	}
	if done {
		now = now.AddDate(0, 0, 1)
	}
	return now.Format(time.DateOnly)
}

// export 把全部记忆写成一个文件，放进「下载」文件夹。
func (m *memories) export() {
	project, archived := m.draft.project, []any{}
	if !m.work.start("export") {
		return
	}
	fail := func(err error) {
		m.work.finish(nil)
		m.notify("记忆", "导出失败："+err.Error(), true)
	}
	m.Client.Invoke(func(page doc, err error) {
		if err != nil {
			fail(err)
			return
		}
		var next func()
		next = func() {
			m.Client.Invoke(func(more doc, err error) {
				if err != nil {
					fail(err)
					return
				}
				archived = append(archived, list(more, "entries")...)
				if len(list(more, "entries")) > 0 && float64(len(archived)) < num(more, "total") {
					next()
					return
				}
				now := time.Now().UTC()
				body, _ := json.MarshalIndent(doc{"exportedAt": now.Format("2006-01-02T15:04:05.000Z"), "schemaVersion": 1, "memories": orEmpty(list(page, "entries")), "archive": archived, "archiveTotal": len(archived)}, "", "  ")
				path, err := download("biny-memory-snapshot-"+now.Format(time.DateOnly)+".json", body)
				if err != nil {
					fail(err)
					return
				}
				m.work.finish(nil)
				m.notify("记忆", "已导出到「下载」文件夹："+filepath.Base(path), false)
			}, "archivedMemoryEntries", project, len(archived), 1000)
		}
		next()
	}, "memoryEntries", project, 0, 100_000, true)
}

// downloads 是导出文件的位置，测试时替换。
var downloads = func() (string, error) {
	home, err := os.UserHomeDir()
	return filepath.Join(home, "Downloads"), err
}

// download 写入一个新文件，同名文件已存在时在名称后加序号。内容可能包含个人信息，只有本人可读。
func download(name string, body []byte) (string, error) {
	folder, err := downloads()
	if err != nil {
		return "", err
	}
	ext := filepath.Ext(name)
	for i := 0; ; i++ {
		path := filepath.Join(folder, name)
		if i > 0 {
			path = filepath.Join(folder, fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), i, ext))
		}
		file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if os.IsExist(err) {
			continue
		}
		if err != nil {
			return "", err
		}
		_, err = file.Write(body)
		if closed := file.Close(); err == nil {
			err = closed
		}
		return path, err
	}
}
