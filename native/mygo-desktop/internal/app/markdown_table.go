package app

import (
	"encoding/json"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

type sheet struct {
	aligns  []parser.Align
	headers []string
	rows    [][]string
}

var brTag = regexp.MustCompile(`(?i)^<\s*br\s*/?\s*>$`)

func tableSlices(doc *parser.Document, i int) sheet {
	b := doc.Block(i)
	out := sheet{aligns: b.Align}
	for r := i + 1; r < b.Next; {
		rb := doc.Block(r)
		if rb.Kind == parser.TableRow {
			var cells []string
			for c := r + 1; c < rb.Next; {
				cb := doc.Block(c)
				if cb.Kind == parser.TableCell {
					cells = append(cells, tableCellText(doc.Inlines(c)))
				}
				c = cb.Next
			}
			if rb.Header {
				out.headers = cells
			} else {
				out.rows = append(out.rows, cells)
			}
		}
		r = rb.Next
	}
	return out
}

func tableCellText(in []parser.Inline) string {
	parts := []string{""}
	var walk func(int, int)
	walk = func(start, end int) {
		for k := start; k < end; {
			n := in[k]
			switch n.Kind {
			case parser.Text, parser.Code, parser.Math, parser.Mention, parser.Reference:
				parts[len(parts)-1] += n.Text
			case parser.SoftBreak, parser.LineBreak:
				parts[len(parts)-1] += " "
			case parser.HTML:
				if brTag.MatchString(strings.TrimSpace(n.Text)) {
					parts = append(parts, "")
				}
			case parser.FootnoteRef:
				parts[len(parts)-1] += "[^" + n.Text + "]"
			case parser.Image:
				// 图片在表格导出中保留替代文字，不写成链接地址。
				if n.Next > k+1 {
					walk(k+1, n.Next)
				}
			default:
				if n.Next > k+1 {
					walk(k+1, n.Next)
				} else if n.Kind == parser.HTML {
					// 其他内联 HTML 标签本身不进入文本。
				}
			}
			if n.Next > k {
				k = n.Next
			} else {
				k++
			}
		}
	}
	walk(0, len(in))
	for i := 0; i < len(parts); i++ {
		trimmed := strings.TrimLeftFunc(parts[i], isSpace)
		parts[i] = trimmed
		if parts[i] != "" {
			break
		}
	}
	for i := len(parts) - 1; i >= 0; i-- {
		trimmed := strings.TrimRightFunc(parts[i], isSpace)
		parts[i] = trimmed
		if parts[i] != "" {
			break
		}
	}
	return strings.Join(parts, "\n")
}

func isSpace(r rune) bool {
	return r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '\u00a0' || r == '\u3000'
}

func serializeTable(s sheet, format string) string {
	all := [][]string{}
	if len(s.headers) > 0 {
		all = append(all, s.headers)
	}
	all = append(all, s.rows...)
	switch format {
	case "markdown":
		if len(s.headers) == 0 {
			return ""
		}
		escape := func(cell string) string {
			var b strings.Builder
			for _, r := range cell {
				switch r {
				case '\\', '|', '`', '*', '_', '~', '[', ']', '<', '&':
					b.WriteByte('\\')
				}
				b.WriteRune(r)
			}
			return strings.NewReplacer("\r\n", "<br>", "\r", "<br>", "\n", "<br>").Replace(b.String())
		}
		line := func(cells []string) string {
			parts := make([]string, len(cells))
			for i, cell := range cells {
				parts[i] = escape(cell)
			}
			return "| " + strings.Join(parts, " | ") + " |"
		}
		var out []string
		out = append(out, line(s.headers))
		dashes := make([]string, len(s.headers))
		for i := range dashes {
			dashes[i] = "---"
		}
		out = append(out, line(dashes))
		for _, row := range s.rows {
			if len(row) < len(s.headers) {
				row = append(append([]string{}, row...), make([]string, len(s.headers)-len(row))...)
			}
			out = append(out, line(row))
		}
		return strings.Join(out, "\n")
	case "tsv":
		lines := make([]string, 0, len(all))
		for _, row := range all {
			cells := make([]string, len(row))
			for i, cell := range row {
				cell = strings.ReplaceAll(cell, "\t", `\t`)
				cell = strings.ReplaceAll(cell, "\r", `\r`)
				cell = strings.ReplaceAll(cell, "\n", `\n`)
				cells[i] = cell
			}
			lines = append(lines, strings.Join(cells, "\t"))
		}
		return strings.Join(lines, "\n")
	default:
		lines := make([]string, 0, len(all))
		for _, row := range all {
			cells := make([]string, len(row))
			for i, cell := range row {
				if strings.ContainsAny(cell, "\",\r\n") {
					cell = `"` + strings.ReplaceAll(cell, `"`, `""`) + `"`
				}
				cells[i] = cell
			}
			lines = append(lines, strings.Join(cells, ","))
		}
		return strings.Join(lines, "\n")
	}
}

func htmlEscape(text string) string {
	replacer := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "\n", "<br>")
	return replacer.Replace(text)
}

func tableHTML(data sheet) string {
	align := func(i int) string {
		if i >= len(data.aligns) {
			return ""
		}
		switch data.aligns[i] {
		case parser.AlignCenter:
			return ` style="text-align: center"`
		case parser.AlignRight:
			return ` style="text-align: right"`
		}
		return ""
	}
	var b strings.Builder
	b.WriteString("<table>")
	if len(data.headers) > 0 {
		b.WriteString("<thead><tr>")
		for i, cell := range data.headers {
			b.WriteString("<th" + align(i) + ">" + htmlEscape(cell) + "</th>")
		}
		b.WriteString("</tr></thead>")
	}
	if len(data.rows) > 0 {
		b.WriteString("<tbody>")
		for _, row := range data.rows {
			b.WriteString("<tr>")
			for i, cell := range row {
				b.WriteString("<td" + align(i) + ">" + htmlEscape(cell) + "</td>")
			}
			b.WriteString("</tr>")
		}
		b.WriteString("</tbody>")
	}
	b.WriteString("</table>")
	return b.String()
}

func writeTableClipboard(text string, data sheet) {
	ui.Current().Clipboard().SetData(transfer.New(transfer.NewItem(
		transfer.Bytes(transfer.HTML, []byte(tableHTML(data))),
		transfer.Bytes(transfer.Text, []byte(text)),
	)))
}

func (s *Store) chatTable(doc *parser.Document, i int, streaming func() bool, o *markdown.Options) {
	data := tableSlices(doc, i)
	copyText := func(format string) string {
		if streaming() {
			return ""
		}
		return serializeTable(data, format)
	}
	ui.Column().Style(st.Width(st.Fill), st.Gap(kit.Scaled(6.5))).Children(func() {
		ui.Dynamic(func() {
			streamingNow := streaming()
			ui.Row().Style(st.Width(st.Fill), st.Justify(st.End), st.Align(st.Center), st.Gap(kit.Scaled(3.25))).Children(func() {
				copyMenu, copied := ui.NewSignal(false), ui.NewSignal(false)
				stop := func() {}
				ui.OnCleanup(func() { stop() })
				done := func() {
					stop()
					copied.Set(true)
					stop = ui.Current().After(1500*time.Millisecond, func() { copied.Set(false) })
				}
				trigger := kit.IconButtonOf(func() string {
					if copied.Get() {
						return "check"
					}
					return "copy"
				}, 24, 14, "复制表格", nil).Disabled(streamingNow).Style(st.When(copied, st.TextColor(kit.Green)))
				kit.DropMenu(trigger, copyMenu, kit.MenuOption{Label: "复制表格", Width: 160}, func(m *kit.Menu) {
					m.Item("copy", "CSV", func() {
						if streaming() {
							return
						}
						writeTableClipboard(copyText("csv"), data)
						done()
					})
					m.Item("copy", "TSV", func() {
						if streaming() {
							return
						}
						writeTableClipboard(copyText("tsv"), data)
						done()
					})
					m.Item("file-text", "Markdown", func() {
						if streaming() {
							return
						}
						ui.Current().WriteClipboard(copyText("markdown"))
						done()
					})
				})
				saveMenu := ui.NewSignal(false)
				kit.DropMenu(kit.IconButton("download", 24, 14, "下载表格", nil).Disabled(streamingNow), saveMenu, kit.MenuOption{Label: "下载表格", Width: 180}, func(m *kit.Menu) {
					m.Item("file-text", "CSV", func() {
						if streaming() {
							return
						}
						s.saveTableFile("table.csv", "CSV 表格", []string{"csv"}, copyText("csv"))
					})
					m.Item("file-text", "Markdown", func() {
						if streaming() {
							return
						}
						s.saveTableFile("table.md", "Markdown 表格", []string{"md"}, copyText("markdown"))
					})
				})
			})
		})
		s.markdownTable(doc, i, o).show()
	})
}

// tableGrid 是一张待排版的表格，Markdown 与 HTML 表格共用。
type tableGrid struct {
	aligns []parser.Align
	rows   []tableRow
}

type tableRow struct {
	head  bool
	cells []tableCell
}

// tableCell 的 text 用于估算列宽和无障碍名称。show 为空时直接显示 text。
type tableCell struct {
	text  string
	extra float32
	span  int
	show  func(st.Attr)
}

func tableFont() (unit float32, font st.Attr) {
	unit = kit.ProseSize(kit.FontSize.Peek())
	return unit, st.Of(st.FontSize(unit*.875), st.LineHeight(1.25/.875), st.Font(kit.UIStack(kit.FontFamily.Peek())))
}

// blockMarker 匹配会被当成标题、列表等块级语法的开头。单元格只有行内内容，要转义后再排版。
var blockMarker = regexp.MustCompile(`^(?:\d{1,9}[.)]|[-+*#>=_~` + "`" + `]|\[[^\]]*\]:)`)

// markdownTable 逐格取出内容。只有带格式的单元格才交给 Markdown 组件，纯文字直接排版。
func (s *Store) markdownTable(doc *parser.Document, i int, o *markdown.Options) tableGrid {
	unit, font := tableFont()
	cell := *s.documentOptions(unit * .875)
	cell.Theme.LineHeight = 1.25 / .875
	if o != nil {
		cell.Block, cell.Code, cell.OnLink, cell.LinkMenu = o.Block, o.Code, o.OnLink, o.LinkMenu
		if o.InlineMath != nil {
			// Markdown 组件按正文字号要过一份公式，缩小它即可，不再按表格字号另画一份。
			cell.InlineMath = func(tex string, _ float32) (markdown.InlineObject, bool) {
				object, ok := o.InlineMath(tex, o.Theme.FontSize)
				scale := cell.Theme.FontSize / o.Theme.FontSize
				object.Width, object.Height, object.Depth = object.Width*scale, object.Height*scale, object.Depth*scale
				return object, ok
			}
		}
	}
	b := doc.Block(i)
	grid := tableGrid{aligns: b.Align}
	for r := i + 1; r < b.Next; r = doc.Block(r).Next {
		row := tableRow{head: doc.Block(r).Header}
		for c := r + 1; c < doc.Block(r).Next; c = doc.Block(c).Next {
			in := doc.Inlines(c)
			item := tableCell{text: tableCellText(in), span: 1}
			if slices.ContainsFunc(in, func(span parser.Inline) bool { return span.Kind != parser.Text }) {
				for _, span := range in {
					switch span.Kind {
					case parser.Code:
						item.extra += unit * .4
					case parser.Math:
						if cell.InlineMath == nil {
							continue
						}
						if object, ok := cell.InlineMath(span.Text, cell.Theme.FontSize); ok {
							item.extra += object.Width - ui.Current().ShapeText(span.Text, font, 0).Width
						}
					}
				}
				source := strings.ReplaceAll(strings.TrimSpace(doc.Source()[doc.Block(c).Start:doc.Block(c).End]), `\|`, "|")
				if in[0].Kind == parser.Text {
					if at := blockMarker.FindStringIndex(source); at != nil {
						source = source[:at[1]-1] + `\` + source[at[1]-1:]
					}
				}
				item.show = func(style st.Attr) {
					ui.Column().Style(style).Children(func() { markdown.View(source, &cell) })
				}
			}
			row.cells = append(row.cells, item)
		}
		grid.rows = append(grid.rows, row)
	}
	return grid
}

// show 按每列的内容比例分配剩余宽度，放不下时横向滚动。
func (grid tableGrid) show() {
	unit, font := tableFont()
	header := st.Of(font, st.FontWeight(st.Semibold))
	columns := len(grid.aligns)
	for _, row := range grid.rows {
		count := 0
		for _, cell := range row.cells {
			count += cell.span
		}
		if grid.aligns == nil {
			columns = max(columns, count)
		}
	}
	widths := make([]float32, columns)
	c := ui.Current()
	for _, row := range grid.rows {
		at, style := 0, font
		if row.head {
			style = header
		}
		for _, cell := range row.cells {
			if at < columns && cell.span == 1 {
				widths[at] = max(widths[at], min(c.ShapeText(cell.text, style, 0).Width+cell.extra, 30*unit)+2*unit+1)
			}
			at += cell.span
		}
	}
	minWidth := float32(2)
	for i := range widths {
		widths[i] = max(widths[i], 3*unit)
		minWidth += widths[i]
	}
	show := func(index int, row tableRow) {
		ui.Row().Role(ui.RoleRow).Style(st.Width(st.Fill), st.Align(st.Stretch),
			st.When(row.head, st.Background(kit.Fade(kit.Soft, .8))),
			st.When(index > 0, st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Border))).Children(func() {
			cells := row.cells
			for i := 0; i < columns; {
				cell := tableCell{span: 1}
				if len(cells) > 0 {
					cell, cells = cells[0], cells[1:]
				}
				width := float32(0)
				for end := min(i+cell.span, columns); i < end; i++ {
					width += widths[i]
				}
				role, style := ui.RoleCell, font
				if row.head {
					role, style = ui.RoleColumnHeader, header
				}
				if i <= len(grid.aligns) {
					switch grid.aligns[i-1] {
					case parser.AlignCenter:
						style = st.Of(style, st.TextAlign(st.Center))
					case parser.AlignRight:
						style = st.Of(style, st.TextAlign(st.End))
					}
				}
				ui.Column().Role(role).Label(cell.text).Style(st.Width(width), st.Grow(width), st.NoShrink(true), st.Padding(unit/2, unit)).Children(func() {
					style = st.Of(style, st.Width(st.Fill))
					if cell.show != nil {
						cell.show(style)
					} else {
						ui.Text(cell.text).PreserveSpaces().Style(style)
					}
				})
			}
		})
	}
	port := ui.Column().Style(st.Width(st.Fill), st.MinWidth(0), st.Overflow(st.ScrollX), st.Align(st.Start))
	size := port.Size()
	port.Children(func() {
		ui.Column().Role(ui.RoleTable).Label("消息表格").Selectable().Style(st.Width(func() float32 { return max(size.Get().Width, minWidth) }), st.NoShrink(true), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Fade(kit.Soft, .4))).Children(func() {
			for i, row := range grid.rows {
				show(i, row)
			}
		})
	})
}

func (s *Store) saveTableFile(name, label string, extensions []string, data string) {
	body, err := json.Marshal(params{
		"title":       "保存表格",
		"defaultPath": name,
		"filters":     []params{{"name": label, "extensions": extensions}},
	})
	if err != nil {
		return
	}
	s.platform.Window("dialog.save", body, func(result any, err error) {
		if err != nil {
			s.warn(err.Error())
			return
		}
		fields, _ := result.(map[string]any)
		target, _ := fields["filePath"].(string)
		if target == "" {
			return
		}
		if err := os.WriteFile(target, []byte(data), 0o600); err != nil {
			s.warn("保存表格失败：" + err.Error())
			return
		}
		s.tell("表格已保存")
	})
}
