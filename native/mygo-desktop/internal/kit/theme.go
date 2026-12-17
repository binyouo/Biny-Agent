// Package kit 是原生界面的视觉层：颜色、字号、图标和各页面共用的控件，取值与 renderer/src/styles 一致。
package kit

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

const (
	DefaultFontSize = 13
	MinFontSize     = 10
	MaxFontSize     = 32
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
func Fade(color st.Color, alpha float32) st.Color { return fade(color, alpha, alpha) }

// 颜色名称和取值对应 theme.css。
var (
	Bg              = pair("#f5f5f5", "#1a1a1a")
	Sidebar         = pair("#f5f5f5", "#171717")
	Surface         = pair("#fafafa", "#1f1f1f")
	Raised          = pair("#ffffff", "#242424")
	Soft            = pair("#f0f0f0", "#2b2b2b")
	Hover           = pair("#e5e5e5", "#333333")
	Selected        = pair("#e9e9e9", "#343434")
	Accent          = pair("#0f5fa8", "#74b6fb")
	AccentHover     = pair("#0c508e", "#9acbff")
	AccentSoft      = pair("#eaf3fb", "#253648")
	OnAccent        = pair("#ffffff", "#171717")
	SegmentTrack    = st.LightDark(st.Hex("#f0f0f0"), st.RGBA(255, 255, 255, 0.045))
	SegmentThumb    = st.LightDark(st.Hex("#ffffff"), st.RGBA(255, 255, 255, 0.10))
	SwitchThumb     = pair("#ffffff", "#ededed")
	Text            = pair("#171717", "#ededed")
	Secondary       = pair("#525252", "#b8b8b8")
	Tertiary        = pair("#616161", "#a3a3a3")
	Border          = pair("#dedede", "#3b3b3b")
	BorderSubtle    = pair("#e8e8e8", "#303030")
	BorderStrong    = pair("#bdbdbd", "#525252")
	Green           = pair("#007a55", "#00d492")
	GreenBg         = st.RGBA(0, 188, 125, 0.10)
	Red             = pair("#c10007", "#ff6467")
	RedBg           = st.RGBA(251, 44, 54, 0.10)
	Amber           = pair("#a65f00", "#ffb900")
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
	Code            = pair("#f0f0f0", "#1f1f1f")
	UserBubble      = pair("#ededed", "#2b2b2b")
	ChatUserBg      = pair("#7299a0", "#2f3643")
	ChatUserText    = pair("#f8fafc", "#f6f8fb")
	TextSelection   = pair("#cfe3f6", "#294968")
	Shadow          = black(0.06, 0.24)
	ShadowSoft      = black(0.08, 0.20)
	ShadowHeavy     = black(0.16, 0.42)
	ShadowSidebar   = black(0.06, 0.55)
	Overlay         = black(0.20, 0.42)
	DialogOverlay   = st.RGBA(0, 0, 0, 0.30)
	SidebarBorder   = fade(pair("#dedede", "#ededed"), 0.45, 0.08)
	FieldFocusRing  = fade(pair("#bdbdbd", "#74b6fb"), 0.40, 0.10)
	DeleteMuted     = fade(pair("#64748b", "#8b92a4"), 0.40, 0.40)
	DeleteHover     = fade(pair("#c45c5c", "#b56b6f"), 0.75, 0.75)
	DeleteConfirm   = pair("#c45c5c", "#b56b6f")
	SidebarTopTint  = fade(pair("#ffffff", "#242424"), 0.22, 0.22)
	ResizerHover    = fade(BorderStrong, 0.50, 0.50)
	ResizerDragging = fade(BorderStrong, 0.70, 0.70)
)

// FontSize 是用户选择的正文字号，所有文字和随字号变化的尺寸都由它换算。
var FontSize = ui.NewSignal[float32](DefaultFontSize)

// FontFamily 是用户选择的界面字体，空值为系统字体。
var FontFamily = ui.NewSignal("")

func Scale() float32 { return FontSize.Get() / DefaultFontSize }

// Font 是按默认字号设计的文字尺寸，对应 calc(Npx * var(--font-scale))。
func Font(size float32) st.Attr {
	return st.FontSize(func() float32 { return size * Scale() })
}

// Scaled 返回随字号缩放的长度。
func Scaled(size float32) func() float32 { return func() float32 { return size * Scale() } }

func ClampFont(size float32) float32 {
	if size == 0 {
		return DefaultFontSize
	}
	return min(max(size, MinFontSize), MaxFontSize)
}

// Theme 让系统控件沿用同一套颜色。
func Theme(dark bool, fontSize float32) *ui.Theme {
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
	theme.Focus, theme.Radius, theme.FontSize = theme.Accent, 8, fontSize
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

// Drawn 是自行排版文字用的字体，取当前字号和字体，不随之后的修改更新。
func Drawn(size float32) st.Attr {
	attrs := []st.Attr{st.FontSize(size * Scale())}
	if family := FontFamily.Peek(); family != "" {
		attrs = append(attrs, st.Font(family))
	}
	return st.Of(attrs...)
}

// Tabular 让数字等宽，变化时不跳动。
var Tabular = st.FontFeatures("tnum")
