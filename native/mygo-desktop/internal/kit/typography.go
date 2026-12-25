package kit

import (
	"bytes"
	"compress/gzip"
	"io"
	"log"
	"strings"
	"sync"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 字体尺寸刻度以 13px 偏好基准定义（Scale=1），所有界面与阅读字号都随 FontSize 等比缩放。
const (
	DefaultFontSize = 13
	MinFontSize     = 10
	MaxFontSize     = 32

	SizeMicro    float32 = 11   // 键帽、紧凑角标
	SizeCaption  float32 = 12   // 时间戳、页脚元信息、计数、卡片副标题
	SizeLabel    float32 = 12.5 // 侧栏分组标题、设置描述
	SizeSmall    float32 = 13   // 输入框工具栏、次要说明、工具参数
	SizeSidebar  float32 = 14   // 侧栏项目与会话条目
	SizeBody     float32 = 14   // 界面正文、顶栏、按钮与菜单项
	SizeSettings float32 = 14.5 // 设置导航、设置行标题、分组标题
	SizeComposer float32 = 15.5 // 输入框正文
	SizeProse    float32 = 16.5 // 对话 Markdown 阅读正文与用户消息
	SizeSubhead  float32 = 16   // 次级标题、空态副标题
	SizeTitle    float32 = 18   // 弹窗标题、空态标题
	SizeHeading  float32 = 22   // 设置页与页面主标题
)

// MonoFamily 是内置注册的编程等宽字体家族名，MonoFont 带系统回退栈以便覆盖 CJK 与符号。
const (
	MonoFamily = "Ioskeley Mono"
	MonoFont   = MonoFamily + ", SF Mono, Menlo, Cascadia Mono, Consolas, monospace"
)

var (
	// FontSize 是用户选择的界面基准字号，所有文字和随字号变化的尺寸都由它换算。
	FontSize = ui.NewSignal[float32](DefaultFontSize)

	// FontFamily 是用户选择的界面字体，空值或 "system" 表示系统默认字体。
	FontFamily = ui.NewSignal("")

	// Mono 与 Tabular 是常用的排版属性。Mono 跟随所选的代码字体。
	Mono    = st.Font(MonoStack)
	Tabular = st.FontFeatures("tnum")

	// 语义化字号与行高令牌，统一各模块的基础排版。
	TextCaption = st.Of(Font(SizeCaption), st.LineHeight(1.4))
	TextSmall   = st.Of(Font(SizeSmall), st.LineHeight(1.45))
	TextBody    = st.Of(Font(SizeBody), st.LineHeight(1.45))
	TextProse   = st.Of(Font(SizeProse), st.LineHeight(1.62))
	TextMono    = st.Of(Mono, Font(SizeSmall), st.LineHeight(1.5))

	registerFontsOnce sync.Once
	registeredFonts   bool
)

var embeddedMonoFonts = []string{
	"fonts/IoskeleyMono-Regular.ttf.gz",
	"fonts/IoskeleyMono-Bold.ttf.gz",
}

// RegisterFonts 注册随应用打包的等宽字体（Ioskeley Mono Regular / Bold）。
// 可重复调用，只执行一次。
func RegisterFonts() bool {
	registerFontsOnce.Do(func() {
		ok := true
		for _, name := range embeddedMonoFonts {
			if err := registerGzippedFont("assets/"+name, MonoFamily); err != nil {
				log.Printf("注册内置字体 %s 失败：%v", name, err)
				ok = false
			}
		}
		registeredFonts = ok
	})
	return registeredFonts
}

func registerGzippedFont(path, family string) error {
	raw, err := assets.ReadFile(path)
	if err != nil {
		return err
	}
	reader, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return err
	}
	defer reader.Close()
	data, err := io.ReadAll(reader)
	if err != nil {
		return err
	}
	return ui.RegisterFont(data, family)
}

// UIStack 把用户选择的界面字体规范成带系统回退的字体栈；空值或 "system" 返回空串以走原生系统字体。
func UIStack(family string) string {
	family = strings.TrimSpace(family)
	if family == "" || strings.EqualFold(family, "system") {
		return ""
	}
	if strings.Contains(family, ",") {
		return family
	}
	return family + ", system-ui"
}

// Scale 返回当前字号相对默认 13px 基准的缩放倍率。
func Scale() float32 { return FontSize.Get() / DefaultFontSize }

// BodySize 把偏好基准字号换算成默认界面控件字号（13px 基准下为 14px）。
func BodySize(base float32) float32 { return (base * SizeBody) / DefaultFontSize }

// ProseSize 把偏好基准字号换算成对话正文阅读字号（13px 基准下为 16.5px）。
func ProseSize(base float32) float32 { return (base * SizeProse) / DefaultFontSize }

// Font 是按默认字号设计的文字尺寸，对应 calc(Npx * var(--font-scale))。
func Font(size float32) st.Attr {
	return st.FontSize(func() float32 { return size * Scale() })
}

// Scaled 返回随字号缩放的长度。
func Scaled(size float32) func() float32 { return func() float32 { return size * Scale() } }

// ClampFont 把字号收进合法区间，0 视为默认字号。
func ClampFont(size float32) float32 {
	if size == 0 {
		return DefaultFontSize
	}
	return min(max(size, MinFontSize), MaxFontSize)
}

// Drawn 是自行排版文字用的字体，取当前字号和界面字体栈，不随之后的修改更新。
func Drawn(size float32) st.Attr {
	attrs := []st.Attr{st.FontSize(size * Scale())}
	if stack := UIStack(FontFamily.Peek()); stack != "" {
		attrs = append(attrs, st.Font(stack))
	}
	return st.Of(attrs...)
}
