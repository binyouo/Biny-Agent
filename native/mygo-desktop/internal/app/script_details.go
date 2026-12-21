package app

import (
	"fmt"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func executionStatus(status string) {
	tone, bg, icon := kit.Tertiary, kit.Soft, "activity"
	switch status {
	case "success":
		tone, bg, icon = kit.Green, kit.GreenBg, "circle-check"
	case "failed":
		return
	case "denied", "aborted":
		tone, bg, icon = kit.Red, kit.RedBg, "circle-alert"
	case "waiting", "running":
		tone = kit.Amber
	}
	label := toolStatusLabel(status)
	ui.Row().Role(ui.RoleStatus).Label(label).Tooltip(label).Style(st.Align(st.Center), st.Gap(4), st.TextColor(tone), st.NoShrink(true),
		st.Padding(2, 8), st.Background(bg), st.Radius(12)).Children(func() {
		if status == "running" {
			kit.Ring(12, 1.5, kit.Accent, kit.Border, 750*time.Millisecond)
		} else {
			kit.Icon(icon, 12)
		}
		ui.Text(label).Style(kit.Font(11), st.LineHeight(1.4))
	})
}

func (v *timelineView) scriptDetails(id string, result scriptResult) {
	key := v.scope.key("calls\x00" + id)
	count := max(result.CallCount, len(result.Calls))
	open := func() bool {
		if v.s.expanded.Has(key + "#closed") {
			return false
		}
		return result.Status == "running" || v.s.expanded.Has(key)
	}
	ui.Column().Role(ui.RoleGroup).Label("脚本结果").Style(st.MarginTop(20), st.Gap(8), st.MinWidth(0)).Children(func() {
		ui.Row().Style(st.Align(st.Center), st.Gap(8), st.Wrap(true)).Children(func() {
			ui.Text("结果").Style(kit.Font(11), st.FontWeight(st.Semibold), st.TextColor(kit.Secondary))
			executionStatus(result.Status)
			if count > 0 {
				label := fmt.Sprintf("%d 次工具调用", count)
				ui.ButtonBase().Label(label).Expanded(open).Style(st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(4), kit.Font(12), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Text))).OnClick(func() {
					close := open()
					v.s.expanded.Delete(key)
					v.s.expanded.Delete(key + "#closed")
					if close {
						v.s.expanded.Add(key + "#closed")
					} else {
						v.s.expanded.Add(key)
					}
				}).Children(func() {
					chevron(open)
					ui.Text(label)
				})
			}
			if result.Saved != "" {
				ui.Text(result.Saved).Tooltip("工具结果估算，不代表账单节省").Style(kit.Font(12), st.TextColor(kit.Tertiary))
			}
		})
		kit.Reveal(func() bool { return count > 0 && open() }, func() {
			ui.Column().Role(ui.RoleGroup).Label("内部工具调用").Style(st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Radius(8), st.Overflow(st.Clip), st.Background(kit.Raised)).Children(func() {
				if len(result.Calls) == 0 {
					hintText("当前记录未保存内部调用详情")
				}
				for i, call := range result.Calls {
					v.scriptChild(key, call, i)
				}
			})
		})
		if result.Stdout != nil {
			v.scriptCode(result.Stdout.Text, result.Stdout.Language, "工具结果", "复制输出", false)
		}
		if result.Value != nil {
			if result.Stdout != nil {
				ui.Text("返回值").Style(kit.Font(11), st.FontWeight(st.Semibold), st.LineHeight(1.5), st.TextColor(kit.Secondary))
			}
			v.scriptCode(result.Value.Text, result.Value.Language, "工具结果", "复制返回值", false)
		}
		if result.Error != "" {
			v.scriptCode(result.Error, "", "脚本错误", "复制错误", false)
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
		button = ui.ButtonBase().Label("内部调用 "+call.Tool).Expanded(open).FocusRing(false).Style(st.Width(st.Fill), st.Align(st.Center), st.Direction(st.Horizontal), st.Gap(8), st.Padding(6, 12), st.Hover(st.Background(kit.Hover)), kit.Font(11), st.Font(kit.MonoFont), st.LineHeight(1.5), kit.FocusRing, kit.Colors(kit.Quick)).OnClick(func() { v.toggle(key) }).Children(func() {
			kit.Icon(firstOf(call.Icon, "wrench"), 13).Style(st.TextColor(kit.Tertiary))
			ui.Text(call.Tool).Tooltip(call.Tool).Style(st.MinWidth(0), st.MaxWidth(st.Percent(45)), st.SingleLine(true))
			if call.Duration != "" {
				ui.Text(call.Duration).Style(st.TextColor(kit.Tertiary), kit.Tabular, st.NoShrink(true))
			}
			ui.Spacer()
			chevron(open)
		})
		kit.Reveal(open, func() {
			ui.Column().Style(st.Gap(6), st.Padding(0, 12, 8, 12)).Children(func() {
				if call.Args != nil {
					v.scriptCode(call.Args.Text, call.Args.Language, "调用参数", "复制调用参数", true)
				}
				if call.Result != nil {
					v.scriptCode(call.Result.Text, call.Result.Language, "调用结果", "复制调用结果", true)
				}
				if call.Error != "" {
					ui.Text(call.Error).Selectable().Role(ui.RoleAlert).Style(st.TextColor(kit.Red), kit.Font(12))
				}
			})
		})
	})
}

func (v *timelineView) scriptCode(value, language, label, copyLabel string, child bool) {
	limit := float32(340)
	if child {
		limit = 192
		title := "ARGS"
		if label == "调用结果" {
			title = "RESULT"
		}
		ui.Text(title).Style(kit.Font(10), st.FontWeight(st.Medium), st.LineHeight(1.5), st.TextColor(kit.Tertiary))
	}
	failed := label == "脚本错误"
	v.s.toolCodeBlock(toolCodeOpts{Text: value, Language: language, GroupLabel: label, CopyLabel: copyLabel, MaxHeight: limit, IsError: failed, Wrap: failed, Child: child})
}
