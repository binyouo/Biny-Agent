package settings

import (
	"fmt"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type remoteDevice struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	App           string `json:"app"`
	LastSeen      string `json:"lastSeen"`
	RemoteControl string `json:"remoteControl"`
	Online        bool   `json:"online"`
}

type remoteAccessStatus struct {
	State          string         `json:"state"`
	Relay          string         `json:"relay"`
	OfficialRelay  bool           `json:"officialRelay"`
	HasToken       bool           `json:"hasToken"`
	TokenRejected  bool           `json:"tokenRejected"`
	PairingURL     string         `json:"pairingUrl"`
	Connections    int            `json:"connections"`
	Error          string         `json:"error"`
	HostName       string         `json:"hostName"`
	CustomHostName string         `json:"customHostName"`
	Devices        []remoteDevice `json:"devices"`
	Persistent     bool           `json:"persistent"`
}

type remoteHostStatus struct {
	State     string `json:"state"`
	Error     string `json:"error"`
	LatencyMs int    `json:"latencyMs"`
}

type remoteHost struct {
	ID           string           `json:"id"`
	Name         string           `json:"name"`
	SSHTarget    string           `json:"sshTarget"`
	Port         int              `json:"port"`
	Status       remoteHostStatus `json:"status"`
	ProjectCount int              `json:"projectCount"`
}

type remoteHostCandidate struct {
	Alias, Hostname, User string
	Port                  int
}

type remoteHostsSnapshot struct {
	Hosts     []remoteHost          `json:"hosts"`
	SSHConfig []remoteHostCandidate `json:"sshConfig"`
}

type remoteDirectoryEntry struct {
	Name        string `json:"name"`
	IsDirectory bool   `json:"isDirectory"`
}

type remoteDirectory struct {
	Path    string                 `json:"path"`
	Parent  *string                `json:"parent"`
	Entries []remoteDirectoryEntry `json:"entries"`
}

type remoteBrowse struct {
	hostID, hostName string
	dir              *remoteDirectory
	loading          bool
	failure          string
}

type remotePage struct {
	*Center
	status *remote[remoteAccessStatus]
	hosts  *remote[remoteHostsSnapshot]
	work   *task

	hostName      *ui.Signal[string]
	hostNameDirty *ui.Signal[bool]
	customRelay   *ui.Signal[bool]
	relayDraft    *ui.Signal[string]
	relayDirty    *ui.Signal[bool]
	token         *ui.Signal[string]
	secretVisible *ui.Signal[bool]
	qr            *ui.Signal[*ui.Bitmap]
	qrError       *ui.Signal[string]
	pairingSeq    int
	copied        *ui.Signal[bool]
	notice        *ui.Signal[string]
	browse        *ui.Signal[*remoteBrowse]
	newTarget     *ui.Signal[string]
	newName       *ui.Signal[string]
}

func (c *Center) remotePage() {
	r := &remotePage{
		Center:   c,
		status:   newRemote[remoteAccessStatus](c, "remoteAccessStatus", nil),
		hosts:    newRemote[remoteHostsSnapshot](c, "remoteHosts", nil),
		work:     c.task(),
		hostName: ui.NewSignal(""), hostNameDirty: ui.NewSignal(false),
		customRelay: ui.NewSignal(false), relayDraft: ui.NewSignal(""), relayDirty: ui.NewSignal(false),
		qr: ui.NewSignal[*ui.Bitmap](nil), qrError: ui.NewSignal(""),
		token: ui.NewSignal(""), secretVisible: ui.NewSignal(false), copied: ui.NewSignal(false),
		notice: ui.NewSignal(""), browse: ui.NewSignal[*remoteBrowse](nil),
		newTarget: ui.NewSignal(""), newName: ui.NewSignal(""),
	}
	ui.Current().After(0, r.load)
	ui.Watch(func() string { return r.status.get().activePairing() }, func(next, _ string) { r.loadPairing(next) })
	ui.OnCleanup(func() { r.pairingSeq++ })
	ui.Watch(c.remoteVersion.Get, func(_, _ int) { r.status.load() })
	ui.Watch(func() string { return r.status.get().CustomHostName }, func(next, _ string) {
		if !r.hostNameDirty.Peek() {
			r.hostName.Set(next)
		}
	})
	ui.Watch(func() string {
		status := r.status.get()
		if status.OfficialRelay {
			return "official"
		}
		return "custom:" + status.Relay
	}, func(next, _ string) {
		if r.relayDirty.Peek() {
			return
		}
		if next == "official" {
			r.relayDraft.Set("")
		} else {
			r.relayDraft.Set(strings.TrimPrefix(next, "custom:"))
		}
	})
	r.view()
}

func (r *remotePage) load() {
	r.status.load()
	r.hosts.load()
}

func (r *remotePage) adopt(status remoteAccessStatus) {
	r.status.use(status)
	r.notice.Set("")
}

func (r *remotePage) refresh() {
	r.load()
}

func (r *remotePage) toggle(on bool) {
	status := r.status.get()
	if !on && status.Connections > 0 {
		r.ask(question{title: "停用手机连接？", text: fmt.Sprintf("当前有 %d 台设备在线，停用后它们会立即断开。", status.Connections), action: "停用", yes: func() {
			r.work.run("toggle", r.adopt, "remoteAccessStop")
		}})
		return
	}
	method := "remoteAccessStop"
	if on {
		method = "remoteAccessStart"
	}
	r.work.run("toggle", r.adopt, method)
}

func (r *remotePage) commitHostName() {
	next := strings.TrimSpace(r.hostName.Peek())
	if next == r.status.get().CustomHostName {
		r.hostNameDirty.Set(false)
		return
	}
	r.work.run("hostname", func(status remoteAccessStatus) {
		r.hostNameDirty.Set(false)
		r.adopt(status)
		r.notice.Set("设备名称已保存。")
	}, "remoteAccessSetHostName", next)
}

func (r *remotePage) chooseRelay(mode string) {
	status := r.status.get()
	if mode == "custom" {
		r.customRelay.Set(true)
		r.relayDirty.Set(true)
		if status.OfficialRelay {
			r.relayDraft.Set("")
		} else {
			r.relayDraft.Set(status.Relay)
		}
		return
	}
	if status.OfficialRelay {
		r.customRelay.Set(false)
		r.relayDirty.Set(false)
		return
	}
	useOfficial := func() {
		r.customRelay.Set(false)
		r.relayDirty.Set(false)
		r.work.run("relay", func(status remoteAccessStatus) {
			r.relayDraft.Set("")
			r.adopt(status)
		}, "remoteAccessSetRelay", desk.Null)
	}
	if status.State != "disabled" {
		r.ask(question{title: "切回 Biny 中继？", text: "会生成新的配对码，已配对设备需要重新扫码。", action: "切换", yes: useOfficial})
		return
	}
	useOfficial()
}

func (r *remotePage) useRelay() {
	value := strings.TrimSpace(r.relayDraft.Peek())
	if value == "" {
		return
	}
	r.work.run("relay", func(status remoteAccessStatus) {
		r.relayDirty.Set(false)
		r.customRelay.Set(!status.OfficialRelay)
		r.adopt(status)
	}, "remoteAccessSetRelay", value)
}

func (r *remotePage) saveToken() {
	value := strings.TrimSpace(r.token.Peek())
	if value == "" {
		return
	}
	r.work.run("token", func(status remoteAccessStatus) {
		r.token.Set("")
		r.adopt(status)
		r.notice.Set("中继令牌已保存。")
	}, "remoteAccessSetToken", value)
}

func (r *remotePage) clearToken() {
	r.ask(question{title: "清除中继令牌？", text: "清除后这台电脑无法再注册到需要令牌的中继。", action: "清除", yes: func() {
		r.work.run("token", func(status remoteAccessStatus) {
			r.token.Set("")
			r.adopt(status)
		}, "remoteAccessSetToken", desk.Null)
	}})
}

func (r *remotePage) regenerate() {
	r.ask(question{title: "重新生成配对码？", text: "旧链接立即失效，已配对设备会断开并需要重新扫码配对。", action: "重新生成", yes: func() {
		r.work.run("regenerate", r.adopt, "remoteAccessRegenerate")
	}})
}

func (r *remotePage) removeDevice(device remoteDevice) {
	r.ask(question{title: "移除「" + device.Name + "」？", text: "配对码会随之更换，所有设备立即断开；其他设备需要用新的配对链接重新连接。", action: "移除", yes: func() {
		r.work.run("device", r.adopt, "remoteAccessRemoveDevice", device.ID)
	}})
}

func (r *remotePage) setRemoteControl(device remoteDevice, policy string) {
	if policy == "" {
		policy = "ask"
	}
	r.work.run("device", r.adopt, "remoteAccessSetRemoteControl", device.ID, policy)
}

func (r *remotePage) addHost() {
	target := strings.TrimSpace(r.newTarget.Peek())
	if target == "" || r.work.busy() {
		return
	}
	input := doc{"sshTarget": target}
	if name := strings.TrimSpace(r.newName.Peek()); name != "" {
		input["name"] = name
	}
	r.work.run("host", func(next remoteHostsSnapshot) {
		r.newTarget.Set("")
		r.newName.Set("")
		r.hosts.use(next)
		r.notice.Set("远程主机已添加。")
	}, "remoteHostCreate", input)
}

func (r *remotePage) hostAction(name, method string, host remoteHost) {
	r.work.run("host", func(next remoteHostsSnapshot) { r.hosts.use(next) }, method, host.ID)
}

func (r *remotePage) removeHost(host remoteHost) {
	r.ask(question{title: "移除远程主机「" + host.Name + "」？", text: "已添加到本机的远程项目不会被删除。", action: "移除", yes: func() {
		r.hostAction("host", "remoteHostRemove", host)
	}})
}

func (r *remotePage) openBrowse(host remoteHost) {
	state := &remoteBrowse{hostID: host.ID, hostName: host.Name, loading: true}
	r.browse.Set(state)
	r.loadBrowse(state, nil)
}

func (r *remotePage) loadBrowse(state *remoteBrowse, path any) {
	args := []any{state.hostID}
	if path != nil {
		args = append(args, path)
	}
	r.Client.Invoke(func(dir remoteDirectory, err error) {
		if r.browse.Peek() != state {
			return
		}
		next := *state
		next.loading = false
		if err != nil {
			next.failure = err.Error()
			r.browse.Set(&next)
			return
		}
		next.failure = ""
		next.dir = &dir
		r.browse.Set(&next)
	}, "remoteHostBrowse", args...)
}

func (r *remotePage) openRemoteProject(state *remoteBrowse) {
	if state.dir == nil || r.work.busy() {
		return
	}
	if !r.work.start("open") {
		return
	}
	r.Client.Invoke(func(workspace desk.Workspace, err error) {
		r.work.finish(err)
		if err != nil {
			return
		}
		r.browse.Set(nil)
		r.notice.Set("已添加远程项目：" + workspace.Project.Name)
		if r.hooks.OpenWorkspace != nil {
			r.closeThen(func() { r.hooks.OpenWorkspace(workspace) })
		}
	}, "remoteHostOpenProject", state.hostID, state.dir.Path)
}

func (r *remotePage) view() {
	r.body()
	r.remoteClientSection()
	ui.DynamicOn(r.browse.Get, func(state *remoteBrowse) {
		if state == nil {
			return
		}
		r.browseLayer(state)
	})
}

func (r *remotePage) body() {
	problem := func() string {
		if message := r.work.err.Get(); message != "" {
			return message
		}
		return r.status.err.Get()
	}
	failure(problem, func() { r.work.err.Set(""); r.refresh() })
	ui.Show(func() bool { return !r.status.ready.Get() && r.status.err.Get() == "" }, func() {
		note("正在读取连接状态…")
	})
	ui.Show(func() bool { return r.notice.Get() != "" }, func() {
		ui.Text(r.notice.Get).Role(ui.RoleStatus).Style(caption, st.TextColor(kit.Green))
	})
	ui.Show(r.status.ready.Get, func() {
		r.connection()
		ui.Show(func() bool { return r.status.get().State != "disabled" }, r.pairing)
		r.hostsSection()
	})
}

func remoteStateText(status remoteAccessStatus) string {
	switch status.State {
	case "disabled":
		return "已停用，手机无法连接这台电脑。"
	case "connecting":
		return "正在连接中继…"
	case "connected":
		if status.Connections > 0 {
			return fmt.Sprintf("已连接 · %d 台设备在线", status.Connections)
		}
		return "已连接 · 等待手机扫码"
	case "reconnecting":
		return "中继已断开，正在重连…"
	case "error":
		return "连接失败"
	default:
		return status.State
	}
}

func relayHost(value string) string {
	if parsed, err := urlParse(value); err == nil && parsed != "" {
		return parsed
	}
	return value
}

func urlParse(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if i := strings.Index(trimmed, "://"); i >= 0 {
		rest := trimmed[i+3:]
		if slash := strings.Index(rest, "/"); slash >= 0 {
			rest = rest[:slash]
		}
		return rest, nil
	}
	return "", fmt.Errorf("not a url")
}

func (r *remotePage) connection() {
	enabled := func() bool { return r.status.get().State != "disabled" }
	busy := func() bool { return r.work.busy() }
	disabled := func() bool { return r.work.busy() || !r.status.ready.Get() }
	relayMode := func() string {
		if r.customRelay.Get() || !r.status.get().OfficialRelay {
			return "custom"
		}
		return "official"
	}
	section("连接", func() {
		rows(func() {
			switchRow("允许手机连接", func() string { return remoteStateText(r.status.get()) }, enabled, r.toggle, disabled)
			row("设备名称", "手机上显示的这台电脑的名称。", func() {
				field := ui.TextInputBase(r.hostName).Placeholder(func() string { return r.status.get().HostName })
				field.Label("设备名称").FocusRing(false).Style(fieldBase, st.Width(200))
				field.OnChange(func() { r.hostNameDirty.Set(true) }).OnSubmit(r.commitHostName)
				field.OnFocus(func(in bool) {
					if !in {
						r.commitHostName()
					}
				}).Disabled(disabled)
			})
			row("中继", func() string {
				status := r.status.get()
				if relayMode() == "official" {
					return "内置的 Biny 中继（" + relayHost(status.Relay) + "），无需部署。"
				}
				if !status.OfficialRelay {
					return "自建中继：" + relayHost(status.Relay)
				}
				return "填写自建中继的 HTTPS 地址后生效。"
			}, func() {
				segmented("中继", []option{{"official", "Biny 中继"}, {"custom", "自建中继"}}, relayMode, r.chooseRelay, disabled)
			})
			ui.Show(func() bool { return relayMode() == "custom" }, func() {
				row("中继地址", func() string {
					if enabled() {
						return "更换中继会生成新的配对码，手机需要重新扫码。"
					}
					return "填写自己部署的中继 HTTPS 地址。"
				}, func() {
					ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
						field := ui.TextInputBase(r.relayDraft).Placeholder("https://relay.example.com")
						field.Label("中继地址").FocusRing(false).Style(fieldBase, st.Width(220))
						field.OnChange(func() { r.relayDirty.Set(true) }).Disabled(busy)
						ui.Show(func() bool {
							return strings.TrimSpace(r.relayDraft.Get()) != "" && strings.TrimSpace(r.relayDraft.Get()) != r.status.get().Relay
						}, func() {
							button("使用", secondary, r.useRelay).Disabled(busy)
						})
					})
				})
			})
			row("中继令牌", func() string {
				status := r.status.get()
				switch {
				case status.TokenRejected && status.HasToken:
					return "中继拒绝了这个令牌，请换一个有效的令牌。"
				case status.TokenRejected:
					return "这个中继需要令牌，请先粘贴令牌。"
				case status.HasToken && !status.Persistent:
					return "令牌仅在本次运行期间有效。"
				case status.HasToken:
					return "已保存，只加密存放在这台电脑上。"
				default:
					return "电脑注册到中继时需要；手机扫码不需要令牌。"
				}
			}, func() {
				ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
					field := ui.TextInputBase(r.token).Placeholder(func() string {
						if r.status.get().HasToken {
							return "已保存，输入新令牌可替换"
						}
						return "粘贴中继令牌"
					})
					field.Password(true).Label("中继令牌").FocusRing(false).Style(fieldBase, st.Width(200))
					field.OnSubmit(r.saveToken).Disabled(busy)
					ui.Show(func() bool { return strings.TrimSpace(r.token.Get()) != "" }, func() {
						button("保存", secondary, r.saveToken).Disabled(busy)
					}, func() {
						ui.Show(func() bool { return r.status.get().HasToken }, func() {
							button("清除", quiet, r.clearToken).Disabled(busy)
						})
					})
				})
			})
		})
	})
	ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(6), st.Padding(0, 2), caption, st.TextColor(kit.Tertiary)).Children(func() {
		kit.Icon("shield", 14)
		ui.Text("端到端加密始终开启：只有手机和这台电脑能解密内容，中继只转发密文。")
	})
	ui.Show(func() bool { return !r.status.get().Persistent }, func() {
		note("系统加密存储不可用：设置不会跨重启保存，重启后需要重新开启并配对。")
	})
	ui.Show(func() bool {
		status := r.status.get()
		return status.Error != "" && !status.TokenRejected
	}, func() {
		ui.Text(func() string { return r.status.get().Error }).Role(ui.RoleAlert).Style(caption, st.TextColor(kit.Red))
	})
}

func (r *remotePage) pairing() {
	busy := func() bool { return r.work.busy() }
	sectionAbout("配对手机", "用手机相机扫码即可打开 Biny 并通过加密通道连接。二维码包含密钥，只展示给自己的手机。", func() {
		ui.Show(func() bool { return len(r.status.get().Devices) > 0 }, func() {
			rows(func() {
				ui.For(func() []remoteDevice { return r.status.get().Devices }, func(d remoteDevice) string { return d.ID }, func(initial remoteDevice) {
					deviceOf := func() remoteDevice {
						for _, d := range r.status.get().Devices {
							if d.ID == initial.ID {
								return d
							}
						}
						return initial
					}
					row(func() string { return deviceOf().Name }, func() string {
						device := deviceOf()
						parts := []string{}
						if device.App != "" {
							parts = append(parts, device.App)
						}
						if device.Online {
							parts = append(parts, "在线")
						} else {
							parts = append(parts, "最近连接 "+remoteLastSeen(device.LastSeen))
						}
						return strings.Join(parts, " · ")
					}, func() {
						ui.Row().Style(st.Align(st.Center), st.Gap(8)).Children(func() {
							choose("远程控制 "+initial.Name, fixed([]option{{"ask", "每次询问"}, {"always", "始终允许"}}), func() string {
								if deviceOf().RemoteControl == "always" {
									return "always"
								}
								return "ask"
							}, func(value string) { r.setRemoteControl(ui.Untrack(deviceOf), value) }, busy)
							squareButton("trash", func() string { return "移除 " + deviceOf().Name }, danger, func() { r.removeDevice(ui.Untrack(deviceOf)) }).Disabled(busy)
						})
					})
				})
			})
		})
		ui.DynamicOn(func() string { return r.status.get().activePairing() }, func(link string) {
			if link != "" {
				ui.Column().Style(card, pad(12, 20), st.Gap(10)).Children(func() {
					ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
						ui.Text("配对链接").Style(heading)
						ui.Text("此链接拥有这台 Biny 的完全控制权，仅与自己的设备分享。").Style(caption, kit.Grow)
					})
					ui.Row().Style(st.Width(st.Fill), st.Align(st.Center), st.Gap(8)).Children(func() {
						text := func() string {
							if r.secretVisible.Get() {
								return r.status.get().PairingURL
							}
							return strings.Repeat("•", 36)
						}
						ui.Text(text).Selectable().Style(fontMono, kit.Grow, st.SingleLine(true))
						ui.DynamicOn(r.secretVisible.Get, func(visible bool) {
							icon, label := "eye", "显示"
							if visible {
								icon, label = "eye-off", "隐藏"
							}
							squareButton(icon, label, quiet, func() { r.secretVisible.Set(!visible) })
						})
						kit.IconButtonOf(func() string {
							if r.copied.Get() {
								return "check"
							}
							return "copy"
						}, 28, 15, "复制", func() {
							ui.Current().WriteClipboard(r.status.value.Peek().PairingURL)
							r.copied.Set(true)
							ui.Current().After(2*time.Second, func() { r.copied.Set(false) })
						}).Style(st.Size(px(28)), st.Radius(7), st.TextColor(kit.Tertiary), st.Hover(st.Background(actionBg)))
						squareButton("refresh", "重新生成", quiet, r.regenerate).Disabled(busy)
					})
					r.pairingImage(link)
				})
				return
			}
			ui.Column().Style(card, pad(16, 20), st.Align(st.Center), st.Gap(6)).Children(func() {
				ui.Text(func() string {
					if r.status.get().State == "error" {
						return "中继未连接，暂时无法生成配对链接"
					}
					return "正在连接中继…"
				}).Style(caption)
			})
		})
	})
}

var fontMono = st.Font(kit.MonoFont)

func remoteLastSeen(value string) string {
	if value == "" {
		return "未知"
	}
	parsed, err := time.Parse(time.RFC3339, value)
	if err != nil {
		parsed, err = time.Parse(time.RFC3339Nano, value)
	}
	if err != nil {
		return value
	}
	elapsed := time.Since(parsed)
	switch {
	case elapsed < time.Minute:
		return "刚刚"
	case elapsed < time.Hour:
		return fmt.Sprintf("%d 分钟前", int(elapsed.Minutes()))
	case elapsed < 24*time.Hour:
		return fmt.Sprintf("%d 小时前", int(elapsed.Hours()))
	default:
		return fmt.Sprintf("%d 天前", int(elapsed.Hours()/24))
	}
}

func (r *remotePage) hostsSection() {
	busy := func() bool { return r.work.busy() }
	sectionAbout("连接其他电脑", "通过 SSH 把另一台电脑上的项目加入本机；会话与设置留在本机。", func() {
		ui.Show(func() bool { return !r.hosts.ready.Get() && r.hosts.err.Get() == "" }, func() { note("正在读取远程主机…") })
		failure(r.hosts.err.Get, r.hosts.load)
		ui.Show(func() bool { return len(r.hosts.get().Hosts) > 0 }, func() {
			rows(func() {
				ui.For(func() []remoteHost { return r.hosts.get().Hosts }, func(h remoteHost) string { return h.ID }, func(initial remoteHost) {
					hostOf := func() remoteHost {
						for _, h := range r.hosts.get().Hosts {
							if h.ID == initial.ID {
								return h
							}
						}
						return initial
					}
					row(func() string { return hostOf().Name }, func() string {
						host := hostOf()
						detail := host.SSHTarget
						if host.Port > 0 {
							detail += fmt.Sprintf(":%d", host.Port)
						}
						switch host.Status.State {
						case "connected":
							detail += " · 已连接"
						case "error":
							detail += " · 连接失败"
							if host.Status.Error != "" {
								detail += "：" + host.Status.Error
							}
						default:
							detail += " · 尚未测试"
						}
						if host.ProjectCount > 0 {
							detail += fmt.Sprintf(" · %d 个项目", host.ProjectCount)
						}
						return detail
					}, func() {
						button("测试连接", secondary, func() { r.hostAction("host", "remoteHostTest", ui.Untrack(hostOf)) }).Disabled(busy)
						button("浏览目录", secondary, func() { r.openBrowse(ui.Untrack(hostOf)) }).Disabled(busy)
						squareButton("trash", func() string { return "移除 " + hostOf().Name }, danger, func() { r.removeHost(ui.Untrack(hostOf)) }).Disabled(func() bool { return busy() || hostOf().ProjectCount > 0 }).Tooltip(func() string {
							if hostOf().ProjectCount > 0 {
								return "先移除使用这台主机的项目"
							}
							return "移除"
						})
					})
				})
			})
		})
		form(func() {
			ui.Text("添加远程主机").Style(heading)
			ui.Row().Style(st.Width(st.Fill), st.Align(st.End), st.Gap(8), st.Wrap(true)).Children(func() {
				ui.Column().Style(kit.Grow, st.Gap(4), st.MinWidth(180)).Children(func() {
					ui.Text("SSH 目标").Style(faint)
					input("SSH 目标", "user@host 或 ~/.ssh/config 里的别名", r.newTarget)
				})
				ui.Column().Style(st.Width(160), st.Gap(4)).Children(func() {
					ui.Text("显示名称（可选）").Style(faint)
					input("显示名称", "例如 开发机", r.newName)
				})
				button("添加主机", primary, r.addHost).Disabled(func() bool { return busy() || strings.TrimSpace(r.newTarget.Get()) == "" })
			})
		})
		ui.Show(func() bool { return len(r.hosts.get().SSHConfig) > 0 }, func() {
			rows(func() {
				ui.For(func() []remoteHostCandidate { return r.hosts.get().SSHConfig }, func(c remoteHostCandidate) string { return c.Alias }, func(candidate remoteHostCandidate) {
					detail := candidate.Hostname
					if candidate.User != "" {
						detail = candidate.User + "@" + detail
					}
					if candidate.Port > 0 {
						detail += fmt.Sprintf(":%d", candidate.Port)
					}
					row(candidate.Alias, detail, func() {
						button("添加 "+candidate.Alias, secondary, func() {
							r.work.run("host", func(next remoteHostsSnapshot) {
								r.hosts.use(next)
								r.notice.Set("远程主机已添加。")
							}, "remoteHostCreate", doc{"sshTarget": candidate.Alias})
						}).Disabled(busy)
					})
				})
			})
		})
	})
}

func (r *remotePage) browseLayer(state *remoteBrowse) {
	title := "浏览 " + state.hostName
	r.layer(detail{label: title, width: 520, busy: r.work.busy, close: func() { r.browse.Set(nil) }}, func() {
		detailHeader(title, "", func() { r.browse.Set(nil) })
		detailBody(func() {
			if state.loading {
				loadingText("正在读取目录…")
				return
			}
			if state.failure != "" {
				ui.Text(state.failure).Role(ui.RoleAlert).Style(caption, st.TextColor(kit.Red))
				button("重新加载", secondary, func() { next := *state; next.loading = true; r.browse.Set(&next); r.loadBrowse(&next, nil) })
				return
			}
			if state.dir == nil {
				return
			}
			note(state.dir.Path)
			rows(func() {
				if state.dir.Parent != nil {
					parent := *state.dir.Parent
					row("上级目录", parent, func() {
						button("打开", quiet, func() {
							next := *state
							next.loading = true
							r.browse.Set(&next)
							r.loadBrowse(&next, parent)
						})
					})
				}
				for _, entry := range state.dir.Entries {
					entry := entry
					if !entry.IsDirectory {
						continue
					}
					path := state.dir.Path
					if path != "" && !strings.HasSuffix(path, "/") {
						path += "/"
					}
					next := path + entry.Name
					row(entry.Name, "目录", func() {
						button("进入", quiet, func() {
							nextState := *state
							nextState.loading = true
							r.browse.Set(&nextState)
							r.loadBrowse(&nextState, next)
						})
					})
				}
			})
			alert(func() string { return r.work.err.Get() })
		})
		detailFooter(func() {
			button("打开此目录为项目", primary, func() { r.openRemoteProject(state) }).Disabled(r.work.busy)
			button("关闭", quiet, func() { r.browse.Set(nil) })
		})
	})
}
