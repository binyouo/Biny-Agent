package app

import (
	"strconv"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type mcpServer struct {
	Name      string `json:"name"`
	Enabled   bool   `json:"enabled"`
	State     string `json:"state"`
	LastError string `json:"lastError"`
}

func (v *composerView) toolsBlocked() bool {
	state := v.state()
	return state.ExternalAgent || v.projectID == "" || v.busy() || state.Conflict != nil || state.Busy
}

func (v *composerView) toolsButton() {
	degraded := func() bool { return v.state().Resources == "degraded" }
	count := func() int {
		tools, catalog := v.toolSelection(), v.s.tools.Get()
		return tools.count(catalog.toolNames(tools.MCPServers)) + v.skillSelection().count(catalog.skillRefs())
	}
	v.tools.closeWhen(v.toolsBlocked)
	button := action{
		label: func() string {
			if degraded() {
				return "工具与技能，部分能力不可用"
			}
			return "工具与技能"
		},
		blocked: v.toolsBlocked, run: v.tools.click,
	}.button(func() {
		kit.Icon("tools", 18)
		ui.Show(degraded, func() {
			ui.Box().Style(st.Position(st.Absolute), st.Top(7), st.Right(6), st.Size(4), st.Radius(2), st.Background(kit.Tertiary))
		})
		ui.Show(func() bool { return count() > 0 }, func() {
			ui.Text(func() string { return strconv.Itoa(count()) }).Style(kit.Font(11), st.FontWeight(st.Medium), kit.Tabular, st.TextColor(kit.Fade(kit.Text, 0.85)))
		})
	}).Style(pill, st.Position(st.Relative), st.MinWidth(32), st.NoShrink(true), st.When(func() bool { return count() == 0 }, st.Width(32), st.Padding(0), st.Radius(16)), st.When(v.tools.open, st.Background(kit.Hover), st.TextColor(kit.Text)))
	v.tools.hover(button)
	kit.Popover(button, v.tools.open, "工具与技能", 320, ui.Placement{Side: ui.SideTop}, func(panel ui.Element) {
		v.tools.hoverPanel(panel).Style(st.Padding(0), st.Radius(14), st.Direction(st.Vertical), st.Height(func() float32 { return min(560, ui.Current().Size().Get().Height-32) }))
		v.capabilityMenu()
	})
}

// section 让面板的几个区块依次淡入。
func section(index int) st.Attr {
	return st.Of(ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 120 * time.Millisecond, Ease: ui.EaseOut, Delay: time.Duration(120+25*index) * time.Millisecond}, Opacity: true}), st.Enter(st.Opacity(0)))
}

type capabilityMenu struct {
	*composerView
	query     *ui.Signal[string]
	skillsTab *ui.Signal[bool]
	servers   *ui.Signal[[]mcpServer]
	loaded    *ui.Signal[bool]
	loading   *ui.Signal[bool]
	loadErr   *ui.Signal[string]
}

func (v *composerView) capabilityMenu() {
	m := &capabilityMenu{
		composerView: v, query: ui.NewSignal(""), skillsTab: ui.NewSignal(false),
		servers: ui.NewSignalFunc[[]mcpServer](nil, nil), loaded: ui.NewSignal(false), loading: ui.NewSignal(false), loadErr: ui.NewSignal(""),
	}
	m.head()
	m.list()
	ui.Show(func() bool { return !m.skillsTab.Get() }, m.mcp)
	m.footer()
}

func (m *capabilityMenu) readServers() {
	if m.loading.Peek() {
		return
	}
	m.loading.Set(true)
	m.loadErr.Set("")
	m.s.client.Invoke(func(snapshot struct {
		Servers []mcpServer `json:"servers"`
	}, err error) {
		m.loading.Set(false)
		if err != nil {
			m.loadErr.Set(err.Error())
			m.s.fail(err)
			return
		}
		m.loaded.Set(true)
		var enabled []mcpServer
		for _, server := range snapshot.Servers {
			if server.Enabled {
				enabled = append(enabled, server)
			}
		}
		m.servers.Set(enabled)
	}, "mcpSnapshot", m.projectID)
}

// all 是当前页签的全部可选项。
func (m *capabilityMenu) all() []string {
	if m.skillsTab.Get() {
		return m.s.tools.Get().skillRefs()
	}
	return m.s.tools.Get().toolNames(m.toolSelection().MCPServers)
}

func (m *capabilityMenu) value() capability {
	if m.skillsTab.Get() {
		return m.skillSelection()
	}
	return m.toolSelection().Tools
}

func (m *capabilityMenu) change(next capability) {
	if m.skillsTab.Peek() {
		m.setSkills(next)
		return
	}
	tools := ui.Untrack(m.toolSelection)
	tools.Tools = next
	m.setTools(tools)
}

// choose 用当前的选择和全部可选项算出下一步选择。
func (m *capabilityMenu) choose(next func(current capability, all []string) capability) func() {
	return func() { m.change(next(ui.Untrack(m.value), ui.Untrack(m.all))) }
}

func (m *capabilityMenu) selectAuto() { m.change(capability{Mode: "auto"}) }
func (m *capabilityMenu) selectNone() { m.change(capability{}) }
func (m *capabilityMenu) selectAll()  { m.change(capability{Names: ui.Untrack(m.all)}) }

func roundPill(label string, run func(), style ...st.Attr) ui.Element {
	return ui.ButtonBase().Label(label).FocusRing(false).OnClick(run).Style(
		st.Height(28), st.Padding(0, 12), st.Radius(999), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Text), kit.Font(13), st.FontWeight(st.Medium), kit.FocusRing, kit.Colors(kit.Quick), st.Of(style...),
	).Children(func() { ui.Text(label).Style(st.NoWrap(true)) })
}

var (
	solidPill = st.Of(st.Background(kit.Hover), st.Hover(st.Background(kit.PillHover)))
	ghostPill = st.Hover(st.Background(kit.Hover))
)

func (m *capabilityMenu) head() {
	auto := func() bool { return m.value().auto() }
	description := func(icon, text string) {
		ui.Show(auto, func() {
			ui.Row().Style(st.Align(st.Center), st.Gap(5), st.MarginTop(8), st.TextColor(kit.Tertiary), kit.Font(12), st.LineHeight(1.45)).Children(func() {
				if icon != "" {
					kit.Icon(icon, 12)
				}
				ui.Text(text)
			})
		})
	}
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Padding(12, 14, 10, 14), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border), section(0)).Children(func() {
		ui.Show(func() bool { return !m.skillsTab.Get() }, func() {
			ui.Row().Style(st.Gap(6)).Children(func() {
				roundPill("自动", m.selectAuto, ghostPill, st.When(auto, st.Background(kit.SwitchOn), st.TextColor(kit.OnPrimary), st.Hover(st.Background(kit.SwitchOnHover)))).Checked(auto)
				roundPill("全选", m.selectAll, solidPill)
				roundPill("全不选", m.selectNone, ghostPill)
			})
			description("", "让 Biny 根据你的消息自动选择最相关的工具。")
		}, func() {
			link := func(label string, run func()) ui.Element {
				return ui.ButtonBase().Label(label).FocusRing(false).OnClick(run).Style(st.TextColor(kit.Secondary), st.Hover(st.TextColor(kit.Text)), kit.FocusRing).Children(func() { ui.Text(label) })
			}
			bar := func() { ui.Text("|").AccessHidden(true) }
			ui.Row().Style(st.Align(st.Center), st.Gap(8), st.TextColor(kit.Tertiary), kit.Font(12)).Children(func() {
				link("自动", m.selectAuto).Checked(auto).Style(st.When(auto, st.TextColor(kit.Text), st.FontWeight(st.Semibold)))
				bar()
				link("全选", m.selectAll)
				bar()
				link("清除全部", m.selectNone)
			})
			description("wand", "AI 自动选择相关技能")
		})
	})
}

func (m *capabilityMenu) groups() []menuGroup {
	query, catalog := strings.ToLower(strings.TrimSpace(m.query.Get())), m.s.tools.Get()
	if m.skillsTab.Get() {
		return catalog.skillMenu(query)
	}
	return catalog.toolMenu(m.toolSelection().MCPServers, query)
}

func (m *capabilityMenu) grid() bool {
	return !m.skillsTab.Get() && m.toolSelection().Layout == "grid"
}

func (m *capabilityMenu) list() {
	label := func() string {
		if m.skillsTab.Get() {
			return "技能列表"
		}
		return "工具列表"
	}
	scroll := ui.ScrollView().Role(ui.RoleGroup).Label(label)
	kit.FadeBottom(scroll, func() float32 {
		if m.grid() {
			return 0
		}
		return 32
	})
	scroll.Style(st.Width(st.Fill), st.Grow(1), st.Basis(0), st.MinHeight(0), st.Padding(4, 8, 24, 8), section(1)).Children(func() {
		ui.Dynamic(func() {
			groups, grid := m.groups(), m.grid()
			for _, group := range groups {
				m.group(group, grid)
			}
			if len(groups) > 0 {
				return
			}
			empty := "没有匹配的工具"
			if m.skillsTab.Get() {
				empty = "暂无可用技能"
				if strings.TrimSpace(m.query.Get()) != "" {
					empty = "没有匹配的技能"
				}
			}
			ui.Text(empty).Style(st.Width(st.Fill), st.Padding(12, 8), st.TextAlign(st.Center), st.TextColor(kit.Tertiary), kit.Font(11))
		})
	})
}

func (m *capabilityMenu) group(group menuGroup, grid bool) {
	names := group.names()
	state := func() string {
		if value := m.value(); !value.auto() {
			return value.groupState(names)
		}
		return "none"
	}
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.MarginTop(6)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(8), st.Padding(6, 8)).Children(func() {
			ui.Row().Style(st.MinWidth(0), st.Align(st.Center), st.Gap(6), st.TextColor(kit.Tertiary), kit.Font(12)).Children(func() {
				kit.Icon(group.Icon, 14)
				ui.Text(group.Label).Style(st.SingleLine(true), st.MinWidth(0))
				if group.MCP {
					badge("MCP", 9)
				}
			})
			if m.skillsTab.Peek() {
				return
			}
			hint := func() string {
				if state() == "all" {
					return "全不选该分类"
				}
				return "全选该分类"
			}
			ui.ButtonBase().Label(hint).Tooltip(hint).FocusRing(false).OnClick(func() {
				add := ui.Untrack(state) != "all"
				m.choose(func(current capability, all []string) capability {
					if current.auto() {
						current = capability{}
					}
					return current.with(names, all, add)
				})()
			}).Style(st.Size(22), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(5), st.TextColor(kit.Tertiary), st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), kit.FocusRing).Children(func() {
				ui.Show(func() bool { return state() == "all" }, func() { kit.Icon("square-minus", 14) }, func() { kit.Icon("square-check", 14) })
			})
		})
		if grid {
			ui.Row().Style(st.Wrap(true), st.Gap(6), st.Padding(2, 8, 4, 8)).Children(func() {
				for _, entry := range group.Entries {
					m.tile(group, entry)
				}
			})
			return
		}
		for _, entry := range group.Entries {
			m.row(entry)
		}
	})
}

func badge(text string, size float32) {
	ui.Text(text).Style(st.NoShrink(true), st.Padding(0, 4), st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(4), st.TextColor(kit.Tertiary), kit.Font(size), st.FontWeight(st.Regular), st.LineHeight(1.5), st.NoWrap(true))
}

func (m *capabilityMenu) entry(entry menuEntry) (checked func() bool, toggle func()) {
	checked = func() bool { value := m.value(); return !value.auto() && value.has(entry.Name) }
	return checked, m.choose(func(current capability, all []string) capability { return current.toggle(entry.Name, all) })
}

func (m *capabilityMenu) tile(group menuGroup, entry menuEntry) {
	icon := toolIcon(entry.Name, group.Icon)
	if group.MCP {
		icon = "plug"
	}
	checked, toggle := m.entry(entry)
	ui.ButtonBase().Role(ui.RoleCheckBox).Label(entry.Label).Tooltip(entry.Label+"："+entry.Detail).Checked(checked).FocusRing(false).OnClick(toggle).Style(
		st.Size(32), st.Align(st.Center), st.Justify(st.Center), st.Radius(8), st.Background(kit.Hover), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text)), kit.FocusRing, kit.Colors(150*time.Millisecond),
		st.When(checked, st.Background(kit.Fade(kit.Text, 0.18)), st.TextColor(kit.Text), st.Shadow(st.BoxShadow{Spread: 1, Inset: true, Color: kit.Fade(kit.Text, 0.28)})),
	).Children(func() { kit.Icon(icon, 16) })
}

func (m *capabilityMenu) row(entry menuEntry) {
	checked, toggle := m.entry(entry)
	ui.ButtonBase().Role(ui.RoleCheckBox).Label(entry.Label).Checked(checked).FocusRing(false).OnClick(toggle).Style(
		st.Direction(st.Horizontal), st.Width(st.Fill), st.NoShrink(true), st.Align(st.Start), st.Justify(st.Start), st.Gap(10), st.Padding(7, 8), st.Radius(8), st.TextColor(kit.Text), st.Hover(st.Background(kit.Hover)), kit.FocusRing,
	).Children(func() {
		ui.Row().Style(
			st.Size(15), st.NoShrink(true), st.MarginTop(2), st.Align(st.Center), st.Justify(st.Center), st.BorderWidth(1.5), st.BorderColor(kit.Tertiary), st.Radius(4), st.TextColor(kit.OnPrimary), kit.Colors(kit.Quick),
			st.When(checked, st.BorderColor(kit.SwitchOn), st.Background(kit.SwitchOn)),
		).Children(func() { ui.Show(checked, func() { kit.Icon("check", 11) }) })
		ui.Column().Style(kit.Grow, st.Gap(1)).Children(func() {
			ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
				ui.Text(entry.Label).Style(kit.Font(14), st.FontWeight(st.Semibold), st.LineHeight(1.4), st.MinWidth(0))
				if entry.Badge != "" {
					badge(entry.Badge, 10)
				}
			})
			ui.Text(entry.Detail).Style(kit.Font(12), st.LineHeight(1.45), st.MaxLines(2), st.TextColor(kit.Tertiary))
		})
	})
}

func (m *capabilityMenu) openServers() {
	m.tools.open.Set(false)
	m.s.OpenSettings("MCP 服务器")
}

func (m *capabilityMenu) mcp() {
	open := m.s.mcpExpanded
	// 上次展开的状态会保留，每次显示都要重新读取；工具目录更新后服务的状态也可能变了。
	ui.WatchFunc(func() bool { m.s.tools.Get(); return open.Get() }, func(shown, _ bool) {
		if shown {
			m.readServers()
		}
	}, nil)
	chosen := func() []string { return m.toolSelection().MCPServers }
	set := func(servers []string, enabled bool) {
		m.setTools(ui.Untrack(m.toolSelection).withServers(servers, enabled, m.s.tools.Peek()))
	}
	small := func(icon func(), label string, run func()) {
		ui.ButtonBase().Label(label).Tooltip(label).FocusRing(false).OnClick(run).Style(st.Size(26), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(13), st.TextColor(kit.Text), st.Hover(st.Background(kit.Hover)), kit.FocusRing).Children(icon)
	}
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Border), section(2)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(4), st.Padding(6, 10, 6, 6)).Children(func() {
			ui.ButtonBase().Label("MCP 服务器").Expanded(open).FocusRing(false).OnClick(func() { open.Set(!open.Peek()) }).Style(
				st.Direction(st.Horizontal), kit.Grow, st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.Padding(4, 6), st.Radius(6), kit.Font(14), st.FontWeight(st.Semibold), kit.FocusRing,
			).Children(func() {
				kit.Turn(open, 14, 250*time.Millisecond).Style(st.TextColor(kit.Tertiary))
				kit.Icon("plug", 14)
				ui.Text("MCP 服务器").Style(st.NoWrap(true))
				ui.Show(func() bool { return len(chosen()) > 0 }, func() {
					ui.Text(func() string { return strconv.Itoa(len(chosen())) }).Style(st.TextColor(kit.Tertiary), st.FontWeight(st.Regular), kit.Tabular)
				})
			})
			small(func() { kit.Spinning("refresh", 14, m.loading, 700*time.Millisecond) }, "刷新 MCP 服务器", func() { m.readServers(); m.s.loadTools() })
			small(func() { kit.Icon("settings", 14) }, "打开 MCP 设置", m.openServers)
		})
		kit.Collapse(open.Get, func() {
			ui.Column().Style(st.Width(st.Fill), st.Padding(0, 14, 12, 14)).Children(func() {
				ui.Text("选择要为此对话启用的 MCP 服务器。").Style(st.MarginBottom(8), st.TextColor(kit.Tertiary), kit.Font(12))
				ui.Dynamic(func() {
					servers, loadErr := m.servers.Get(), m.loadErr.Get()
					switch {
					case !m.loaded.Get() && loadErr != "":
						ui.Column().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Padding(6, 0, 2, 0), st.TextColor(kit.Red), kit.Font(12)).Children(func() {
							ui.Text("读取失败：" + loadErr).Style(st.MaxLines(2))
							roundPill("重试", m.readServers, solidPill)
						})
					case !m.loaded.Get():
						ui.Row().Role(ui.RoleStatus).Style(st.Width(st.Fill), st.Justify(st.Center), st.Margin(8, 0)).Children(func() { kit.Ring(12, 1.5, kit.Secondary, kit.Border, 700*time.Millisecond) })
					case len(servers) == 0:
						ui.Column().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Padding(6, 0, 2, 0), st.TextColor(kit.Tertiary), kit.Font(12)).Children(func() {
							kit.Icon("server", 18)
							ui.Text("未安装 MCP 服务器")
							roundPill("安装服务器", m.openServers, solidPill)
						})
					default:
						m.serverList(servers, chosen, set)
					}
				})
			})
		})
	})
}

func (m *capabilityMenu) serverList(servers []mcpServer, chosen func() []string, set func([]string, bool)) {
	ui.Row().Style(st.Gap(6)).Children(func() {
		roundPill("全选", func() {
			var names []string
			for _, server := range servers {
				names = append(names, server.Name)
			}
			set(names, true)
		}, solidPill)
		roundPill("清除全部", func() { set(ui.Untrack(chosen), false) }, ghostPill)
	})
	ui.ScrollView().Style(st.Width(st.Fill), st.MaxHeight(120), st.MarginTop(6)).Children(func() {
		for _, server := range servers {
			checked := func() bool {
				for _, name := range chosen() {
					if name == server.Name {
						return true
					}
				}
				return false
			}
			failed := server.State == "disconnected" && server.LastError != ""
			ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(5, 0), kit.Font(13)).Children(func() {
				kit.SmallSwitch(checked, server.Name, func() { set([]string{server.Name}, !ui.Untrack(checked)) })
				switch {
				case server.State == "connecting":
					kit.Ring(12, 1.5, kit.Secondary, kit.Border, 700*time.Millisecond).Label("连接中")
				case server.State == "connected":
					kit.Icon("circle-check-big", 13).Style(st.TextColor(kit.Green))
				case failed:
					kit.Icon("circle-alert", 13).Style(st.TextColor(kit.Red))
				default:
					kit.Icon("server", 13).Style(st.TextColor(kit.Tertiary))
				}
				ui.Text(server.Name).Style(kit.Grow, st.SingleLine(true))
				if failed {
					ui.Text("错误").Tooltip(server.LastError).Style(st.NoShrink(true), st.Padding(0, 5), st.Radius(4), st.Background(kit.Fade(kit.Red, 0.16)), st.TextColor(kit.Red), kit.Font(10))
				}
			})
		}
	})
}

func (m *capabilityMenu) footer() {
	ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Border), section(3)).Children(func() {
		ui.Row().Style(st.Height(30), st.Margin(8, 10), st.Align(st.Center), st.Gap(6), st.Padding(0, 10), st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(8), st.TextColor(kit.Tertiary), kit.FieldRingWithin, kit.Colors(kit.Quick)).Children(func() {
			kit.Icon("search", 13)
			input := ui.TextInputBase(m.query).Placeholder("搜索工具与技能…")
			input.Label("搜索工具与技能").FocusRing(false).Style(kit.Grow, kit.Font(13), st.TextColor(kit.Text), st.PlaceholderColor(kit.Tertiary))
			if m.tools.focus.Peek() {
				input.AutoFocus()
			}
			ui.Watch(m.tools.focus.Get, func(now, before bool) {
				if now && !before {
					input.Focus()
				}
			})
		})
		ui.Row().Role(ui.RoleTabList).Label("能力类型").Style(st.Width(st.Fill), st.Align(st.Center), st.Padding(0, 6), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Border)).Children(func() {
			tools := func() int {
				value := m.toolSelection()
				return value.count(m.s.tools.Get().toolNames(value.MCPServers))
			}
			m.tab("工具", false, tools)
			m.tab("技能", true, func() int { return m.skillSelection().count(m.s.tools.Get().skillRefs()) })
			ui.Spacer()
			ui.Show(func() bool { return !m.skillsTab.Get() }, func() {
				ui.ButtonBase().Label("切换布局").Tooltip("切换布局").FocusRing(false).OnClick(func() {
					tools := ui.Untrack(m.toolSelection)
					if tools.Layout == "grid" {
						tools.Layout = "list"
					} else {
						tools.Layout = "grid"
					}
					m.setTools(tools)
				}).Style(st.Size(28), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(6), st.Hover(st.Background(kit.Hover)), kit.FocusRing).Children(func() {
					ui.Show(m.grid, func() { kit.Icon("layout-list", 15) }, func() { kit.Icon("layout-grid", 15) })
				})
			})
		})
	})
}

func (m *capabilityMenu) tab(label string, skills bool, count func() int) {
	selected := func() bool { return m.skillsTab.Get() == skills }
	ui.ButtonBase().Role(ui.RoleTab).Label(label).AccessSelected(selected).FocusRing(false).OnClick(func() { m.skillsTab.Set(skills) }).Style(
		st.Direction(st.Horizontal), st.Position(st.Relative), st.Align(st.Center), st.Gap(4), st.Padding(10), st.TextColor(kit.Tertiary), kit.Font(14), st.Hover(st.TextColor(kit.Text)), st.When(selected, st.TextColor(kit.Text), st.FontWeight(st.Semibold)), kit.FocusRing,
	).Children(func() {
		ui.Text(label)
		ui.Show(func() bool { return count() > 0 }, func() {
			ui.Text(func() string { return strconv.Itoa(count()) }).Style(kit.Font(11), kit.Tabular)
		})
		// 指示线在页签上边缘，盖住分隔线。
		ui.Show(selected, func() {
			ui.Box().Style(st.Position(st.Absolute), st.Top(-1), st.Left(6), st.Right(6), st.Height(2), st.Radius(1), st.Background(kit.Text), ui.Animate(&ui.Transition{Animation: kit.Snappy, Match: m}))
		})
	})
}
