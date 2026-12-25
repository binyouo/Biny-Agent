package kit

import (
	"encoding/json"
	"maps"
	"slices"

	"github.com/egoist/mygo/ui"
)

// PrefShortcuts 是本地偏好里改过的快捷键：操作 ID 对应加速键，空串表示停用。没有改过的不写。
const PrefShortcuts = "shortcuts"

// KeyAction 是一个可以在设置里改键的操作。
type KeyAction struct {
	ID, Label, Group string
	Default          ui.KeyShortcut
	// Global 表示系统级快捷键，Biny 不在前台时也生效。
	Global bool
}

func chordOf(mods ui.Modifiers, key ui.Key) ui.KeyShortcut {
	return ui.KeyShortcut{Mods: mods, Key: key}
}

// KeyActions 是可以改键的操作，按设置页里的分组排列。默认值与改版前的菜单和主窗口一致。
// 终端的 Ctrl+` 不在这里：录制框认不出反引号，终端里也靠它收起面板，固定不变，设置页另行列出。
var KeyActions = []KeyAction{
	{ID: "quick-chat", Label: "唤起快速对话", Group: "全局", Default: chordOf(ui.Cmd|ui.Shift, ui.KeySpace), Global: true},
	{ID: "new-task", Label: "新建任务", Group: "常用", Default: chordOf(ui.Cmd, ui.KeyN)},
	{ID: "open-project", Label: "打开项目", Group: "常用", Default: chordOf(ui.Cmd, ui.KeyO)},
	{ID: "search", Label: "快速搜索", Group: "常用", Default: chordOf(ui.Cmd, ui.KeyK)},
	{ID: "focus-input", Label: "聚焦任务输入", Group: "常用", Default: chordOf(ui.Cmd, ui.KeyL)},
	{ID: "stop", Label: "停止当前任务", Group: "常用", Default: chordOf(ui.Cmd, ui.KeyPeriod)},
	{ID: "settings", Label: "打开设置", Group: "常用", Default: chordOf(ui.Cmd, ui.KeyComma)},
	{ID: "toggle-sidebar", Label: "显示或隐藏侧边栏", Group: "窗口与面板", Default: chordOf(ui.Cmd, ui.KeyB)},
	{ID: "toggle-inspector", Label: "显示或隐藏检查器", Group: "窗口与面板", Default: chordOf(ui.Cmd|ui.Alt, ui.KeyB)},
	{ID: "browser", Label: "浏览器面板", Group: "窗口与面板", Default: chordOf(ui.Cmd, ui.KeyT)},
	{ID: "files", Label: "文件面板", Group: "窗口与面板", Default: chordOf(ui.Cmd, ui.KeyP)},
	{ID: "changes", Label: "改动面板", Group: "窗口与面板", Default: chordOf(ui.Cmd|ui.Shift, ui.KeyD)},
	{ID: "commit", Label: "提交面板", Group: "窗口与面板", Default: chordOf(ui.Cmd|ui.Shift, ui.KeyG)},
	{ID: "tools", Label: "工具面板", Group: "窗口与面板", Default: chordOf(ui.Cmd|ui.Alt, ui.KeyS)},
	{ID: "capture", Label: "截取窗口", Group: "窗口与面板", Default: chordOf(ui.Cmd|ui.Shift, ui.KeyS)},
	{ID: "zoom-in", Label: "放大", Group: "字号", Default: chordOf(ui.Cmd, ui.KeyEqual)},
	{ID: "zoom-out", Label: "缩小", Group: "字号", Default: chordOf(ui.Cmd, ui.KeyMinus)},
	{ID: "zoom-reset", Label: "实际大小", Group: "字号", Default: chordOf(ui.Cmd, ui.Key0)},
}

// GlobalKeyError 是系统级快捷键登记失败的原因，设置页显示在对应的行上。
var GlobalKeyError = ui.NewSignal("")

// keys 是改过的快捷键，零值表示停用。
var keys = ui.NewSignalFunc(map[string]ui.KeyShortcut{}, nil)

// keysChanged 在用户改键后调用，菜单和系统级快捷键据此重新登记。
var keysChanged []func()

// OnKeysChanged 登记改键后的回调，在改键的线程上调用。
func OnKeysChanged(fn func()) { keysChanged = append(keysChanged, fn) }

// ActionOf 按 ID 找操作。
func ActionOf(id string) (KeyAction, bool) {
	i := slices.IndexFunc(KeyActions, func(a KeyAction) bool { return a.ID == id })
	if i < 0 {
		return KeyAction{}, false
	}
	return KeyActions[i], true
}

// LoadKeys 读入保存的改动。读不懂的条目和已经没有的操作忽略，按默认处理。
func LoadKeys(saved string) {
	var accelerators map[string]string
	next := map[string]ui.KeyShortcut{}
	if json.Unmarshal([]byte(saved), &accelerators) == nil {
		for id, accelerator := range accelerators {
			if _, ok := ActionOf(id); !ok {
				continue
			}
			if key, err := ui.ParseKeyShortcut(accelerator); err == nil {
				next[id] = key
			}
		}
	}
	keys.Set(next)
}

// EncodeKeys 写出改过的快捷键，供保存到本地偏好。
func EncodeKeys() string {
	accelerators := map[string]string{}
	for id, key := range keys.Peek() {
		accelerators[id] = key.Accelerator()
	}
	body, _ := json.Marshal(accelerators)
	return string(body)
}

// KeyOf 是操作当前的快捷键，会跟随改键更新。停用时为零值。
func KeyOf(id string) ui.KeyShortcut {
	if key, ok := keys.Get()[id]; ok {
		return key
	}
	action, _ := ActionOf(id)
	return action.Default
}

// Accelerator 是操作当前的菜单加速键，停用时为空。
func Accelerator(id string) string {
	return ui.Untrack(func() ui.KeyShortcut { return KeyOf(id) }).Accelerator()
}

// Customized 表示用户改过这个快捷键，会跟随改键更新。
func Customized(id string) bool {
	_, ok := keys.Get()[id]
	return ok
}

// SetKey 改键。改回默认值时不再记为改过。
func SetKey(id string, key ui.KeyShortcut) {
	action, ok := ActionOf(id)
	if !ok {
		return
	}
	next := maps.Clone(keys.Peek())
	if key == action.Default {
		delete(next, id)
	} else {
		next[id] = key
	}
	if maps.Equal(next, keys.Peek()) {
		return
	}
	keys.Set(next)
	notifyKeys()
}

// ResetKeys 全部恢复默认。
func ResetKeys() {
	if len(keys.Peek()) == 0 {
		return
	}
	keys.Set(map[string]ui.KeyShortcut{})
	notifyKeys()
}

func notifyKeys() {
	for _, fn := range keysChanged {
		fn()
	}
}

// Conflict 是已经使用 key 的另一个操作，会跟随改键更新。
func Conflict(id string, key ui.KeyShortcut) (KeyAction, bool) {
	if key.IsZero() {
		return KeyAction{}, false
	}
	for _, action := range KeyActions {
		if action.ID != id && KeyOf(action.ID) == key {
			return action, true
		}
	}
	return KeyAction{}, false
}

// BindAction 登记一个可以改键的快捷键，改键后换成新的组合，停用时不登记。
func BindAction(id string, run func()) {
	ui.DynamicOn(func() ui.KeyShortcut { return KeyOf(id) }, func(key ui.KeyShortcut) {
		if !key.IsZero() {
			Bind(key.Mods, key.Key, run)
		}
	})
}
