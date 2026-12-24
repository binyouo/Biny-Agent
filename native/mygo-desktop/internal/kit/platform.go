package kit

import (
	"runtime"
	"sync"

	"github.com/egoist/mygo/ui"
)

// Mac 决定随平台变化的文案、布局和入口。测试改它来检查另一平台的样子。
var Mac = runtime.GOOS == "darwin"

// Shortcut 写出一个主快捷键，与系统菜单的习惯一致。
func Shortcut(key string) string {
	if Mac {
		return "⌘" + key
	}
	return "Ctrl+" + key
}

// claimed 记下主窗口自己使用的组合键。焦点在网页里时，其余组合交给网页。
var claimed sync.Map

type chord struct {
	mods ui.Modifiers
	key  ui.Key
}

// Bind 登记主窗口的快捷键。
func Bind(mods ui.Modifiers, key ui.Key, run func()) {
	claimed.Store(chord{mods, key}, true)
	ui.Shortcut(mods, key, run)
}

// Bound 报告这个组合键是否由主窗口或菜单使用。
func Bound(mods ui.Modifiers, key ui.Key) bool {
	switch (chord{mods, key}) {
	case chord{ui.Cmd, ui.KeyZ}, chord{ui.Cmd | ui.Shift, ui.KeyZ}, chord{ui.Cmd, ui.KeyX}, chord{ui.Cmd, ui.KeyC}, chord{ui.Cmd, ui.KeyV},
		chord{ui.Cmd | ui.Shift | ui.Alt, ui.KeyV}, chord{ui.Cmd, ui.KeyA}, chord{ui.Cmd, ui.KeyW}, chord{ui.Cmd, ui.KeyM}:
		// 菜单自带的组合键。Windows 先问内容，内容不要才轮到菜单。
		return true
	case chord{0, ui.KeyF10}, chord{0, ui.KeyF11}:
		return !Mac // 菜单栏和全屏。
	}
	_, ok := claimed.Load(chord{mods, key})
	return ok
}

// RevealLabel 是在系统文件管理器里定位文件的菜单名。
func RevealLabel() string {
	if Mac {
		return "在 Finder 中显示"
	}
	return "在文件资源管理器中显示"
}

// WindowControls 是最小化、最大化和关闭按钮在窗口右上角占用的宽度。macOS 的按钮在左上角，这里是零。
var WindowControls = func() float32 {
	if Mac {
		return 0
	}
	return ui.Current().TitleBar().Get().Right
}
