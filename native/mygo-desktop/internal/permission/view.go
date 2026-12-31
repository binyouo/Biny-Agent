package permission

import (
	"github.com/egoist/mygo/transfer"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// 提示条的固定大小，字号不随界面设置变化。
const (
	Width  = 540
	Height = 80
	gap    = 6
	margin = 4
)

// Below 把提示条放在系统设置窗口下方居中，并留在屏幕可用区域 area 内。
func Below(settings, area Frame) Frame {
	x, y := settings.X+(settings.Width-Width)/2, settings.Y+settings.Height+gap
	if area.Width > 0 && area.Height > 0 {
		x = max(area.X+margin, min(x, area.X+area.Width-Width-margin))
		y = max(area.Y+margin, min(y, area.Y+area.Height-Height-margin))
	}
	return Frame{X: x, Y: y, Width: Width, Height: Height}
}

func name(kind Kind) string {
	if kind == ScreenRecording {
		return "屏幕录制"
	}
	return "辅助功能"
}

// View 是提示条的内容。
func (g *Guide) View() {
	ui.Box().Style(st.Size(st.Fill), st.Padding(4)).Children(func() {
		ui.Row().Role(ui.RoleStatus).Style(st.Size(st.Fill), st.Align(st.Center), st.Gap(12), st.Padding(8, 8, 8, 10), st.Radius(14), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Raised), st.TextColor(kit.Text)).Children(func() {
			g.tile()
			ui.Column().Style(kit.Grow, st.Gap(3)).Children(func() {
				ui.Text(g.title).Style(st.FontSize(13), st.FontWeight(st.Medium))
				g.detail()
			})
			kit.IconButton("close", 22, 12, "收起", g.Close).Style(st.AlignSelf(st.Start))
		})
	})
}

// tile 是可以直接拖进系统列表的应用。
func (g *Guide) tile() {
	tile := ui.Row().Role(ui.RoleImage).Label("Biny 应用").Style(st.NoShrink(true), st.Height(40), st.Align(st.Center), st.Gap(8), st.Padding(0, 12, 0, 9), st.Radius(10), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Soft))
	if bundle := g.system.Bundle(); bundle != "" {
		tile.Style(st.Cursor(st.CursorGrab)).DragDataFrom(func() transfer.Data {
			data, _ := transfer.FileData(bundle)
			return data
		}, transfer.DragOptions{Operations: transfer.Copy})
	}
	tile.Children(func() {
		ui.Image(func() ui.ImageSource { return kit.AppIcon() }).Style(st.Size(24), st.NoShrink(true))
		ui.Text("Biny").Style(st.FontSize(13), st.FontWeight(st.Semibold), st.NoWrap(true))
		ui.Show(g.granted.Get, func() { kit.Icon("circle-check", 14).Style(st.TextColor(kit.Green)) })
	})
}

func (g *Guide) title() string {
	label := name(g.kind.Get())
	switch {
	case g.granted.Get():
		return label + "已授权"
	case g.kind.Get() == Accessibility && g.system.Bundle() != "":
		return "把 Biny 拖进上方的「辅助功能」列表，并打开开关"
	}
	return "打开上方「" + label + "」列表里 Biny 的开关"
}

func (g *Guide) detail() {
	small := st.Of(st.FontSize(11), st.LineHeight(1.35), st.TextColor(kit.Secondary))
	link := func(label string, run func()) {
		ui.ButtonBase().Label(label).OnClick(run).Style(st.NoShrink(true)).Children(func() {
			ui.Text(label).Style(small, st.TextColor(kit.Accent), st.NoWrap(true))
		})
	}
	ui.Dynamic(func() {
		if g.granted.Get() {
			text := "提示会自动收起。"
			if g.kind.Get() == ScreenRecording {
				text = "如果截图没有恢复，退出并重新打开 Biny。"
			}
			ui.Text(text).Style(small)
			return
		}
		if problem := g.problem.Get(); problem != "" {
			ui.Text(problem).Role(ui.RoleAlert).Style(small, st.TextColor(kit.Red))
			return
		}
		bundle := g.system.Bundle()
		if bundle == "" {
			ui.Text("当前不是从应用包启动，授权可能记在启动它的终端名下。").Style(small)
			return
		}
		hint := func(question, action string, run func()) func() {
			return func() {
				ui.Row().Style(st.Gap(6), st.Align(st.Center)).Children(func() {
					ui.Text(question).Style(small, st.NoWrap(true))
					link(action, run)
				})
			}
		}
		ui.Show(g.late.Get, hint("开关已经开着却没生效？", "清除旧授权并重新登记", g.renew),
			hint("列表里没有 Biny？", "在 Finder 中显示", func() { g.system.Reveal(bundle) }))
	})
}
