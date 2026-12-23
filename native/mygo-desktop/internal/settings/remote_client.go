package settings

import (
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type remoteClientStatus struct {
	Persistent               bool
	OpenOnLaunch, LastHostID string
	Hosts                    []struct{ ID, Label, AddedAt string }
}

func (s remoteAccessStatus) activePairing() string {
	if s.State != "connected" {
		return ""
	}
	return s.PairingURL
}

// PrefillRemoteLink 把配对链接填进「连接另一台电脑」。
func (c *Center) PrefillRemoteLink(link string) { c.remoteLink.Set(link) }

func (c *Center) remoteClientSection() {
	if !c.hooks.Shared {
		note("使用共享模式可在独立接力窗口连接另一台电脑。")
		return
	}
	status := fetch[remoteClientStatus](c, "remoteClientStatus")
	link, remember := c.remoteLink, ui.NewSignal(false)
	ui.OnCleanup(func() { link.Set("") })
	work := c.task()
	submit := func() {
		value := strings.TrimSpace(link.Peek())
		if value == "" || !status.ready.Peek() {
			return
		}
		work.run("open", func(next remoteClientStatus) {
			status.use(next)
			link.Set("")
			remember.Set(false)
		}, "remoteClientOpen", doc{"link": value, "remember": remember.Peek() && status.value.Peek().Persistent})
	}
	sectionAbout("连接另一台电脑", "粘贴对方的配对链接，在独立窗口操作远程项目。关窗后会清除临时数据，远程任务继续运行。", func() {
		failure(status.err.Get, status.load)
		alert(work.err.Get)
		ui.Show(status.ready.Get, func() {
			form(func() {
				input("远程配对链接", "biny://connect?…", link).Password(true).OnSubmit(submit).Disabled(work.busy)
				button("打开接力窗口", secondary, submit).Disabled(func() bool { return work.busy() || strings.TrimSpace(link.Get()) == "" }).Style(st.AlignSelf(st.Start))
			})
			unavailable := func() bool { return work.busy() || !status.get().Persistent }
			rows(func() {
				switchRow("打开时记住这台电脑", func() string {
					if status.get().Persistent {
						return "配对链接仅加密保存在本机。"
					}
					return "系统加密存储不可用，请每次手动粘贴配对链接。"
				}, remember.Get, remember.Set, unavailable)
				switchRow("启动时打开上次的电脑", "仅适用于记住的电脑。", func() bool { return status.get().OpenOnLaunch == "last" }, func(on bool) {
					mode := "none"
					if on {
						mode = "last"
					}
					work.run("launch", status.use, "remoteClientSetOpenOnLaunch", mode)
				}, unavailable)
			})
			ui.Dynamic(func() {
				snapshot := status.get()
				if len(snapshot.Hosts) == 0 {
					return
				}
				rows(func() {
					for _, host := range snapshot.Hosts {
						detail := host.AddedAt
						if host.ID == snapshot.LastHostID {
							detail = "上次使用"
						}
						row(host.Label, detail, func() {
							button("打开", secondary, func() { work.run("open", status.use, "remoteClientOpen", doc{"hostId": host.ID}) }).Label("打开 " + host.Label).Disabled(work.busy)
							button("移除", quietDanger, func() {
								c.ask(question{title: "移除记住的电脑「" + host.Label + "」？", text: "下次连接需要重新粘贴配对链接。", action: "移除", yes: func() { work.run("forget", status.use, "remoteClientForget", host.ID) }})
							}).Label("移除 " + host.Label).Disabled(work.busy)
						})
					}
				})
			})
		})
	})
}

func (r *remotePage) loadPairing(link string) {
	r.secretVisible.Set(false)
	r.copied.Set(false)
	r.qr.Set(nil)
	r.qrError.Set("")
	r.pairingSeq++
	seq := r.pairingSeq
	if link == "" {
		return
	}
	r.Client.Invoke(func(png []byte, err error) {
		if seq != r.pairingSeq || r.status.value.Peek().activePairing() != link {
			return
		}
		if err == nil {
			var image *ui.Bitmap
			image, err = ui.DecodeBitmap(png)
			if err == nil {
				r.qr.Set(image)
				return
			}
		}
		r.qrError.Set("二维码生成失败，请重试或复制配对链接。")
	}, "remotePairingQRCode", link)
}

func (r *remotePage) pairingImage(link string) {
	ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Justify(st.Center)).Children(func() {
		ui.Dynamic(func() {
			if image := r.qr.Get(); image != nil && r.secretVisible.Get() {
				ui.Image(image).Fit(ui.Contain).Label("配对二维码").Style(st.Width(220), st.Height(220), st.NoShrink(true), st.MaxWidth(st.Fill), st.Radius(8))
			} else if image != nil {
				// 二维码与链接是同一份密钥，截图或共享屏幕时都不应直接露出。
				ui.Column().Style(st.Size(px(220)), st.NoShrink(true), st.MaxWidth(st.Fill), st.Align(st.Center), st.Justify(st.Center), st.Radius(8), st.Background(kit.Soft)).Children(func() {
					button("显示二维码", secondary, func() { r.secretVisible.Set(true) })
				})
			} else if r.qrError.Get() != "" {
				button("重新生成二维码", secondary, func() { r.loadPairing(link) })
			} else {
				kit.Orb(kit.OrbConnecting, 20)
			}
		})
	})
	alert(r.qrError.Get)
}
