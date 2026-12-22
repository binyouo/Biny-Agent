package app

import (
	"slices"
	"strconv"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// HTML 按标签的含义用原生组件排版。不执行脚本，不解析 CSS，也不向网页视图传入原文。
type htmlView struct {
	s *Store
	o *markdown.Options
	// nested 是夹在标签之间的 Markdown，由占位标签按序号引用。
	nested []string
	// open 记住折叠内容的开合。公式排好后整份文档会重建，不能把读者展开的内容收回去。
	open  map[string]*ui.Signal[bool]
	key   string
	count int
}

const (
	nestedTag = "biny-markdown"
	mathTag   = "biny-math"
)

// htmlGroups 是需要跨块配对的标签。CommonMark 遇到空行就结束 HTML 块，
// <details> 里写 Markdown 时，开始和结束标签会落在两个块里。
var htmlGroups = map[string]bool{
	"details": true, "div": true, "p": true, "center": true, "blockquote": true, "section": true, "article": true, "main": true, "header": true, "footer": true,
	"aside": true, "figure": true, "ul": true, "ol": true, "li": true, "dl": true, "dd": true, "table": true, "thead": true, "tbody": true, "tr": true, "td": true, "th": true,
}

var hiddenHTML = []atom.Atom{atom.Script, atom.Style, atom.Iframe, atom.Object, atom.Embed, atom.Template, atom.Noscript, atom.Textarea, atom.Title, atom.Head, atom.Select, atom.Button}

var blockHTML = []atom.Atom{
	atom.Div, atom.P, atom.Center, atom.H1, atom.H2, atom.H3, atom.H4, atom.H5, atom.H6, atom.Ul, atom.Ol, atom.Li, atom.Dl, atom.Dt, atom.Dd, atom.Pre, atom.Table, atom.Blockquote, atom.Hr,
	atom.Section, atom.Article, atom.Main, atom.Header, atom.Footer, atom.Aside, atom.Nav, atom.Figure, atom.Figcaption, atom.Address, atom.Details, atom.Summary, atom.Img, atom.Video, atom.Audio,
}

func htmlAttr(node *html.Node, name string) string {
	for _, attr := range node.Attr {
		if attr.Key == name {
			return strings.TrimSpace(attr.Val)
		}
	}
	return ""
}

func htmlChildren(node *html.Node) (nodes []*html.Node) {
	for child := range node.ChildNodes() {
		nodes = append(nodes, child)
	}
	return nodes
}

func htmlBlock(node *html.Node) bool {
	return node.Type == html.ElementNode && (node.Data == nestedTag || slices.Contains(blockHTML, node.DataAtom) || slices.ContainsFunc(htmlChildren(node), htmlBlock))
}

func htmlText(node *html.Node) string {
	if node.Type == html.TextNode {
		return node.Data
	}
	var text strings.Builder
	for child := range node.ChildNodes() {
		text.WriteString(htmlText(child))
	}
	return text.String()
}

func (s *Store) chatHTML(raw string, o *markdown.Options) {
	(&htmlView{s: s, o: o}).show(raw)
}

func (v *htmlView) show(raw string) {
	nodes, err := html.ParseFragment(strings.NewReader(v.ungroup(raw)), &html.Node{Type: html.ElementNode, Data: "div", DataAtom: atom.Div})
	if err != nil {
		ui.Text(raw).PreserveSpaces()
		return
	}
	v.flow(nodes, htmlStyle{}, v.em(v.o.Theme.BlockSpacing))
}

// media 判断能否加载图片和音视频。文件预览里的地址相对那份文件，与 Markdown 图片一样只显示说明。
func (v *htmlView) media() bool { return v.o.Code != nil }

func (v *htmlView) em(n float32) float32 { return v.o.Theme.FontSize * n }

// htmlStyle 是从外层标签继承的行内格式。
type htmlStyle struct {
	style st.Attr
	href  string
	depth int
}

func (h htmlStyle) with(style st.Attr) htmlStyle {
	h.style = st.Of(h.style, style)
	return h
}

func htmlAlign(node *html.Node) st.Attr {
	align := strings.ToLower(htmlAttr(node, "align"))
	switch {
	case align == "center" || align == "middle" || node.DataAtom == atom.Center:
		return st.Of(st.TextAlign(st.Center), st.Align(st.Center))
	case align == "right":
		return st.Of(st.TextAlign(st.End), st.Align(st.End))
	}
	return st.Of()
}

// flow 把连续的行内内容合成一段文字，块级内容各占一行。
func (v *htmlView) flow(nodes []*html.Node, h htmlStyle, gap float32) ui.Element {
	return ui.Column().Style(st.Width(st.Fill), st.MinWidth(0), st.Gap(gap)).Children(func() { v.content(nodes, h) })
}

func (v *htmlView) content(nodes []*html.Node, h htmlStyle) {
	var line []*html.Node
	flush := func() {
		v.text(line, h)
		line = nil
	}
	for i := 0; i < len(nodes); i++ {
		if !htmlBlock(nodes[i]) {
			line = append(line, nodes[i])
			continue
		}
		flush()
		// 连续的图片排在同一行，徽章和并排截图都是这种写法。
		end, images := i, []*html.Node(nil)
		for ; end < len(nodes); end++ {
			if picture := htmlPicture(nodes[end]); picture != nil {
				images = append(images, nodes[end])
			} else if strings.TrimSpace(htmlText(nodes[end])) != "" || nodes[end].Type == html.ElementNode && nodes[end].DataAtom != atom.Br {
				break
			}
		}
		if len(images) > 0 {
			v.images(images, h)
			i = end - 1
			continue
		}
		v.block(nodes[i], h)
	}
	flush()
}

// htmlPicture 返回图片，或只包着一张图片的链接里的图片。
func htmlPicture(node *html.Node) *html.Node {
	if node.Type != html.ElementNode {
		return nil
	}
	if node.DataAtom == atom.Img {
		return node
	}
	if node.DataAtom != atom.A && node.DataAtom != atom.Picture || strings.TrimSpace(htmlText(node)) != "" {
		return nil
	}
	for child := range node.ChildNodes() {
		if picture := htmlPicture(child); picture != nil {
			return picture
		}
	}
	return nil
}

func (v *htmlView) images(nodes []*html.Node, h htmlStyle) {
	row := ui.Row().Style(st.Width(st.Fill), st.Wrap(true), st.Gap(v.em(.4)), st.Align(st.Center), h.style)
	if len(nodes) == 1 {
		row = ui.Column().Style(st.Width(st.Fill), h.style)
	}
	row.Children(func() {
		for _, node := range nodes {
			picture := htmlPicture(node)
			img := parser.Inline{Kind: parser.Image, Dest: htmlAttr(picture, "src"), Text: htmlAttr(picture, "alt"), Title: htmlAttr(picture, "title")}
			if !v.media() {
				ui.Text(firstOf(img.Text, "图片")).Style(st.TextColor(kit.Tertiary))
				continue
			}
			size := st.Of(st.MaxWidth(st.Fill))
			if width, err := strconv.ParseFloat(strings.TrimSuffix(htmlAttr(picture, "width"), "px"), 32); err == nil && width > 0 {
				size = st.Of(size, st.Width(float32(width)))
			}
			ui.Column().Style(size).Children(func() { v.s.chatImage(img, v.s.workspace.Peek().Project.Path) })
		}
	})
}

type htmlRun struct {
	text, href, math string
	style            st.Attr
}

// text 显示一段行内内容。空白按网页规则合并，<br> 换行。
func (v *htmlView) text(nodes []*html.Node, h htmlStyle) {
	var runs []htmlRun
	start := true
	write := func(value string, h htmlStyle) {
		var text strings.Builder
		for _, r := range value {
			if r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '\f' {
				if !start {
					text.WriteByte(' ')
				}
				start = true
				continue
			}
			start = false
			text.WriteRune(r)
		}
		if text.Len() > 0 {
			runs = append(runs, htmlRun{text: text.String(), href: h.href, style: h.style})
		}
	}
	trim := func() {
		if n := len(runs); n > 0 && runs[n-1].math == "" {
			runs[n-1].text = strings.TrimSuffix(runs[n-1].text, " ")
		}
	}
	var walk func(*html.Node, htmlStyle)
	walk = func(node *html.Node, h htmlStyle) {
		if node.Type == html.TextNode {
			write(node.Data, h)
			return
		}
		if node.Type != html.ElementNode || node.Namespace != "" || slices.Contains(hiddenHTML, node.DataAtom) {
			return
		}
		switch {
		case node.DataAtom == atom.Br:
			trim()
			runs, start = append(runs, htmlRun{text: "\n", style: h.style}), true
			return
		case node.DataAtom == atom.Input:
			if htmlAttr(node, "type") == "checkbox" {
				box := "☐ "
				if slices.ContainsFunc(node.Attr, func(attr html.Attribute) bool { return attr.Key == "checked" }) {
					box = "☑ "
				}
				write(box, h)
			}
			return
		case node.Data == mathTag:
			runs, start = append(runs, htmlRun{math: htmlText(node), style: h.style}), false
			return
		case node.DataAtom == atom.Q:
			write("“", h)
			defer write("”", h)
		}
		h = v.inline(node, h)
		for child := range node.ChildNodes() {
			walk(child, h)
		}
	}
	for _, node := range nodes {
		walk(node, h)
	}
	trim()
	if !slices.ContainsFunc(runs, func(run htmlRun) bool { return run.math != "" || strings.TrimSpace(run.text) != "" }) {
		return
	}
	ui.RichText(func() {
		for _, run := range runs {
			switch {
			case run.math != "":
				v.math(run)
			case run.href != "":
				ui.Link(run.text, "").Style(st.TextColor(v.o.Theme.Link), st.FontWeight(v.o.Theme.LinkWeight), run.style).OnClick(func() { v.o.OnLink(run.href) }).ContextMenu(func(m *ui.Menu) { v.o.LinkMenu(m, run.href) })
			default:
				ui.Text(run.text).Style(run.style)
			}
		}
	}).Style(st.Width(st.Fill))
}

func (v *htmlView) math(run htmlRun) {
	if v.o.InlineMath != nil {
		if object, ok := v.o.InlineMath(run.math, v.o.Theme.FontSize); ok {
			ui.Box().Label(run.math).Style(st.Width(object.Width), st.Height(object.Height+object.Depth), st.BaselineShift(-object.Depth)).Draw(object.Draw)
			return
		}
	}
	ui.Text(run.math).Style(run.style, st.Font(kit.MonoFont))
}

func (v *htmlView) inline(node *html.Node, h htmlStyle) htmlStyle {
	switch node.DataAtom {
	case atom.A:
		url := htmlAttr(node, "href")
		_, local := projectPath(url, v.s.workspace.Peek().Project.Path)
		if isWebLink(url) || strings.HasPrefix(url, "biny://") || local {
			h.href = url
		}
	case atom.B, atom.Strong:
		return h.with(st.FontWeight(v.o.Theme.StrongWeight))
	case atom.I, atom.Em, atom.Cite, atom.Var, atom.Dfn:
		return h.with(st.Italic(true))
	case atom.Del, atom.S, atom.Strike:
		return h.with(st.Strikethrough(true))
	case atom.U, atom.Ins:
		return h.with(st.Underline(true))
	case atom.Mark:
		return h.with(st.Background(kit.AccentSoft))
	case atom.Code, atom.Kbd, atom.Samp, atom.Tt:
		return h.with(st.Of(st.Font(kit.MonoFont), st.Background(kit.InlineCodeBg), st.FontSize(v.em(v.o.Theme.InlineCodeSize))))
	case atom.Small:
		return h.with(st.FontSize(v.em(.85)))
	case atom.Sup:
		return h.with(st.Of(st.FontSize(v.em(.75)), st.BaselineShift(v.em(.35))))
	case atom.Sub:
		return h.with(st.Of(st.FontSize(v.em(.75)), st.BaselineShift(v.em(-.15))))
	}
	return h
}

func (v *htmlView) block(node *html.Node, h htmlStyle) {
	theme, kids := v.o.Theme, htmlChildren(node)
	gap := v.em(theme.BlockSpacing)
	switch node.DataAtom {
	case atom.H1, atom.H2, atom.H3, atom.H4, atom.H5, atom.H6:
		level := int(node.Data[1] - '0')
		heading := theme.Headings[level-1]
		v.flow(kids, h, gap).Role(ui.RoleHeading).Level(level).Style(st.FontSize(v.em(heading.Size)), st.FontWeight(heading.Weight), st.TextColor(heading.Color), htmlAlign(node))
	case atom.Hr:
		ui.Box().Style(st.Width(st.Fill), st.Height(1), st.Background(kit.Border))
	case atom.Pre:
		v.s.codeBlock(strings.TrimSuffix(htmlText(node), "\n"), false, "", 480)
	case atom.Ul, atom.Ol:
		v.list(node, h)
	case atom.Blockquote:
		ui.Row().Style(st.Width(st.Fill), st.Align(st.Stretch), st.Gap(v.em(.85))).Children(func() {
			ui.Box().Style(st.Width(theme.QuoteBarWidth), st.NoShrink(true), st.Background(theme.QuoteBar))
			v.flow(kids, h, gap).Style(kit.Grow, st.TextColor(theme.QuoteText))
		})
	case atom.Dl:
		v.flow(kids, h, v.em(theme.ItemSpacing))
	case atom.Dt:
		v.flow(kids, h, gap).Style(st.FontWeight(theme.StrongWeight))
	case atom.Dd:
		v.flow(kids, h, gap).Style(st.Padding(0, 0, 0, v.em(theme.ListIndent)))
	case atom.Figcaption:
		v.flow(kids, h, gap).Style(st.TextColor(kit.Tertiary), st.FontSize(v.em(.9)))
	case atom.Table:
		v.table(node, h)
	case atom.Details:
		v.details(node, h)
	case atom.Video, atom.Audio:
		var source strings.Builder
		if err := html.Render(&source, node); err == nil && v.media() {
			if media, ok := parseChatMedia(source.String(), v.s.workspace.Peek().Project.Path); ok {
				v.s.chatPlayer(media)
			}
		}
	default:
		if node.Data == nestedTag {
			if at, err := strconv.Atoi(htmlAttr(node, "data-index")); err == nil && at >= 0 && at < len(v.nested) {
				markdown.View(v.nested[at], v.o)
			}
			return
		}
		v.flow(kids, v.inline(node, h), gap).Style(htmlAlign(node))
	}
}

func (v *htmlView) list(node *html.Node, h htmlStyle) {
	number := 1
	if start, err := strconv.Atoi(htmlAttr(node, "start")); err == nil {
		number = start
	}
	inner := h
	inner.depth++
	ui.Column().Role(ui.RoleList).Style(st.Width(st.Fill), st.Gap(v.em(v.o.Theme.ItemSpacing))).Children(func() {
		for _, item := range htmlChildren(node) {
			if item.DataAtom != atom.Li {
				v.content([]*html.Node{item}, inner)
				continue
			}
			marker := []string{"•", "◦", "▪"}[min(h.depth, 2)]
			if node.DataAtom == atom.Ol {
				if value, err := strconv.Atoi(htmlAttr(item, "value")); err == nil {
					number = value
				}
				marker = strconv.Itoa(number) + "."
				number++
			}
			ui.Row().Role(ui.RoleListItem).Style(st.Width(st.Fill), st.Align(st.Start)).Children(func() {
				ui.Text(marker).Style(st.MinWidth(v.em(v.o.Theme.ListIndent)), st.NoShrink(true), st.NoWrap(true), st.TextAlign(st.End), st.Padding(0, v.em(.45), 0, 0), st.TextColor(v.o.Theme.Muted))
				v.flow(htmlChildren(item), inner, v.em(v.o.Theme.ItemSpacing)).Style(kit.Grow)
			})
		}
	})
}

func (v *htmlView) details(node *html.Node, h htmlStyle) {
	kids := htmlChildren(node)
	title := []*html.Node{{Type: html.TextNode, Data: "详细信息"}}
	if at := slices.IndexFunc(kids, func(kid *html.Node) bool { return kid.DataAtom == atom.Summary }); at >= 0 {
		title = htmlChildren(kids[at])
		kids = slices.Delete(kids, at, at+1)
	}
	key := v.key + "/" + strconv.Itoa(v.count)
	v.count++
	open := v.open[key]
	if open == nil {
		open = ui.NewSignal(slices.ContainsFunc(node.Attr, func(attr html.Attribute) bool { return attr.Key == "open" }))
		if v.open != nil {
			v.open[key] = open
		}
	}
	label := "折叠内容"
	if len(title) > 0 {
		label = strings.TrimSpace(htmlText(&html.Node{FirstChild: title[0], LastChild: title[len(title)-1]}))
	}
	ui.Column().Style(st.Width(st.Fill)).Children(func() {
		ui.ButtonBase().Label(label).Expanded(open).OnClick(func() { open.Set(!open.Peek()) }).Style(st.Direction(st.Horizontal), st.Width(st.Fill), st.Align(st.Start), st.Gap(v.em(.35)), st.Radius(6), st.TextAlign(st.Start), kit.FocusRing).Children(func() {
			ui.Box().Style(st.Height(v.em(v.o.Theme.LineHeight)), st.Justify(st.Center), st.NoShrink(true), st.TextColor(v.o.Theme.Muted), st.Rotate(-90), st.When(open, st.Rotate(0)), kit.Interactive(kit.Quick)).Children(func() { kit.Icon("chevron", v.em(1)) })
			v.flow(title, h, 0).Style(kit.Grow)
		})
		kit.Reveal(open.Get, func() {
			v.flow(kids, h, v.em(v.o.Theme.BlockSpacing)).Style(st.Padding(v.em(.5), 0, 0, v.em(1.35)))
		})
	})
}

func (v *htmlView) table(node *html.Node, h htmlStyle) {
	var grid tableGrid
	var caption []*html.Node
	var walk func(*html.Node)
	walk = func(node *html.Node) {
		switch node.DataAtom {
		case atom.Caption:
			caption = htmlChildren(node)
		case atom.Tr:
			var row tableRow
			row.head = true
			for _, cell := range htmlChildren(node) {
				if cell.DataAtom != atom.Td && cell.DataAtom != atom.Th {
					continue
				}
				row.head = row.head && cell.DataAtom == atom.Th
				kids, align := htmlChildren(cell), htmlAlign(cell)
				if cell.DataAtom == atom.Th {
					align = st.Of(align, st.FontWeight(st.Semibold))
				}
				span, _ := strconv.Atoi(htmlAttr(cell, "colspan"))
				label := strings.Join(strings.Fields(htmlText(cell)), " ")
				row.cells = append(row.cells, tableCell{text: label, span: min(max(span, 1), 50), show: func(style st.Attr) {
					v.flow(kids, h, v.em(.3)).Style(style, align)
				}})
			}
			if len(row.cells) > 0 {
				grid.rows = append(grid.rows, row)
			}
		default:
			for child := range node.ChildNodes() {
				walk(child)
			}
		}
	}
	walk(node)
	if caption != nil {
		v.flow(caption, h, 0).Style(st.TextAlign(st.Center), st.TextColor(kit.Tertiary))
	}
	if len(grid.rows) > 0 {
		grid.show()
	}
}

// inlineSection 把夹着链接、图片等标签的段落和标题按 HTML 排版。返回 true 表示这一块已经显示。
func (v *htmlView) inlineSection(doc *parser.Document, i int) bool {
	b := doc.Block(i)
	if b.Kind != parser.Paragraph && b.Kind != parser.Heading {
		return false
	}
	in := doc.Inlines(i)
	if !slices.ContainsFunc(in, foreignHTML) {
		return false
	}
	raw := inlineHTML(in, 0, len(in))
	if b.Kind == parser.Heading {
		tag := "h" + strconv.Itoa(b.Level)
		raw = "<" + tag + ">" + raw + "</" + tag + ">"
	}
	v.show(raw)
	return true
}

// <?…?> 是能跨过空行的 HTML 块，用来把一组配对的标签和其中的 Markdown 合成一块。
const (
	groupOpen  = "<?biny-html\n"
	groupClose = "\n?>"
)

// groupHTML 把开始和结束标签分在不同块里的内容合成一块，整体排版。
// 只用于已经写完的正文，复制和查看源码仍用原文。
func groupHTML(source string) string {
	if !strings.Contains(source, "</") {
		return source
	}
	doc := parser.New(parser.Default)
	doc.Set(source)
	var out strings.Builder
	copied := 0
	for i := 1; i < doc.Block(0).Next; i = doc.Block(i).Next {
		if doc.Block(i).Kind != parser.HTMLBlock {
			continue
		}
		end, ok := htmlGroupEnd(doc, i)
		if !ok {
			continue
		}
		start, stop := doc.Block(i).Start, doc.Block(end).End
		if part := source[start:stop]; !strings.Contains(part, "?>") {
			out.WriteString(source[copied:start] + groupOpen + part + groupClose + "\n")
			copied = stop
		}
		i = end
	}
	return out.String() + source[copied:]
}

// ungroup 还原 groupHTML 合成的一块，其中的 Markdown 换成占位标签。
func (v *htmlView) ungroup(raw string) string {
	body, ok := strings.CutPrefix(raw, groupOpen)
	if !ok {
		return raw
	}
	body, _, _ = strings.Cut(body, groupClose)
	doc := parser.New(v.o.Extensions)
	doc.Set(body)
	var out strings.Builder
	for i := 1; i < doc.Block(0).Next; i = doc.Block(i).Next {
		b := doc.Block(i)
		if b.Kind == parser.HTMLBlock {
			out.WriteString(body[b.Start:b.End])
			continue
		}
		out.WriteString("<" + nestedTag + ` data-index="` + strconv.Itoa(len(v.nested)) + `"></` + nestedTag + ">")
		v.nested = append(v.nested, body[b.Start:b.End])
	}
	return out.String()
}

// htmlGroupEnd 找到配对标签全部结束的那一块。只有一块、或到文末也没有结束时不合并。
func htmlGroupEnd(doc *parser.Document, i int) (int, bool) {
	var stack []string
	for j := i; j < doc.Block(0).Next; j = doc.Block(j).Next {
		part := doc.Block(j)
		if part.Kind == parser.HTMLBlock {
			z := html.NewTokenizer(strings.NewReader(doc.Source()[part.Start:part.End]))
			for kind := z.Next(); kind != html.ErrorToken; kind = z.Next() {
				name, _ := z.TagName()
				tag := string(name)
				if !htmlGroups[tag] {
					continue
				}
				if kind == html.StartTagToken {
					stack = append(stack, tag)
				} else if at := lastIndex(stack, tag); kind == html.EndTagToken && at >= 0 {
					stack = stack[:at]
				}
			}
		}
		if len(stack) == 0 {
			return j, j != i
		}
	}
	return 0, false
}

func lastIndex(values []string, value string) int {
	for i := len(values) - 1; i >= 0; i-- {
		if values[i] == value {
			return i
		}
	}
	return -1
}

// inlineTags 是行内标签里按 HTML 排版的那些。其余写法（例如正文里的 List<String>）保留原文。
var inlineTags = []atom.Atom{atom.A, atom.Span, atom.Font, atom.Input, atom.Picture, atom.Source, atom.Q, atom.Cite, atom.Var, atom.Dfn, atom.Tt, atom.Abbr, atom.Time, atom.Big, atom.Label, atom.Wbr, atom.Ruby, atom.Rt, atom.Rp}

// foreignHTML 判断 Markdown 组件不认识、需要按 HTML 排版的行内标签和注释。
func foreignHTML(in parser.Inline) bool {
	if in.Kind != parser.HTML {
		return false
	}
	z := html.NewTokenizer(strings.NewReader(in.Text))
	if z.Next() == html.CommentToken {
		return true
	}
	name, _ := z.TagName()
	tag := atom.Lookup(name)
	return tag != 0 && (slices.Contains(inlineTags, tag) || slices.Contains(blockHTML, tag))
}

// plainHTML 是 Markdown 组件自己就能显示的行内标签。
func plainHTML(text string) bool {
	switch strings.ToLower(strings.Trim(strings.SplitN(strings.Trim(text, "<>/ "), " ", 2)[0], "/")) {
	case "br", "b", "strong", "i", "em", "u", "ins", "s", "del", "strike", "code", "kbd", "samp", "mark", "sub", "sup", "small":
		return true
	}
	return false
}

// inlineHTML 把混有标签的 Markdown 行内内容写成等价的 HTML。
func inlineHTML(in []parser.Inline, start, end int) string {
	var out strings.Builder
	for k := start; k < end; {
		n := in[k]
		next := max(n.Next, k+1)
		inner := func(tag, attrs string) {
			out.WriteString("<" + tag + attrs + ">" + inlineHTML(in, k+1, next) + "</" + tag + ">")
		}
		switch n.Kind {
		case parser.Text, parser.Mention, parser.Reference:
			out.WriteString(html.EscapeString(n.Text))
		case parser.HTML:
			if foreignHTML(n) || plainHTML(n.Text) {
				out.WriteString(n.Text)
			} else {
				out.WriteString(html.EscapeString(n.Text))
			}
		case parser.Code:
			out.WriteString("<code>" + html.EscapeString(n.Text) + "</code>")
		case parser.Math:
			out.WriteString("<" + mathTag + ">" + html.EscapeString(n.Text) + "</" + mathTag + ">")
		case parser.SoftBreak, parser.LineBreak:
			out.WriteString("<br>")
		case parser.FootnoteRef:
			out.WriteString("<sup>" + html.EscapeString(n.Text) + "</sup>")
		case parser.Strong:
			inner("strong", "")
		case parser.Emphasis:
			inner("em", "")
		case parser.Strikethrough:
			inner("del", "")
		case parser.Link:
			inner("a", ` href="`+html.EscapeString(n.Dest)+`"`)
		case parser.Image:
			out.WriteString(`<img src="` + html.EscapeString(n.Dest) + `" alt="` + html.EscapeString(parser.PlainText(in[k+1:next])) + `">`)
		default:
			out.WriteString(inlineHTML(in, k+1, next))
		}
		k = next
	}
	return out.String()
}
