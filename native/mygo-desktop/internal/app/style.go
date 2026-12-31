package app

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

func clamp(v, lo, hi float32) float32 { return min(max(v, lo), hi) }

var listRow = st.Of(
	st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.MinHeight(30), st.Padding(4, 8), st.Radius(8), st.Width(st.Fill),
	st.Hover(st.Background(kit.Hover)),
)

// markdownHeadings 只用三种字号，三级及以下与正文同号，靠字重和间距区分。
func markdownHeadings() [6]markdown.HeadingStyle {
	sizes := [6]float32{1.375, 1.125, 1, 1, 1, 1}
	var headings [6]markdown.HeadingStyle
	for i := range headings {
		headings[i] = markdown.HeadingStyle{
			Size: sizes[i], Weight: st.Semibold, Color: kit.Text,
			Top: 1.5, Bottom: 0.4,
		}
	}
	// 大标题下方多留一点，和它自己的字号相称。
	headings[0].Bottom, headings[1].Bottom = 0.6, 0.5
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
			CodeFont:            ui.Untrack(kit.MonoStack),
			LineHeight:          1.625,
			CodeLineHeight:      1.5,
			Text:                kit.Text,
			Muted:               kit.Tertiary,
			Link:                kit.Accent,
			Strong:              kit.Text,
			StrongWeight:        st.Semibold,
			LinkWeight:          st.Medium,
			Code:                kit.Text,
			CodeBackground:      kit.InlineCodeBg,
			CodeSize:            0.875,
			InlineCodeSize:      0.875,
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
