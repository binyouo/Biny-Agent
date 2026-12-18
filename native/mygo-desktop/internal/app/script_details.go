package app

import (
	"fmt"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func executionStatus(status string, compact bool) {
	tone, bg, icon := kit.Tertiary, kit.Soft, "activity"
	switch status {
	case "success":
		tone, bg, icon = kit.Green, kit.GreenBg, "circle-check"
	case "failed", "denied", "aborted":
		tone, bg, icon = kit.Red, kit.RedBg, "circle-alert"
	case "waiting", "running":
		tone = kit.Amber
	}
	label := toolStatusLabel(status)
	ui.Row().Role(ui.RoleStatus).Label(label).Tooltip(label).Style(st.Align(st.Center), st.Gap(4), st.TextColor(tone), st.NoShrink(true),
		st.When(!compact, st.Padding(2, 8), st.Background(bg), st.Radius(12))).Children(func() {
		if status == "running" {
			ui.Spinner().Style(st.Size(12))
		} else {
			kit.Icon(icon, 12)
		}
		if !compact {
			ui.Text(label).Style(kit.Font(11), st.LineHeight(1.4))
		}
	})
}

func (v *timelineView) scriptDetails(id string, result scriptResult) {
	key := v.scope.key("calls\x00" + id)
	count := max(result.CallCount, len(result.Calls))
	open := func() bool { return v.s.expanded.Has(key) }
	ui.Column().Role(ui.RoleGroup).Label("脚本结果").Style(st.MarginTop(14), st.Gap(8), st.MinWidth(0)).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.Wrap(true)).Children(func() {
			ui.Text("结果").Style(kit.Font(11), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))
			executionStatus(result.Status, false)
			if count > 0 {
				label := fmt.Sprintf("%d 次工具调用", count)
				ui.ButtonBase().Label(label).Expanded(open).Style(st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(4), kit.Font(12), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text))).OnClick(func() { v.toggle(key) }).Children(func() {
					chevron(open)
					ui.Text(label)
				})
			}
			if result.Saved != "" {
				ui.Text(result.Saved).Tooltip("工具结果估算，不代表账单节省").Style(kit.Font(12), st.TextColor(kit.Tertiary))
			}
		})
		ui.Show(func() bool { return count > 0 && open() }, func() {
			ui.Column().Role(ui.RoleGroup).Label("内部工具调用").Style(st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(8), st.Overflow(st.Clip)).Children(func() {
				if len(result.Calls) == 0 {
					hintText("当前记录未保存内部调用详情")
				}
				for i, call := range result.Calls {
					v.scriptChild(key, call, i)
				}
			})
		})
		if result.Stdout != nil {
			v.scriptCode(result.Stdout.Text, "工具结果", "复制输出", false)
		}
		if result.Value != nil {
			if result.Stdout != nil {
				ui.Text("返回值").Style(kit.Font(11), st.FontWeight(st.Semibold), st.LineHeight(1.5), st.TextColor(kit.Secondary))
			}
			v.scriptCode(result.Value.Text, "工具结果", "复制返回值", false)
		}
		if result.Error != "" {
			v.scriptCode(result.Error, "脚本错误", "复制错误", false)
		}
		if result.Empty != "" {
			hintText(result.Empty)
		}
	})
}

func (v *timelineView) scriptChild(parent string, call scriptCall, index int) {
	key := parent + "\x00" + call.ID
	open := func() bool { return v.s.expanded.Has(key) }
	var button ui.Element
	ui.Column().Style(st.When(index > 0, st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Border))).OnKey(func(e ui.KeyEvent) bool {
		if e.Key == ui.KeyEscape && open() {
			v.toggle(key)
			button.Focus()
			return true
		}
		return false
	}).Children(func() {
		button = ui.ButtonBase().Label("内部调用 "+call.Tool).Expanded(open).Style(st.Width(st.Fill), st.Align(st.Center), st.Direction(st.Horizontal), st.Gap(8), st.Padding(6, 12), st.Hover(st.Background(kit.Hover)), kit.Font(11), st.Font(kit.MonoFont), st.LineHeight(1.5)).OnClick(func() { v.toggle(key) }).Children(func() {
			executionStatus(call.Status, true)
			ui.Text(call.Tool).Tooltip(call.Tool).Style(st.MinWidth(0), st.MaxWidth(st.Percent(45)), st.SingleLine(true))
			if call.Duration != "" {
				ui.Text(call.Duration).Style(st.TextColor(kit.Tertiary), st.NoShrink(true))
			}
			ui.Text(func() string {
				if open() {
					return ""
				}
				return call.Error
			}).Style(kit.Grow, st.SingleLine(true), st.TextColor(kit.Red))
			chevron(open)
		})
		ui.Show(open, func() {
			ui.Column().Style(st.Gap(6), st.Padding(0, 12, 8, 12)).Children(func() {
				if call.Args != nil {
					v.scriptCode(call.Args.Text, "调用参数", "复制调用参数", true)
				}
				if call.Result != nil {
					v.scriptCode(call.Result.Text, "调用结果", "复制调用结果", true)
				}
				if call.Error != "" {
					ui.Text(call.Error).Selectable().Role(ui.RoleAlert).Style(st.TextColor(kit.Red), kit.Font(12))
				}
			})
		})
	})
}

func (v *timelineView) scriptCode(value, label, copyLabel string, child bool) {
	pad, limit := float32(12), float32(340)
	if child {
		pad, limit = 8, 192
		title := "ARGS"
		if label == "调用结果" {
			title = "RESULT"
		}
		ui.Text(title).Style(kit.Font(10), st.FontWeight(st.Medium), st.LineHeight(1.5), st.TextColor(kit.Tertiary))
	}
	ui.Column().Group().Style(st.MinWidth(0)).Children(func() {
		block := v.s.codeBlock(value, false, "", limit)
		block.Role(ui.RoleGroup).Label(label).Style(st.When(label == "脚本错误", st.BorderColor(kit.Red)))
		if len(value) <= 8192 {
			block.Style(st.Padding(pad, 36, pad, pad+2), st.Background(kit.Soft))
		}
		kit.FilledIconButton("copy", 22, 14, copyLabel, func() { ui.Current().WriteClipboard(value) }).Style(st.Position(st.Absolute), st.Top(6), st.Right(6), st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)))
	})
}
