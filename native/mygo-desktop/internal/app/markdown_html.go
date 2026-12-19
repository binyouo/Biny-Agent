package app

import (
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// HTML 消息只投影文字和支持的格式。不执行脚本，不解析 CSS，也不向网页视图传入原文。
func (s *Store) chatHTML(raw string) {
	nodes, err := html.ParseFragment(strings.NewReader(raw), &html.Node{Type: html.ElementNode, Data: "div", DataAtom: atom.Div})
	if err != nil {
		ui.Text(raw).PreserveSpaces()
		return
	}
	ui.RichText(func() {
		newline, started := false, false
		write := func(value, href string, style st.Attr) {
			if value == "" {
				return
			}
			if newline && started {
				ui.Text("\n")
			}
			started, newline = true, false
			if href != "" {
				ui.Link(value, "").Style(style, st.TextColor(kit.Accent)).OnClick(func() { s.openLink(href) }).ContextMenu(func(m *ui.Menu) { s.linkMenu(m, href) })
			} else {
				ui.Text(value).Style(style)
			}
		}
		var walk func(*html.Node, st.Attr, string, bool)
		walk = func(node *html.Node, style st.Attr, href string, pre bool) {
			if node.Type == html.TextNode {
				value := node.Data
				if !pre && strings.TrimSpace(value) == "" && (!started || newline) {
					return
				}
				write(value, href, style)
				return
			}
			if node.Type != html.ElementNode || node.Namespace != "" {
				return
			}
			attr := func(name string) string {
				for _, v := range node.Attr {
					if v.Key == name {
						return strings.TrimSpace(v.Val)
					}
				}
				return ""
			}
			switch node.DataAtom {
			case atom.Script, atom.Style, atom.Iframe, atom.Object, atom.Embed, atom.Template, atom.Noscript, atom.Textarea, atom.Title:
				return
			case atom.Br:
				write("\n", "", style)
				return
			case atom.Img:
				write(attr("alt"), href, style)
				return
			case atom.A:
				url := attr("href")
				if isWebLink(url) || strings.HasPrefix(url, "biny://") {
					href = url
				} else if _, ok := projectPath(url, s.workspace.Peek().Project.Path); ok {
					href = url
				}
			case atom.B, atom.Strong, atom.Summary, atom.Th:
				style = st.Of(style, st.FontWeight(st.Semibold))
			case atom.I, atom.Em:
				style = st.Of(style, st.Italic(true))
			case atom.Del, atom.S:
				style = st.Of(style, st.Strikethrough(true))
			case atom.U:
				style = st.Of(style, st.Underline(true))
			case atom.Mark:
				style = st.Of(style, st.Background(kit.AccentSoft))
			case atom.Pre, atom.Code, atom.Kbd:
				pre = pre || node.DataAtom == atom.Pre
				style = st.Of(style, st.Font(kit.MonoFont), st.Background(kit.InlineCodeBg))
			case atom.H1, atom.H2, atom.H3, atom.H4, atom.H5, atom.H6:
				style = st.Of(style, st.FontWeight(st.Bold))
			}
			block := false
			switch node.DataAtom {
			case atom.Div, atom.P, atom.H1, atom.H2, atom.H3, atom.H4, atom.H5, atom.H6, atom.Li, atom.Pre, atom.Tr, atom.Blockquote, atom.Section, atom.Summary, atom.Details:
				newline, block = true, true
			}
			if node.DataAtom == atom.Li {
				write("• ", "", style)
			}
			for child := node.FirstChild; child != nil; child = child.NextSibling {
				walk(child, style, href, pre)
			}
			if block {
				newline = true
			}
			if node.DataAtom == atom.Td || node.DataAtom == atom.Th {
				write("  ", "", style)
			}
		}
		for _, node := range nodes {
			walk(node, st.Of(), "", false)
		}
	}).Style(st.Width(st.Fill), st.LineHeight(1.6))
}
