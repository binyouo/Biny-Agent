package settings

import (
	"errors"
	"slices"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// recordingKey 表示有快捷键正在录制。录制时 Esc 只取消录制，不关闭设置窗口。
var recordingKey = ui.NewSignal(false)

// shortcutsPage 列出可以改键的操作，按分组排列。改键立即生效并保存在这台电脑上。
// 录制时直接拒绝已被占用的组合并说出被谁占用；恢复默认等途径仍可能撞键，撞键的行会标红说明。
func (c *Center) shortcutsPage() {
	customized := func() bool {
		return slices.ContainsFunc(kit.KeyActions, func(a kit.KeyAction) bool { return kit.Customized(a.ID) })
	}
	var groups []string
	for _, action := range kit.KeyActions {
		if !slices.Contains(groups, action.Group) {
			groups = append(groups, action.Group)
		}
	}
	for i, group := range groups {
		content := func() {
			rows(func() {
				for _, action := range kit.KeyActions {
					if action.Group == group {
						c.shortcutRow(action)
					}
				}
			})
		}
		if i > 0 {
			section(group, content)
			continue
		}
		sectionWith(group, func() {
			ui.Show(customized, func() {
				textButton("全部恢复默认", func() {
					kit.ResetKeys()
					c.saveKeys()
				}).Label("将全部快捷键恢复默认")
			})
		}, content)
	}
	section("固定快捷键", func() {
		rows(func() {
			terminal := "Ctrl+`"
			if kit.Mac {
				terminal = "⌃`"
			}
			fixedKey("终端面板", "终端里也用它收起面板。", terminal)
			fixedKey("在设置里搜索", "", kit.Shortcut("F")+" 或 /")
			fixedKey("退出搜索或关闭窗口", "", "Esc")
		})
	})
	ui.Text("点按组合键后按下新的按键。Esc 取消录制，Delete 清除这个快捷键。").Style(caption, st.Padding(0, 2))
}

// fixedKey 是不能改键的快捷键，只列出来方便查找。
func fixedKey(label, detail, keys string) {
	row(label, detail, func() {
		ui.Text(keys).Style(st.NoShrink(true), kit.Font(kit.SizeSettings), st.TextColor(kit.Secondary), st.Padding(0, 12))
	})
}

func (c *Center) saveKeys() {
	if c.Prefs != nil {
		c.Prefs.Set(kit.PrefShortcuts, kit.EncodeKeys())
	}
}

func (c *Center) shortcutRow(action kit.KeyAction) {
	id := action.ID
	value := ui.NewSignal(ui.Untrack(func() ui.KeyShortcut { return kit.KeyOf(id) }))
	ui.Watch(func() ui.KeyShortcut { return kit.KeyOf(id) }, func(next, _ ui.KeyShortcut) { value.Set(next) })
	ui.Watch(value.Get, func(next, _ ui.KeyShortcut) {
		if next != ui.Untrack(func() ui.KeyShortcut { return kit.KeyOf(id) }) {
			kit.SetKey(id, next)
			c.saveKeys()
		}
	})
	clash := func() string {
		if other, ok := kit.Conflict(id, kit.KeyOf(id)); ok {
			return "与「" + other.Label + "」使用同一组合，按下时只会触发其中一个。"
		}
		return ""
	}
	detail := func() string {
		if action.Global && kit.GlobalKeyError.Get() != "" {
			return kit.GlobalKeyError.Get()
		}
		if text := clash(); text != "" {
			return text
		}
		if kit.Customized(id) {
			if action.Default.IsZero() {
				return "默认未设置"
			}
			return "默认 " + action.Default.String()
		}
		if action.Global {
			return "Biny 不在前台时也能使用。"
		}
		return ""
	}
	warn := func() bool { return clash() != "" || action.Global && kit.GlobalKeyError.Get() != "" }
	spot(action.Label, line(func() {
		ui.Column().Style(kit.Grow, st.Gap(4)).Children(func() {
			ui.Row().Style(st.Align(st.Center), st.Gap(6)).Children(func() {
				ui.Text(action.Label).Style(kit.Font(kit.SizeSettings), st.FontWeight(st.Regular), st.TextColor(kit.Text))
				ui.Show(func() bool { return kit.Customized(id) }, func() { pill("自定义", "") })
			})
			ui.Show(func() bool { return detail() != "" }, func() {
				ui.Text(detail).Style(caption, st.LineHeight(1.4), st.When(warn, st.TextColor(kit.Red)))
			})
		})
		resetTo(action.Label+"的快捷键", func() bool { return kit.Customized(id) }, func() {
			kit.SetKey(id, action.Default)
			c.saveKeys()
		})
		ui.ShortcutRecorder(value).Label(action.Label).Placeholder("未设置").
			Validate(func(key ui.KeyShortcut) error {
				if other, ok := kit.Conflict(id, key); ok {
					return errors.New("已用于「" + other.Label + "」")
				}
				return nil
			}).
			OnRecording(recordingKey.Set).
			Style(st.Width(px(150)))
	}))
}
