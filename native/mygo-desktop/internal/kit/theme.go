// Package kit 是原生界面的视觉层：颜色、字号、图标和各页面共用的控件，沙盒页面的取值在 src/desktop/pages/styles/theme.css。
package kit

import (
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func pair(light, dark string) st.Color { return st.LightDark(st.Hex(light), st.Hex(dark)) }

func black(light, dark float32) st.Color {
	return st.LightDark(st.RGBA(0, 0, 0, light), st.RGBA(0, 0, 0, dark))
}

// fade 让颜色在浅色和深色下各自变淡，对应 color-mix(…, transparent)。
func fade(color st.Color, light, dark float32) st.Color {
	day, night, ok := color.Pair()
	if !ok {
		day, night = color, color
	}
	return st.LightDark(day.Alpha(light), night.Alpha(dark))
}

// Mix 把 share 份的 color 混进 other，对应 color-mix(in srgb, color share%, other)。
func Mix(color, other st.Color, share float32) st.Color {
	half := func(c st.Color) (st.Color, st.Color) {
		if day, night, ok := c.Pair(); ok {
			return day, night
		}
		return c, c
	}
	day, night := half(color)
	otherDay, otherNight := half(other)
	return st.LightDark(otherDay.Mix(day, share), otherNight.Mix(night, share))
}

// Fade 让颜色变淡，对应 color-mix(…, transparent)。
// 直接使用 Color.Alpha 保留原主题令牌，不占用新的 LightDark 全局槽位。
func Fade(color st.Color, alpha float32) st.Color { return color.Alpha(alpha) }

// 颜色名称和取值对应 theme.css。
var (
	Bg           = pair("#f5f5f5", "#1a1a1a")
	Sidebar      = pair("#f5f5f5", "#171717")
	Surface      = pair("#fafafa", "#1f1f1f")
	Raised       = pair("#ffffff", "#242424")
	Soft         = pair("#f0f0f0", "#2b2b2b")
	Hover        = pair("#e5e5e5", "#333333")
	Selected     = pair("#e9e9e9", "#343434")
	Accent       = pair("#0f5fa8", "#74b6fb")
	AccentHover  = pair("#0c508e", "#9acbff")
	AccentSoft   = pair("#eaf3fb", "#253648")
	OnAccent     = pair("#ffffff", "#171717")
	SegmentTrack = st.LightDark(st.Hex("#f0f0f0"), st.RGBA(255, 255, 255, 0.045))
	SegmentThumb = st.LightDark(st.Hex("#ffffff"), st.RGBA(255, 255, 255, 0.10))
	// 主要动作、开关和勾选都用不带色相的石墨色，和正文一样随深浅主题取反；强调色只留给链接、焦点和进行中的状态。
	Primary      = pair("#45474e", "#c6c8ce")
	PrimaryHover = pair("#54565c", "#cbccd2")
	OnPrimary    = pair("#ffffff", "#17181b")
	// 开关只用黑白：关闭是浅灰轨道配白滑块，打开时轨道取正文色、滑块取卡片色。
	// 灰阶是不带色相的中性灰；深色下关闭的滑块压暗一档，不在暗底上刺眼。
	SwitchOn       = pair("#262626", "#e5e5e5")
	SwitchOnHover  = pair("#3d3d3d", "#d4d4d4")
	SwitchOff      = pair("#e3e3e3", "#3d3d3d")
	SwitchOffHover = pair("#d6d6d6", "#474747")
	SwitchThumb    = pair("#ffffff", "#d9d9d9")
	SwitchThumbOn  = pair("#ffffff", "#262626")
	// SwitchKnobShadow 是滑块下的一层细投影，只交代高度，不带外圈光晕。
	SwitchKnobShadow = st.Shadow(st.BoxShadow{Y: 1, Blur: 2, Color: st.LightDark(st.RGBA(0, 0, 0, 0.22), st.RGBA(0, 0, 0, 0.4))})
	// FieldFill 是输入框的底：浅色下透明，深色下铺一层淡淡的描边色。
	FieldFill    = st.LightDark(st.RGBA(0, 0, 0, 0), st.RGBA(59, 59, 59, 0.3))
	Text         = pair("#171717", "#ededed")
	Secondary    = pair("#525252", "#b8b8b8")
	Tertiary     = pair("#616161", "#a3a3a3")
	Border       = pair("#dedede", "#3b3b3b")
	BorderSubtle = pair("#e8e8e8", "#303030")
	BorderStrong = pair("#bdbdbd", "#525252")
	Green        = pair("#007a55", "#00d492")
	GreenBg      = st.RGBA(0, 188, 125, 0.10)
	Red          = pair("#c10007", "#ff6467")
	RedBg        = st.RGBA(251, 44, 54, 0.10)
	// Work 开头的是项目里一件事的状态，取自 Alma 的 Lead，只作小面积提示。
	WorkRunning = pair("#476a8c", "#82a3c4")
	WorkNeeds   = pair("#a36b4f", "#bf927c")
	WorkDone    = pair("#4d7c66", "#7ba791")
	WorkFailed  = pair("#a35c56", "#b17d78")
	Amber       = pair("#a65f00", "#ffb900")
	// Running 是正在执行的那一步的圆点，比提醒用的 Amber 柔和。
	Running         = pair("#c08a4e", "#d9ae7c")
	AmberBg         = st.RGBA(254, 154, 0, 0.10)
	Info            = st.Hex("#2b7fff")
	AgentTeal       = pair("#087e8b", "#67d4df")
	AgentPurple     = pair("#7951b0", "#bd9aee")
	AgentAmber      = pair("#956000", "#efbd5b")
	AgentGreen      = pair("#28784b", "#7ecb9b")
	AgentRose       = pair("#ab4572", "#ed9abd")
	FileGit         = pair("#c84b2b", "#f06a3c")
	FileJavaScript  = pair("#926900", "#e2c54f")
	FilePurple      = pair("#79579d", "#b99bdd")
	FileTypeScript  = pair("#2f67a7", "#5da8e8")
	SyntaxKeyword   = pair("#7c3aed", "#c4b5fd")
	SyntaxString    = pair("#1a7f45", "#98d8a4")
	SyntaxFunction  = pair("#1d4ed8", "#93c5fd")
	SyntaxNumber    = pair("#b45309", "#f2b544")
	SyntaxType      = pair("#0e7490", "#67e8f9")
	SyntaxOperator  = pair("#a21caf", "#f0abfc")
	Code            = pair("#f4f4f5", "#171719")
	InlineCodeBg    = st.LightDark(st.RGBA(0, 0, 0, 0.06), st.RGBA(255, 255, 255, 0.095))
	TextSelection   = st.LightDark(st.RGBA(15, 95, 168, 0.22), st.RGBA(116, 182, 251, 0.28))
	Shadow          = black(0.06, 0.24)
	ShadowSoft      = black(0.08, 0.20)
	ShadowHeavy     = black(0.16, 0.42)
	ShadowSidebar   = black(0.06, 0.55)
	Overlay         = black(0.20, 0.42)
	DialogOverlay   = st.RGBA(0, 0, 0, 0.30)
	SidebarBorder   = fade(pair("#dedede", "#ededed"), 0.45, 0.08)
	FieldFocusRing  = fade(pair("#bdbdbd", "#74b6fb"), 0.40, 0.45)
	DeleteMuted     = fade(pair("#64748b", "#8b92a4"), 0.40, 0.40)
	DeleteHover     = fade(pair("#c45c5c", "#b56b6f"), 0.75, 0.75)
	DeleteConfirm   = pair("#c45c5c", "#b56b6f")
	SidebarTopTint  = fade(pair("#ffffff", "#242424"), 0.22, 0.22)
	ResizerHover    = fade(BorderStrong, 0.50, 0.50)
	ResizerDragging = fade(BorderStrong, 0.70, 0.70)
)

// Theme 让系统控件沿用同一套颜色和字体。
func Theme(dark bool, fontSize float32, fontFamily string) *ui.Theme {
	RegisterFonts()
	theme := ui.LightTheme()
	if dark {
		theme = ui.DarkTheme()
	}
	pick := func(color st.Color) st.Color {
		day, night, ok := color.Pair()
		switch {
		case !ok:
			return color
		case dark:
			return night
		}
		return day
	}
	theme.Background, theme.Surface, theme.SurfaceHover, theme.SurfacePressed = pick(Surface), pick(Raised), pick(Hover), pick(Selected)
	theme.Border, theme.BorderStrong, theme.Text, theme.TextMuted = pick(Border), pick(BorderStrong), pick(Text), pick(Tertiary)
	theme.Accent, theme.AccentHover, theme.AccentPressed, theme.AccentText = pick(Accent), pick(AccentHover), pick(AccentHover), pick(OnAccent)
	theme.Danger, theme.Warning, theme.Success, theme.Selection = pick(Red), pick(Amber), pick(Green), pick(TextSelection)
	theme.Inverse, theme.InverseText = pick(Raised), pick(Text)
	theme.Focus, theme.Radius, theme.FontSize, theme.Font = theme.Accent, 8, BodySize(fontSize), UIStack(fontFamily)
	theme.TooltipDelay = 150 * time.Millisecond
	theme.TooltipWarm = 150 * time.Millisecond
	return theme
}

// 由其他颜色混合得到，提前算好，每一帧直接使用。
var (
	StopBorder   = Mix(Red, Border, 0.4)
	UploadFailed = Mix(Red, Border, 0.45)
	LogBg        = Mix(Surface, Soft, 0.88)
	ImageOverlay = st.RGBA(0, 0, 0, 0.55)
	MemoryOn     = Mix(Accent, Secondary, 0.7)
	StopHover    = Fade(Red, 0.28)
	PillHover    = Fade(Mix(Hover, Text, 0.7/0.78), 0.78)
)
