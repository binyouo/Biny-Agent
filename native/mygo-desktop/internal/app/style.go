package app

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const contentWidth = 760

func clamp(v, lo, hi float32) float32 { return min(max(v, lo), hi) }

var listRow = st.Of(
	st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.MinHeight(30), st.Padding(4, 8), st.Radius(8), st.Width(st.Fill),
	st.Hover(st.Background(kit.Hover)),
)

func markdownHeadings() [6]markdown.HeadingStyle {
	sizes := [6]float32{1.45, 1.25, 1.12, 1.02, 0.95, 0.9}
	weights := [6]st.Weight{st.Bold, 650, st.Semibold, st.Semibold, st.Semibold, st.Semibold}
	var headings [6]markdown.HeadingStyle
	for i := range headings {
		headings[i] = markdown.HeadingStyle{
			Size: sizes[i], Weight: weights[i], Color: kit.Text,
			Top: 1.3, Bottom: 0.45,
		}
	}
	headings[5].Color = kit.Secondary
	return headings
}

// markdownOptions 是正文的字体、颜色和代码块样式。图片、公式、表格和 HTML 由 chatDoc 处理。
func (s *Store) markdownOptions(fontSize float32) *markdown.Options {
	extensions := parser.Default
	if s.dollarMath.Peek() {
		extensions |= parser.ExtDollarMath
	}
	options := &markdown.Options{Extensions: extensions, ShareSelection: true,
		Theme: &markdown.Theme{
			FontSize:            fontSize,
			Font:                kit.UIStack(kit.FontFamily.Peek()),
			CodeFont:            kit.MonoFont,
			LineHeight:          1.62,
			CodeLineHeight:      1.5,
			Text:                kit.Text,
			Muted:               kit.Tertiary,
			Link:                kit.Accent,
			Strong:              kit.Text,
			StrongWeight:        st.Bold,
			LinkWeight:          st.Medium,
			Code:                kit.Text,
			CodeBackground:      kit.InlineCodeBg,
			CodeSize:            0.88,
			InlineCodeSize:      0.90,
			InlineCodeMargin:    0.16,
			BlockSpacing:        0.88,
			ItemSpacing:         0.30,
			Headings:            markdownHeadings(),
			ListIndent:          1.6,
			QuoteBar:            kit.BorderStrong,
			QuoteText:           kit.Secondary,
			QuoteBarWidth:       3,
			CodeBlockBackground: kit.Code,
			CodeBlockBorder:     kit.BorderSubtle,
			CodeBlockRadius:     10,
			CodeBlockPadding:    0.85,
			TableBorder:         kit.BorderSubtle,
			TableHeader:         kit.Soft,
			TableCellPadding:    [2]float32{0.6, 0.4},
		},
		OnLink: s.openLink, LinkMenu: s.linkMenu, PreserveLineBreaks: true,
		LinkColor: func(target string) (st.Color, bool) { return kit.Tertiary, s.deadReference(target) },
		Preview: func(target string) func(ui.Element) {
			if !s.deadReference(target) {
				return nil
			}
			return func(ui.Element) { ui.Text("引用已失效：" + target) }
		},
		// 远程图片不自动加载，只显示说明文字；模型输出不能借此发起请求。
		LoadImage: nil,
	}
	options.CodeBlock = func(block *markdown.CodeBlockView) { chatCode(block, options.Theme) }
	options.Code = map[string]func(*markdown.CodeBlockView){
		"mermaid": s.chatDiagram,
		"strudel": s.chatPattern, "tidal": s.chatPattern,
		"infographic": s.chatDiagram,
	}
	return options
}

// text 是固定不变的文字。
func text(value string) func() string { return func() string { return value } }
