package kit

import (
	"github.com/egoist/mygo/ui"
)

// 这台机器上的界面偏好：主窗口和设置窗口共用，app 启动时从本地偏好读入，设置页修改后写回。
// 主题、界面字体和字号随桌面设置同步，不在这里。

// Pref 是本地偏好里的键。
const (
	PrefDensity   = "appearance.density"
	PrefChatWidth = "appearance.chatWidth"
	PrefCodeFont  = "appearance.codeFont"
)

// 默认值与改版前的界面一致。
const (
	DefaultDensity   = "comfortable"
	DefaultChatWidth = "standard"
)

var (
	// Density 是界面密度：compact、comfortable 或 spacious，改变侧栏行高和设置行的留白。
	Density = ui.NewSignal(DefaultDensity)
	// ChatWidth 是对话栏宽度：narrow、standard、wide 或 full，消息和输入框一起变。
	ChatWidth = ui.NewSignal(DefaultChatWidth)
	// CodeFont 是代码字体家族，空值为随应用打包的 Ioskeley Mono。
	CodeFont = ui.NewSignal("")
)

// LoadAppearance 从本地偏好读入界面偏好，不认识的值按默认处理。
func LoadAppearance(get func(string) string) {
	Density.Set(oneOf(get(PrefDensity), DefaultDensity, "compact", "comfortable", "spacious"))
	ChatWidth.Set(oneOf(get(PrefChatWidth), DefaultChatWidth, "narrow", "standard", "wide", "full"))
	CodeFont.Set(get(PrefCodeFont))
}

func oneOf(value, fallback string, allowed ...string) string {
	for _, item := range allowed {
		if value == item {
			return value
		}
	}
	return fallback
}

// Dense 按界面密度调整一段竖直方向的留白或行高，会跟随密度变化更新。
func Dense(size float32) float32 {
	switch Density.Get() {
	case "compact":
		return size * 0.8
	case "spacious":
		return size * 1.2
	}
	return size
}

// ReadingWidth 是对话栏的最大宽度，按每行汉字数计算，调大字号时每行字数不变。会跟随设置变化更新，全宽时不设上限。
func ReadingWidth() float32 {
	switch ChatWidth.Get() {
	case "narrow":
		return 40 * ProseSize(FontSize.Get())
	case "wide":
		return 58 * ProseSize(FontSize.Get())
	case "full":
		return 100_000
	}
	return 46 * ProseSize(FontSize.Get())
}

// MonoStack 是代码字体及其回退栈，会跟随设置变化更新。所选字体缺字时依次回退到内置字体和系统等宽字体。
func MonoStack() string {
	if family := CodeFont.Get(); family != "" && family != MonoFamily {
		return family + ", " + MonoFont
	}
	return MonoFont
}
