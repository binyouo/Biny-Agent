package app

import (
	"slices"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"
)

// chatDoc 是一份正文的显示状态，输出过程中和写完后共用。
type chatDoc struct {
	s    *Store
	c    *ui.Context
	root mediaRoot
	// plainTables 让表格用默认样式。用户消息的气泡有自己的底色，不放带工具栏的表格。
	plainTables bool
	// plainLinks 让只有一个文件链接的段落仍显示为链接，用于文件预览里的目录。
	plainLinks bool
	seen       map[formula]bool
	// open 记住折叠内容的开合。公式排好后整份文档会重建，不能把读者展开的内容收回去。
	open map[string]*ui.Signal[bool]
}

func (s *Store) newChatDoc() *chatDoc {
	return &chatDoc{s: s, c: ui.Current(), root: mediaRoot{project: s.root()}, seen: map[formula]bool{}, open: map[string]*ui.Signal[bool]{}}
}

// markdownView 显示一份写完的正文。
func (s *Store) markdownView(source string, opts *markdown.Options) {
	s.newChatDoc().document(opts, func(o *markdown.Options) { markdown.View(groupHTML(source), o) })
}

// document 显示写完的文档。公式图片到达后整篇重排，选择和复制仍按整篇处理。
func (d *chatDoc) document(opts *markdown.Options, render func(*markdown.Options)) {
	d.follow(func(view *mathView) {
		o := derive(opts)
		o.HTML = func(raw string) { (&htmlView{doc: d, o: o, key: raw}).show(raw) }
		o.InlineMath = d.inline(view)
		o.Math = func(tex string) { d.equation(tex, o.Theme.FontSize) }
		o.Block = func(doc *parser.Document, i int) bool {
			return (&htmlView{doc: d, o: o}).inlineSection(doc, i) || d.special(doc, i, o, func() bool { return false })
		}
		render(o)
	})
}

// stream 显示还在输出的回复。写完的公式立即显示：含公式的段落各自排版，图片到达时不重建整条回复，后面的文字照常逐字出现。
func (d *chatDoc) stream(opts *markdown.Options, streaming func() bool, render func(*markdown.Options)) {
	o := derive(opts)
	o.Reveal = opts.Reveal
	o.HTML = func(raw string) { (&htmlView{doc: d, o: o, key: raw}).show(raw) }
	o.Block = func(doc *parser.Document, i int) bool {
		b := doc.Block(i)
		if b.Kind == parser.Table {
			d.follow(func(view *mathView) {
				cells := part(o, doc, i)
				cells.InlineMath = d.inline(view)
				d.special(doc, i, cells, streaming)
			})
			return true
		}
		if d.special(doc, i, o, streaming) {
			return true
		}
		// 没写完的段落每来几个字就变一次，先按普通文字显示。
		if b.Open {
			return false
		}
		if b.Kind == parser.MathBlock {
			d.equation(strings.TrimRight(doc.Lines(i), "\n"), o.Theme.FontSize)
			return true
		}
		if (&htmlView{doc: d, o: o}).inlineSection(doc, i) {
			return true
		}
		source, ok := mathParagraph(doc, i)
		if !ok {
			return false
		}
		options := part(o, doc, i)
		d.follow(func(view *mathView) {
			options.InlineMath = d.inline(view)
			markdown.View(source, options)
		})
		return true
	}
	render(o)
}

// special 显示表格、图片、音视频和文件卡片，返回 false 时按普通 Markdown 排版。
func (d *chatDoc) special(doc *parser.Document, i int, o *markdown.Options, streaming func() bool) bool {
	b := doc.Block(i)
	if b.Kind == parser.Table && !d.plainTables {
		d.s.chatTable(doc, i, streaming, o)
		return true
	}
	if b.Kind == parser.Paragraph || b.Kind == parser.HTMLBlock {
		if raw := strings.TrimSpace(doc.Source()[b.Start:b.End]); strings.HasPrefix(raw, "<") {
			if media, ok := parseChatMedia(raw, d.root); ok {
				d.s.chatPlayer(media)
				return true
			}
		}
	}
	if b.Kind == parser.Paragraph && !d.plainLinks {
		if name, ok := singleFileLink(doc.Inlines(i), d.root); ok {
			d.s.chatFileCard(name)
			return true
		}
	}
	// 还在写的段落先显示图片说明，避免每来几个字就重新读取一次图片。
	return !(b.Open && streaming()) && (b.Kind == parser.Paragraph || b.Kind == parser.Heading) && d.illustrated(doc, i, o)
}

// illustrated 把含有图片的段落拆成依次显示的文字和图片。
func (d *chatDoc) illustrated(doc *parser.Document, i int, o *markdown.Options) bool {
	if !slices.ContainsFunc(doc.Inlines(i), func(in parser.Inline) bool { return in.Kind == parser.Image }) {
		return false
	}
	// 去掉引用和列表的前缀后重新解析，行内内容的位置才能直接用来切分。
	source := strings.TrimRight(doc.Lines(i), "\n")
	inner := parser.New(o.Extensions)
	inner.Set(source)
	if inner.Len() != 2 {
		return false
	}
	type piece struct {
		text  string
		image parser.Inline
	}
	var pieces []piece
	in, from, found := inner.Inlines(1), 0, false
	text := func(end int) {
		if part := strings.TrimSpace(source[from:end]); part != "" {
			pieces = append(pieces, piece{text: escapeBlockStart(part)})
		}
	}
	for k := 0; k < len(in); k = in[k].Next {
		at := k
		if in[k].Kind == parser.Link && k+1 < len(in) && in[k+1].Kind == parser.Image && in[k+1].Next == in[k].Next {
			at++
		}
		if in[at].Kind != parser.Image {
			continue
		}
		text(in[k].Start)
		image := in[at]
		image.Text = parser.PlainText(in[at+1 : image.Next])
		pieces, from, found = append(pieces, piece{image: image}), in[k].End, true
	}
	if !found {
		return false
	}
	text(len(source))
	options, prefix := part(o, doc, i), ""
	if b := doc.Block(i); b.Kind == parser.Heading {
		prefix = strings.Repeat("#", b.Level) + " "
	}
	ui.Column().Style(st.Width(st.Fill), st.Gap(o.Theme.FontSize*.5)).Children(func() {
		for _, piece := range pieces {
			if piece.text == "" {
				d.s.chatImage(piece.image, d.root)
				continue
			}
			markdown.View(prefix+piece.text, options)
		}
	})
	return true
}

// derive 复制与内容无关的选项。
func derive(o *markdown.Options) *markdown.Options {
	return &markdown.Options{Extensions: o.Extensions, Theme: o.Theme, ShareSelection: o.ShareSelection, OnLink: o.OnLink, LinkMenu: o.LinkMenu, LinkColor: o.LinkColor, Preview: o.Preview, PreserveLineBreaks: o.PreserveLineBreaks, CodeBlock: o.CodeBlock, Code: o.Code}
}

// part 返回把 doc 的第 i 块单独排版时用的选项，文字颜色与原来的位置一致。
func part(o *markdown.Options, doc *parser.Document, i int) *markdown.Options {
	next := derive(o)
	next.InlineMath = o.InlineMath
	for i = doc.Block(i).Parent; i > 0; i = doc.Block(i).Parent {
		if b := doc.Block(i); b.Kind == parser.Quote {
			if b.Alert == parser.NoAlert {
				theme := *o.Theme
				theme.Text = theme.QuoteText
				next.Theme = &theme
			}
			break
		}
	}
	return next
}
