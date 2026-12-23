package app

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// View 是远程窗口的内容。
func (r *RemoteClient) View() {
	s := r.chat
	s.mountTheme()
	ui.Watch(r.title, func(title, _ string) { r.window.SetTitle(title) })
	ui.Column().Role(ui.RoleMain).Label("远程客户端").Style(fill(), st.Background(kit.Surface), st.TextColor(kit.Text)).Children(func() {
		ui.Show(r.paired, func() {
			chrome := func() bool { return !r.full.Get() || r.screen.Get() == nil }
			ui.Show(chrome, r.header)
			ui.Show(func() bool { return r.reason.Get() != "" }, r.banner)
			ui.DynamicOn(r.screen.Get, func(screen *remoteScreen) {
				if screen != nil {
					screen.viewPage()
					return
				}
				ui.DynamicOn(func() remotePageKind { return r.page.Get().kind }, func(kind remotePageKind) {
					switch kind {
					case remoteProjects:
						r.projectsView()
					case remoteSessions:
						r.sessionsView()
					case remoteChat:
						r.chatView()
					}
				})
			})
		}, r.pairView)
	})
	s.notices.View()
}

func (r *RemoteClient) pairView() {
	ui.Column().Style(fill(), st.Align(st.Center), st.Justify(st.Center), st.Padding(24)).Children(func() {
		ui.Column().Style(st.Width(st.Fill), st.MaxWidth(380), st.Gap(12)).Children(func() {
			ui.Text("连接到 Biny").Role(ui.RoleHeading).Style(kit.Font(20), st.FontWeight(st.Semibold))
			ui.Text("粘贴主机 Biny「设置 → 远程访问」中的配对链接。连接全程端到端加密，中继只转发密文。").Style(kit.Font(13), st.LineHeight(1.6), st.TextColor(kit.Secondary))
			ui.Column().Style(st.Width(st.Fill), st.Gap(6), st.MarginTop(8)).Children(func() {
				ui.Text("配对链接").Style(kit.Font(12), st.TextColor(kit.Secondary))
				// 链接等同于密码，不在屏幕上显示。
				kit.Field(r.input, "配对链接", "biny://connect?...").Password(true).OnSubmit(r.pair).Disabled(r.connecting)
			})
			ui.DynamicOn(r.connecting.Get, func(busy bool) {
				label := "连接"
				if busy {
					label = "正在连接…"
				}
				kit.PrimaryButton(label, r.pair).Busy(busy).Disabled(func() bool { return busy || r.input.Get() == "" }).Style(st.AlignSelf(st.Start))
			})
			kit.ErrorText(r.pairError)
			ui.Text("配对链接拥有主机上全部项目的访问权，只使用来自你自己设备的链接。").Style(kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Tertiary))
		})
	})
}

func (r *RemoteClient) header() {
	title := func() string {
		page := r.page.Get()
		switch {
		case r.screen.Get() != nil:
			return "电脑画面"
		case page.kind == remoteSessions:
			return page.project.Name
		case page.kind == remoteChat:
			return firstOf(page.title, "未命名会话")
		}
		return "项目"
	}
	route := func() string {
		host := r.host.Get()
		via := host.Relay
		if host.Direct {
			via = "局域网直连"
		}
		return host.HostName + " · " + via + " · 端到端加密"
	}
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(9, 12), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
		ui.Show(func() bool { return r.screen.Get() != nil || r.page.Get().kind != remoteProjects }, func() {
			kit.FilledIconButton("arrow-left", 30, 16, "返回", r.back)
		})
		ui.Column().Style(kit.Grow, st.Gap(1), st.PaddingLeft(2)).Children(func() {
			kit.Ellipsis(title).Role(ui.RoleHeading).Style(kit.Font(14), st.FontWeight(st.Semibold))
			kit.Ellipsis(route).Style(kit.Font(11), st.TextColor(kit.Tertiary))
		})
		ui.Show(func() bool { return r.screen.Get() == nil }, func() {
			kit.FilledIconButton("display", 30, 16, "电脑画面", r.openScreen).Disabled(func() bool { return !r.online.Get() })
		})
		ui.Show(r.confirming, func() {
			kit.Button("确认断开", r.disconnect).Style(st.TextColor(kit.Red))
			kit.GhostButton("取消", r.keep)
		}, func() { kit.GhostButton("断开", r.askDisconnect) })
	})
}

func (r *RemoteClient) banner() {
	ui.Row().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(10), st.Padding(9, 14), st.Background(kit.AmberBg)).Children(func() {
		ui.Text(func() string {
			text := r.reason.Get() + " 未完成的操作不会自动重发。"
			if r.scheduled.Get() {
				text += "正在准备自动重连…"
			}
			return text
		}).Style(kit.Grow, kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Amber))
		ui.DynamicOn(r.connecting.Get, func(busy bool) {
			label := "重新连接"
			if busy {
				label = "正在连接…"
			}
			kit.Button(label, func() { r.connect(0) }).Busy(busy).Disabled(busy)
		})
	})
}

func remoteHint(text string) {
	ui.Text(text).Role(ui.RoleStatus).Style(st.Padding(16), kit.Font(13), st.TextColor(kit.Secondary))
}

// remoteProblem 显示一条错误和对应的处理按钮。
func remoteProblem(problem *ui.Signal[string], label string, run func(), online func() bool) {
	ui.Show(func() bool { return problem.Get() != "" }, func() {
		ui.Row().Role(ui.RoleAlert).Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Padding(8, 14)).Children(func() {
			ui.Text(problem.Get).Selectable().Style(kit.Grow, kit.Font(12), st.LineHeight(1.5), st.TextColor(kit.Red))
			kit.GhostButton(label, run).Disabled(func() bool { return !online() })
		})
	})
}

var remoteRow = st.Of(
	st.Direction(st.Vertical), st.Width(st.Fill), st.NoShrink(true), st.Align(st.Start), st.Gap(2), st.Padding(10, 12), st.Radius(10),
	st.Hover(st.Background(kit.Hover)), st.Disabled(st.Opacity(0.5)), kit.FocusRing, kit.Interactive(kit.Quick),
)

func remoteScroll(label string, content func()) {
	ui.ScrollView().Role(ui.RoleGroup).Label(label).Style(st.Width(st.Fill), kit.GrowDown, st.Padding(8), st.Gap(2)).Children(content)
}

func (r *RemoteClient) projectsView() {
	list := r.projects
	offline := func() bool { return !r.online.Get() }
	remoteProblem(list.err, "重试", r.loadProjects, r.online.Get)
	remoteScroll("项目", func() {
		ui.Show(func() bool { return !list.loaded.Get() && list.err.Get() == "" }, func() { remoteHint("正在读取项目…") })
		ui.Show(func() bool { return list.loaded.Get() && len(list.items.Get()) == 0 }, func() { remoteHint("主机上还没有项目。") })
		ui.For(list.items.Get, func(project remoteProject) remoteProject { return project }, func(project remoteProject) {
			ui.ButtonBase().Label(project.Name).FocusRing(false).Disabled(offline).OnClick(func() { r.openProject(project) }).Style(remoteRow).Children(func() {
				kit.Ellipsis(project.Name).Style(st.FontWeight(st.Medium))
				kit.Ellipsis(project.Path).Style(kit.Font(12), st.TextColor(kit.Tertiary))
			})
		})
	})
}

func (r *RemoteClient) sessionsView() {
	list := r.sessions
	blocked := func() bool { return list.busy.Get() || !r.online.Get() }
	ui.Row().Style(st.NoShrink(true), st.Padding(12, 14, 4, 14)).Children(func() { kit.PrimaryButton("新建会话", r.createSession).Disabled(blocked) })
	remoteProblem(list.err, "重试", func() { r.loadSessions("") }, r.online.Get)
	remoteScroll("会话", func() {
		ui.Show(func() bool { return !list.loaded.Get() && list.err.Get() == "" }, func() { remoteHint("正在读取会话…") })
		ui.Show(func() bool { return list.loaded.Get() && len(list.items.Get()) == 0 }, func() { remoteHint("这个项目还没有会话。") })
		ui.For(list.items.Get, func(session remoteSession) remoteSession { return session }, func(session remoteSession) {
			title := firstOf(session.Title, "未命名会话")
			ui.ButtonBase().Label(title).FocusRing(false).Disabled(blocked).OnClick(func() { r.openSession(r.page.Peek().project, session) }).Style(remoteRow).Children(func() {
				kit.Ellipsis(title).Style(st.FontWeight(st.Medium))
			})
		})
		ui.Show(func() bool { return list.cursor.Get() != "" }, func() {
			kit.Button("加载更多", func() { r.loadSessions(list.cursor.Peek()) }).Disabled(blocked).Style(st.AlignSelf(st.Center), st.Margin(8, 0))
		})
	})
}

func (r *RemoteClient) chatView() {
	s := r.chat
	ui.Show(func() bool { return s.session.Get() != "" && !s.loading.Get() && len(s.rows.Get()) == 0 }, func() {
		ui.Box().Style(st.Width(st.Fill), kit.GrowDown).Children(func() { remoteHint("这个会话还没有消息。") })
	}, s.timelineView)
	remoteProblem(r.problem, "刷新", r.refresh, r.online.Get)
	ui.Show(func() bool { return s.session.Get() == "" && !s.loading.Get() && r.problem.Get() == "" }, func() {
		ui.Row().Style(st.NoShrink(true), st.Padding(8, 14)).Children(func() {
			kit.Button("重新读取会话", r.refresh).Disabled(func() bool { return !r.online.Get() })
		})
	})
	r.composerView()
}

func (r *RemoteClient) composerView() {
	s := r.chat
	busy := func() bool { return s.state.Get().Busy }
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.End), st.Gap(8), st.Padding(10, 14, 14, 14), st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
		area := ui.TextAreaBase(r.draft).Lines(2, 5).Placeholder(func() string {
			switch {
			case !r.online.Get():
				return "连接已断开，重连后可继续发送…"
			case busy():
				return "当前回合运行中，可提前编辑下一条消息…"
			}
			return "发送消息到主机 Biny"
		})
		area.OnTextKey(func(k ui.TextKey) bool {
			if k.Key != ui.KeyEnter || k.Mods&ui.Shift != 0 || area.Composing() {
				return false
			}
			// 回合进行中也不换行，草稿留在原处。
			r.send()
			return true
		})
		area.Label("消息输入").Disabled(func() bool { return !r.online.Get() }).FocusRing(false).Style(kit.FieldStyle, kit.Grow, st.LineHeight(1.5)).AutoFocus()
		ui.Show(busy, func() {
			kit.Button("停止", s.Stop).Style(st.TextColor(kit.Red)).Disabled(func() bool { return !r.online.Get() || s.stopping.Get() != "" })
		}, func() {
			kit.PrimaryButton("发送", r.send).Disabled(func() bool { return r.draft.Get() == "" || !r.canSend() })
		})
	})
}
