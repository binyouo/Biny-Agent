package app

import (
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

const contentWidth = 1200

func clamp(v, lo, hi float32) float32 { return min(max(v, lo), hi) }

var listRow = st.Of(
	st.Direction(st.Horizontal), st.Align(st.Center), st.Justify(st.Start), st.Gap(8), st.MinHeight(30), st.Padding(4, 8), st.Radius(8), st.Width(st.Fill),
	st.Hover(st.Background(kit.Hover)),
)

func (s *Store) documentOptions(fontSize float32) *markdown.Options {
	extensions := parser.Default
	if s.dollarMath.Peek() {
		extensions |= parser.ExtDollarMath
	}
	return &markdown.Options{Extensions: extensions, ShareSelection: true,
		Theme: &markdown.Theme{
			FontSize: fontSize, CodeFont: kit.MonoFont, LineHeight: 1.6, CodeLineHeight: 1.5, Text: kit.Text, Muted: kit.Tertiary,
			Link: kit.Accent, Code: kit.Text, CodeBackground: kit.Soft, CodeBlockBackground: kit.Code, CodeBlockBorder: kit.BorderSubtle,
		},
		HTML: s.chatHTML, OnLink: s.openLink, LinkMenu: s.linkMenu, PreserveLineBreaks: true,
		// 远程图片不自动加载，只显示说明文字；模型输出不能借此发起请求。
		LoadImage: nil,
	}
}

// text 是固定不变的文字。
func text(value string) func() string { return func() string { return value } }

func (s *Store) markdownOptions(fontSize float32) *markdown.Options {
	options := s.documentOptions(fontSize)
	options.Block = s.chatBlock
	options.Code = map[string]func(*markdown.CodeBlockView){
		"mermaid": s.chatDiagram,
		"strudel": s.chatPattern, "tidal": s.chatPattern,
		"infographic": s.chatDiagram,
	}
	return options
}
