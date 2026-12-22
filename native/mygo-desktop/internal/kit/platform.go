package kit

import (
	"runtime"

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
