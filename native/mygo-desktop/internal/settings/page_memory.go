package settings

import (
	"encoding/json"
	"fmt"
	"math"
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
	ID, Content, Source, Durability, CreatedAt, ArchivedAt, ArchivedReason, MergedInto string
	// ActivitySource 不为空表示来自屏幕活动，ThreadID 是产生这条记忆的会话。
	ActivitySource, ThreadID string
	AccessCount              int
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
	stats, embedding *remote[doc]
	// servers 是 MCP 服务器列表，选择记忆来源时读取。
	servers               *remote[doc]
	runs                  *remote[[]doc]
	entries, archive      *remote[memoryEntries]
	status                *ui.Signal[doc]
	statusError           *ui.Signal[string]
	work, index           *task
	preview               *ui.Signal[doc]
	editor                *ui.Signal[editing]
	archiveOpen, runsOpen *ui.Signal[bool]
	mergeOpen             *ui.Signal[bool]
	restored              *ui.Signal[string]
	// origin 按来源筛选列表：空为全部，activity 为屏幕活动，other 为其他。
	origin *ui.Signal[string]
	// wanted 和 archiveWanted 是正在读取的页码，读取失败时退回到当前显示的页。
	wanted, archiveWanted int
	lastRun               string
}

func (c *Center) memoryPage() {
	d := c.draft
	project := d.project
	m := &memories{
		Center: c, status: ui.NewSignalFunc[doc](nil, nil), statusError: ui.NewSignal(""), work: c.task(), index: c.task(), preview: ui.NewSignalFunc[doc](nil, nil), editor: ui.NewSignal(editing{}),
		archiveOpen: ui.NewSignal(false), mergeOpen: ui.NewSignal(false), runsOpen: ui.NewSignal(false), restored: ui.NewSignal(""), origin: ui.NewSignal(""),
	}
	only := func() []any { return []any{project} }
	m.stats, m.embedding = newRemote[doc](c, "memoryStats", only), newRemote[doc](c, "memoryEmbeddingStatus", only)
	m.servers = newRemote[doc](c, "mcpSnapshot", only)
	m.runs = newRemote[[]doc](c, "memorySleepRuns", only)
	m.entries = newRemote[memoryEntries](c, "memoryEntries", func() []any {
		return []any{project, m.wanted * memoryPageSize, memoryPageSize, false, m.origin.Peek()}
	})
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
			if m.origin.Peek() != "" && !m.hasActivity() {
				// 屏幕活动的记忆删完后不再显示筛选，列表回到全部。
				m.filter("")
			}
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
	section("记忆功能", func() {
		rows(func() {
			switchRow("启用记忆", func() string {
				if !enabled() {
					return "已暂停使用记忆，已有内容不会被删除。"
				}
				return "暂停后不再使用和新增记忆，已有内容会保留。"
			}, enabled, change("enabled"), d.locked)
		})
		ui.Show(enabled, func() { form(m.source) })
	})
	external := func() bool { return str(d.get("memory", "source")) == "mcp" }
	ui.Show(enabled, func() {
		section("记忆检索", func() {
			form(func() {
				recall := func() bool { return d.get("memory", "useMemories") != false }
				plainSwitch("自动检索记忆", "在每次对话前自动搜索并参考相关记忆。", recall, change("useMemories"), d.locked)
				ui.Show(recall, func() {
					ui.Column().Style(st.Width(st.Fill), st.Gap(px(16)), st.PaddingTop(4), st.PaddingLeft(px(18))).Children(func() {
						ui.Show(func() bool { return !external() }, func() {
							plainSwitch("查询重写", "先用工具模型把你的消息改写成搜索词，再查找记忆。", flag("queryRewrite"), change("queryRewrite"), d.locked)
						})
						plainSwitch("包含屏幕活动记忆", "关闭后，对话不再使用从屏幕活动中得来的记忆。", func() bool { return d.get("memory", "activityInChats") != false }, change("activityInChats"), d.locked)
						m.scale(scale{label: "最大检索记忆数", about: "每次对话最多参考的记忆条数。", key: "maxRecalled", unit: 1, low: 1, high: 20})
						ui.Show(func() bool { return !external() }, func() {
							m.scale(scale{label: "相似度阈值", about: "值越高，匹配越严格。按文字查找时不使用。", key: "similarityThreshold", unit: 100, low: 0, high: 100, lowest: "宽松 (0%)", highest: "严格 (100%)"})
						})
					})
				})
			})
		})
		ui.Show(func() bool { return !external() }, func() {
			section("记忆总结", func() {
				form(func() {
					plainSwitch("自动总结对话", "自动从对话中提取重要信息，保存为新记忆。", flag("generateMemories"), change("generateMemories"), d.locked)
				})
			})
		})
	})
	m.sleep()
	ui.Show(enabled, func() {
		m.toolModel()
		m.embeddingModel()
	})
	m.counts()
	m.add()
	m.search()
	m.entryList()
}

// plainSwitch 是卡片里没有行内边距的开关。
func plainSwitch(label, detail string, on func() bool, set func(bool), disabled func() bool) ui.Element {
	return spot(label, ui.Row()).Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(px(16))).Children(func() {
		labels(label, detail)
		toggle(label, on, set, disabled)
	})
}

// scale 是记忆设置里的一条滑杆。unit 是界面数值与保存数值的倍数，100 表示按百分比显示。
type scale struct {
	label, about, key string
	unit, low, high   float64
	lowest, highest   string
}

func (m *memories) scale(f scale) {
	d := m.draft
	value := func() float64 { return math.Round(num(d.get("memory", f.key)) * f.unit) }
	spot(f.label, ui.Column()).Style(st.Width(st.Fill), st.Gap(6)).Children(func() {
		gauge(f.label, func() string {
			if f.unit == 100 {
				return formatNumber(value()) + "%"
			}
			return formatNumber(value())
		})
		slider(f.label, value, func(next float64) { d.set(next/f.unit, "memory", f.key) }, f.low, f.high, 1, d.locked)
		if f.lowest != "" {
			ui.Row().Style(st.Width(st.Fill), st.Justify(st.SpaceBetween)).Children(func() {
				ui.Text(f.lowest).Style(faint)
				ui.Text(f.highest).Style(faint)
			})
		}
		note(f.about)
	})
}

// source 选择召回时查找哪里的记忆：Biny 自己的，或某个 MCP 服务器的。
func (m *memories) source() {
	d := m.draft
	external := func() bool { return str(d.get("memory", "source")) == "mcp" }
	server := func() string { return str(d.get("memory", "mcpServer")) }
	// options 是能检索记忆的服务器；已选的服务器没有连上时仍然列出。
	options := func() []option {
		var found []option
		for _, item := range list(m.servers.get(), "servers") {
			if yes(item, "memorySearch") {
				found = append(found, option{str(item, "name"), str(item, "name")})
			}
		}
		if name := server(); name != "" && !slices.ContainsFunc(found, func(item option) bool { return item.value == name }) {
			found = append(found, option{name, name + "（未连接）"})
		}
		return found
	}
	ui.Watch(external, func(on, _ bool) {
		if on {
			m.servers.load()
		}
	})
	if ui.Untrack(external) {
		ui.Current().After(0, m.servers.load)
	}
	// 切换来源后还没有选过服务器时，用第一个可用的。
	ui.Watch(func() bool { return external() && server() == "" && len(options()) > 0 }, func(on, _ bool) {
		if on {
			d.set(ui.Untrack(options)[0].value, "memory", "mcpServer")
		}
	})
	spot("记忆来源", ui.Row()).Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(px(16))).Children(func() {
		labels("记忆来源", "对话时从哪里查找记忆。")
		segmented("记忆来源", []option{{"builtin", "Biny"}, {"mcp", "MCP 服务器"}}, func() string {
			if external() {
				return "mcp"
			}
			return "builtin"
		}, func(next string) { d.set(next, "memory", "source") }, d.locked)
	})
	ui.Show(external, func() {
		ui.Show(func() bool { return len(options()) > 0 }, func() {
			choose("记忆服务器", options, server, func(name string) { d.set(name, "memory", "mcpServer") }, d.locked)
		})
		ui.Show(func() bool { return m.servers.ready.Get() && len(options()) == 0 }, func() {
			ui.Text("还没有已连接、带记忆搜索工具的 MCP 服务器，请先在「MCP 服务器」页面添加。").Role(ui.RoleAlert).Style(kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Red))
		})
		alert(m.servers.err.Get)
		note("你的每条消息都会发给这个服务器，用它自己的记忆搜索查找。Biny 不再从对话中提取新记忆，已有内容会保留。")
	})
}

func (m *memories) hasActivity() bool { return num(m.stats.get(), "memoryStats", "fromActivity") > 0 }

func (m *memories) filter(origin string) {
	m.origin.Set(origin)
	m.wanted = 0
	m.entries.load()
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
func (m *memories) act(name string, done func(doc) string, method string, extra ...any) {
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
	}, method, append([]any{m.draft.project}, extra...)...)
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
	ID, Excerpt, Durability string
	Score                   float64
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
			run := func() {
				if !blank(query.Peek()) && !found.loading.Peek() {
					found.load()
				}
			}
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
				input("搜索记忆", "搜索记忆内容...", query).OnSubmit(run).Style(kit.Grow)
				squareButton("search", "开始搜索", quiet, run).Disabled(func() bool { return blank(query.Get()) || found.loading.Get() })
			})
			ui.Show(found.loading.Get, func() { ui.Text("搜索中…").Role(ui.RoleStatus).Style(faint) })
			ui.Show(func() bool { return found.ready.Get() && !found.loading.Get() && len(found.get()) == 0 }, func() { ui.Text("没有匹配的记忆。").Role(ui.RoleStatus).Style(faint) })
			ui.Show(func() bool { return len(found.get()) > 0 }, func() {
				ui.Column().Style(st.Width(st.Fill), st.Gap(10)).Children(func() {
					ui.Text(func() string { return fmt.Sprintf("搜索结果 (%d)", len(found.get())) }).Style(kit.Font(13), st.FontWeight(st.Medium), st.TextColor(kit.Tertiary))
					ui.For(found.get, func(match memoryMatch) string { return match.ID }, func(match memoryMatch) {
						ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(12), st.Padding(12), st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.Border)).Children(func() {
							ui.Text(match.Excerpt).Selectable().Style(kit.Grow, st.LineHeight(1.5))
							ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(8)).Children(func() {
								icon, label, _ := durabilityLook(match.Durability)
								ui.Row().Label(label).Tooltip(label).Style(chip).Children(func() { kit.Icon(icon, 12) })
								ui.Text(fmt.Sprintf("%.0f%% 匹配", match.Score*100)).Style(faint)
							})
						})
					})
				})
			})
		})
	})
}

// chip 是记忆条目下方的标签，chipButton 是可以点击的标签。
var (
	chip       = st.Of(st.MinHeight(px(20)), st.Align(st.Center), st.Gap(4), st.Padding(1, 6), st.Radius(5), st.BorderWidth(1), st.BorderColor(kit.Border), st.TextColor(kit.Tertiary))
	chipButton = st.Of(st.Direction(st.Horizontal), chip, st.Hover(st.TextColor(kit.Text), st.Background(actionBg)), st.Disabled(st.Opacity(0.5)), focusOutline, colors(fast))
	chipText   = st.Of(st.NoWrap(true), kit.Font(11.5), st.LineHeight(1.4))
)

// durabilityLook 返回记忆期限的图标、名称和说明。
func durabilityLook(durability string) (icon, label, about string) {
	if durability == "temporary" {
		return "clock", "临时", "可能过期的短期记忆（如当前项目、进行中的任务）"
	}
	return "infinity", "长期", "不太可能改变的长期记忆（如偏好、个人信息）"
}

var entryBox = st.Of(st.Width(st.Fill), st.Align(st.Start), st.Justify(st.SpaceBetween), st.Gap(12), st.Padding(12), st.Radius(12), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Soft))

func (m *memories) entryList() {
	nothing := func() bool {
		return m.entries.get().Total == 0 && m.archive.ready.Get() && m.archive.get().Total == 0
	}
	sectionWith("记忆列表", func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.MarginRight(-18)).Children(func() {
			kit.FilledIconButton("refresh", 28, 14, "刷新记忆", m.refresh).Disabled(func() bool { return m.entries.loading.Get() || m.busy() }).Style(st.Radius(999))
			iconButton("trash", "清空全部", danger, func() {
				// 按来源筛选时只清空这一来源的记忆，归档里的也一起删除。
				origin := m.origin.Peek()
				title, text, args := "确定要删除所有记忆吗？", "此操作无法撤销。", []any{}
				switch origin {
				case "activity":
					title, text, args = "确定要删除所有来自屏幕活动的记忆吗？", "其他记忆会保留。此操作无法撤销。", []any{origin}
				case "other":
					title, text, args = "确定要删除屏幕活动以外的所有记忆吗？", "来自屏幕活动的记忆会保留。此操作无法撤销。", []any{origin}
				}
				m.ask(question{title: title, text: text, action: "清空全部", yes: func() {
					m.act("clear", func(doc) string { return "" }, "clearMemory", args...)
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
			ui.Show(m.hasActivity, func() {
				segmented("按来源筛选", []option{{"", "全部"}, {"activity", "屏幕活动"}, {"other", "其他"}}, m.origin.Get, m.filter, m.entries.loading.Get).Style(st.AlignSelf(st.Start))
			})
			ui.Show(func() bool { return m.entries.loading.Get() && !m.entries.ready.Get() }, func() { ui.Text("加载中...").Role(ui.RoleStatus).Style(faint) })
			ui.Show(func() bool { return m.entries.ready.Get() && len(m.entries.get().Entries) == 0 }, func() {
				ui.Column().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(12), st.Padding(26, 8), st.TextColor(kit.Tertiary)).Children(func() {
					kit.Icon("brain", 40)
					ui.Text("暂无记忆。记忆会从你的对话中自动创建，你也可以手动添加。").Style(faint, st.LineHeight(1.5), st.TextAlign(st.Center))
				})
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
		}).Style(buttonStyle(secondary)).Children(func() { kit.Icon(icon, buttonIcon) })
	}
	ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
		arrow("arrow-left", "上一页"+what, -1)
		ui.Text(func() string { page, pages := position(); return fmt.Sprintf("%d / %d", page+1, pages) }).Style(faint, st.MinWidth(52), st.TextAlign(st.Center))
		arrow("arrow-right", "下一页"+what, 1)
	})
}

func (m *memories) entryRow(e memoryEntry) {
	editing := func() bool { return m.editor.Get().id == e.ID }
	ui.Column().Role(ui.RoleGroup).Label(e.Content).Style(entryBox, st.Gap(8)).Children(func() {
		ui.Show(editing, m.entryEditor, func() {
			ui.Row().Style(st.Width(st.Fill), st.Align(st.Start), st.Gap(12)).Children(func() {
				ui.Text(e.Content).Selectable().Style(kit.Grow, st.LineHeight(1.5))
				ui.Row().Style(st.NoShrink(true), st.Gap(2)).Children(func() {
					squareButton("edit", "编辑记忆", quiet, func() { m.editor.Set(editingOf(e)) }).Disabled(m.busy)
					squareButton("trash", "删除记忆", quietDanger, func() {
						m.ask(question{title: "删除这条记忆？", text: e.Content, action: "删除", yes: func() {
							m.act("delete", func(doc) string { return "记忆已删除" }, "deleteMemoryEntry", e.ID)
						}})
					}).Disabled(m.busy)
				})
			})
			m.entryChips(e)
		})
	})
}

// entryChips 是正文下方的一行：来源、期限、创建时间、访问次数和来自哪次对话。
func (m *memories) entryChips(e memoryEntry) {
	ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8), st.Wrap(true)).Children(func() {
		source := "自动"
		switch {
		case e.ActivitySource != "":
			source = "屏幕活动"
		case e.Source == "manual":
			source = "手动"
		}
		ui.Row().Style(chip).Children(func() { ui.Text(source).Style(chipText) })

		icon, label, about := durabilityLook(e.Durability)
		other := "temporary"
		if e.Durability == "temporary" {
			other = "permanent"
		}
		ui.ButtonBase().Label(label).Tooltip(about + "\n点击切换").FocusRing(false).OnClick(func() {
			m.act("save", func(doc) string { return "" }, "updateMemoryEntry", e.ID, doc{"durability": other})
		}).Disabled(m.busy).Style(chipButton).Children(func() {
			kit.Icon(icon, 12)
			ui.Text(label).Style(chipText)
		})

		ui.Text(moment(e.CreatedAt)).Style(faint)
		if e.AccessCount > 0 {
			ui.Text(fmt.Sprintf("已访问 %d 次", e.AccessCount)).Style(faint)
		}
		if e.ThreadID != "" && m.draft.hooks.OpenSessionByID != nil {
			ui.ButtonBase().Label("来自对话").Tooltip("打开这次对话").FocusRing(false).OnClick(func() { m.draft.hooks.OpenSessionByID(e.ThreadID) }).Style(chipButton).Children(func() {
				kit.Icon("message", 12)
				ui.Text("来自对话 #" + e.ThreadID[max(0, len(e.ThreadID)-6):]).Style(chipText)
			})
		}
	})
}

func editingOf(e memoryEntry) editing { return editing{e.ID, e.Content} }

func (m *memories) entryEditor() {
	text := ui.NewSignal(m.editor.Peek().value)
	box := ui.Column()
	// 编辑框比原来的条目高，列表又在页面底部，展开后滚动到能看见「保存」的位置。
	box.ScrollIntoView(ui.ScrollIntoViewOptions{NearestContainer: true})
	box.Style(st.Width(st.Fill), st.Gap(8)).Children(func() {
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
			failing := func() doc { return fields(m.stats.get(), "extractionFailure") }
			ui.Show(func() bool { return failing() != nil }, func() {
				ui.Column().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.Gap(4), kit.Font(12), st.LineHeight(1.5)).Children(func() {
					ui.Text(func() string {
						if stand := str(failing(), "stoodIn"); stand != "" {
							return "记忆工具模型用不了，这次改用了 " + stand
						}
						return "记忆提取失败"
					}).Style(st.TextColor(kit.Red), st.FontWeight(st.Medium))
					ui.Text(func() string { return extractionReason(failing()) }).Selectable().Style(st.TextColor(kit.Tertiary))
				})
			})
		})
	})
}

// extractionReason 是「模型：原因」，没有模型时只写原因。
func extractionReason(failure doc) string {
	if model := str(failure, "model"); model != "" {
		return model + "：" + str(failure, "error")
	}
	return str(failure, "error")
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
