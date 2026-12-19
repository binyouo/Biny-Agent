package app

import (
	"encoding/json"
	"os"
	"regexp"
	"strings"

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

func (s *Store) chatTable(doc *parser.Document, i int, streaming func() bool, math func(string, float32) (markdown.InlineObject, bool)) {
	b := doc.Block(i)
	data := tableSlices(doc, i)
	raw := strings.TrimSpace(doc.Source()[b.Start:b.End])
	copyText := func(format string) string {
		if streaming() {
			return ""
		}
		return serializeTable(data, format)
	}
	ui.Column().Style(st.Width(st.Fill), st.Gap(4)).Children(func() {
		ui.Dynamic(func() {
			streamingNow := streaming()
			ui.Row().Style(st.Width(st.Fill), st.Justify(st.End), st.Align(st.Center), st.Gap(4), st.Padding(0, 0, 4, 0)).Children(func() {
				copyMenu := ui.NewSignal(false)
				kit.DropMenu(kit.IconButton("copy", 24, 14, "复制表格", nil).Disabled(streamingNow), copyMenu, kit.MenuOption{Label: "复制表格", Width: 160}, func(m *kit.Menu) {
					m.Item("copy", "CSV", func() {
						if streaming() {
							return
						}
						writeTableClipboard(copyText("csv"), data)
					})
					m.Item("copy", "TSV", func() {
						if streaming() {
							return
						}
						writeTableClipboard(copyText("tsv"), data)
					})
					m.Item("file-text", "Markdown", func() {
						if streaming() {
							return
						}
						ui.Current().WriteClipboard(copyText("markdown"))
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
		opts := s.documentOptions(kit.ProseSize(kit.FontSize.Peek()))
		opts.InlineMath = math
		ui.Column().Style(st.Width(st.Fill), st.Overflow(st.ScrollX), st.Align(st.Start)).Children(func() {
			markdown.View(raw, opts)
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
