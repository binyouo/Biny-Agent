package panels

import (
	"fmt"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// browserProfile 是本机浏览器里可以借用登录状态的一个用户配置。
type browserProfile struct{ ID, AppName, ProfileName, UserName string }

// profilePicker 从本机浏览器导入 Cookie，给受管浏览器（环境标签页）使用。
type profilePicker struct {
	b               *browser
	open, loading   *ui.Signal[bool]
	profiles        *ui.Signal[[]browserProfile]
	importing       *ui.Signal[string]
	failure, notice *ui.Signal[string]
}

func newProfilePicker(b *browser) *profilePicker {
	return &profilePicker{b: b, open: ui.NewSignal(false), loading: ui.NewSignal(false), profiles: ui.NewSignalFunc[[]browserProfile](nil, nil), importing: ui.NewSignal(""), failure: ui.NewSignal(""), notice: ui.NewSignal("")}
}

func (p *profilePicker) toggle() {
	p.open.Set(!p.open.Peek())
	p.notice.Set("")
	if !p.open.Peek() || p.loading.Peek() {
		return
	}
	p.loading.Set(true)
	p.failure.Set("")
	p.b.p.shell.Client.Invoke(func(list []browserProfile, err error) {
		p.loading.Set(false)
		if err != nil {
			p.failure.Set(err.Error())
			return
		}
		p.profiles.Set(list)
	}, "listBrowserProfiles")
}

func (p *profilePicker) use(g *browserTabs, id string) {
	if p.importing.Peek() != "" {
		return
	}
	p.importing.Set(id)
	p.failure.Set("")
	p.b.p.shell.Client.Invoke(func(result struct {
		AppName          string
		Imported, Failed int
	}, err error) {
		p.importing.Set("")
		if err != nil {
			p.failure.Set(err.Error())
			return
		}
		p.open.Set(false)
		notice := fmt.Sprintf("已从 %s 导入 %d 个 Cookie", result.AppName, result.Imported)
		if result.Failed > 0 {
			notice += fmt.Sprintf("，%d 个未能导入", result.Failed)
		}
		p.notice.Set(notice + "。")
		// 只有环境标签页使用这份登录状态，正在看的页面刷新后生效。
		if t := g.current.Peek(); t != nil && t.managed != nil && t.managed.page.Peek().URL != "" {
			p.b.action(g.project, map[string]any{"type": "reload", "tabId": t.managed.page.Peek().ID})
		}
	}, "importBrowserProfile", id)
}

func (p *profilePicker) view(g *browserTabs) {
	ui.Show(func() bool { return p.notice.Get() != "" }, func() {
		ui.Row().Role(ui.RoleStatus).Style(st.NoShrink(true), st.Align(st.Center), st.Gap(6), st.Padding(5, 6, 5, 10), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle), st.Background(kit.Soft)).Children(func() {
			ui.Text(p.notice).Style(kit.Grow, st.MinWidth(0), text12, st.TextColor(kit.Secondary))
			kit.IconButton("close", 22, 12, "关闭提示", func() { p.notice.Set("") })
		})
	})
	ui.Show(p.open.Get, func() {
		ui.Column().Role(ui.RoleGroup).Label("复用浏览器登录态").Style(st.NoShrink(true), st.Gap(6), st.Padding(10), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle), st.Background(kit.Soft)).Children(func() {
			ui.Text("复用浏览器登录态").Style(text12, st.FontWeight(st.Semibold))
			ui.Text("从本机浏览器导入 Cookie，供环境标签页使用。macOS 首次可能请求钥匙串权限。").Style(kit.Font(11), st.TextColor(kit.Secondary))
			ui.Show(func() bool { return p.failure.Get() != "" }, func() {
				ui.Text(p.failure).Role(ui.RoleAlert).Style(text12, st.TextColor(kit.Red))
			})
			ui.Dynamic(func() {
				if p.loading.Get() {
					ui.Text("正在查找浏览器配置…").Style(text12, st.TextColor(kit.Tertiary))
					return
				}
				profiles := p.profiles.Get()
				if len(profiles) == 0 {
					if p.failure.Get() == "" {
						ui.Text("未找到 Chrome、Edge、Brave 等浏览器配置。").Style(text12, st.TextColor(kit.Tertiary))
					}
					return
				}
				for _, profile := range profiles {
					name := profile.AppName + " · " + profile.ProfileName
					ui.ButtonBase().Label("导入 "+name).FocusRing(false).OnClick(func() { p.use(g, profile.ID) }).
						Disabled(func() bool { return p.importing.Get() != "" }).
						Style(st.Width(st.Fill), st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(8), st.Padding(6, 8), st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), text12, st.TextColor(kit.Text), st.Hover(st.Background(kit.Hover)), st.Disabled(st.Opacity(0.55)), kit.FocusRing).
						Children(func() {
							kit.Icon("person", 14).Style(st.NoShrink(true), st.TextColor(kit.Secondary))
							ui.Text(name).Style(st.NoWrap(true))
							ui.Text(profile.UserName).Style(kit.Grow, st.MinWidth(0), st.SingleLine(true), st.TextColor(kit.Tertiary))
							ui.Show(func() bool { return p.importing.Get() == profile.ID }, func() { ui.Text("正在导入…").Style(st.TextColor(kit.Tertiary), st.NoWrap(true)) })
						})
				}
			})
		})
	})
}
