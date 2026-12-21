package app

import (
	"encoding/json"
	"fmt"
	"path"
	"strings"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/syntax"
)

// 工具调用代码块的版式对应 Alma 的 CodeBlock / BashOutputDisplay（alma-reverse notes/40）
// 和 Electron 的 .tool-code-block：无标题条、无行号，参数块用虚线边框，
// 复制按钮悬停时出现在右上角；命令输出首屏只给 10 行，其余按需展开。
const (
	codeBlockLineRatio = 1.55
	// 超过这个体量的文本交给虚拟化的 editor.View，几十万字的输出也不会卡住界面。
	codeVirtualBytes = 16384
	codeVirtualLines = 400
	codeChunkLines   = 32
	// outputPreviewLines 对应 Alma 的 STREAMING_LINE_LIMIT。
	outputPreviewLines = 10
	// outputExpandedHeight 近似 Alma 展开输出的 max-h-[60vh]。
	outputExpandedHeight = 480
)

// 复用 markdown 的 GitHub 浅/深色语法配色，让工具卡片与对话正文一致。
var codeSyntaxColors = markdown.DefaultCodeColors()

type toolCodeOpts struct {
	Text string
	// Language 是适配器给出的语言名（如 bash、json），Target 是文件路径，二者都没有时只识别 JSON。
	Language, Target string
	GroupLabel       string
	CopyLabel        string
	MaxHeight        float32
	// Dashed 用于工具参数，IsError 用红色描边，Wrap 让文字折行而不是横向滚动。
	Dashed, IsError, Wrap bool
	// Child 对应子代理内部调用的紧凑参数/结果块。
	Child bool
	// Bare 去掉自身的边框和底色，用于嵌进外层输出框。
	Bare bool
	// ExpandKey 非空时将展开状态持久化在 Store.expanded 中，流式更新不回弹。
	ExpandKey string
	// OnCopy 替换默认的复制整段文本，如输出被截断时复制完整输出。
	OnCopy func()
}

// toolCodeBlock 显示带语法高亮的只读文本，复制按钮悬停时出现在右上角。
func (s *Store) toolCodeBlock(o toolCodeOpts) ui.Element {
	size := max(10, 12*(kit.FontSize.Peek()/kit.DefaultFontSize))
	trimmed := strings.TrimRight(o.Text, "\n")
	lines := strings.Split(trimmed, "\n")
	lang := resolveCodeLanguage(o.Language, o.Target, o.Text)
	maxHeight := o.MaxHeight
	if maxHeight <= 0 {
		maxHeight = 340
	}
	padTop, padBottom, padLeft := float32(12), float32(12), float32(14)
	if o.Child {
		padTop, padBottom, padLeft = 8, 8, 10
	}
	natural := float32(len(lines))*size*1.5 + padTop + padBottom + 2
	virtual := len(o.Text) > codeVirtualBytes || len(lines) > codeVirtualLines

	copied := ui.NewSignal(false)
	var cancelCopied func()
	ui.OnCleanup(func() {
		if cancelCopied != nil {
			cancelCopied()
		}
	})
	copyLabel := firstOf(o.CopyLabel, "复制代码")
	copy := func() {
		c := ui.Current()
		if o.OnCopy != nil {
			o.OnCopy()
		} else {
			c.WriteClipboard(o.Text)
		}
		copied.Set(true)
		if cancelCopied != nil {
			cancelCopied()
		}
		cancelCopied = c.After(1500*time.Millisecond, func() { copied.Set(false) })
	}

	base := kit.Text
	if o.IsError {
		base = kit.Red
	}
	box := ui.Column().Group().Style(
		st.Width(st.Fill), st.MinWidth(0), st.Overflow(st.Clip),
		st.When(!o.Bare, st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Fade(kit.Soft, 0.4))),
		st.When(!o.Bare && o.Dashed, st.BorderStyle(st.Dashed), st.BorderColor(kit.Fade(kit.Border, 0.6))),
		st.When(!o.Bare && o.IsError, st.BorderColor(kit.Fade(kit.Red, 0.35))),
	)
	if !o.Bare || o.GroupLabel != "" {
		box = box.Role(ui.RoleGroup).Label(firstOf(o.GroupLabel, "代码块"))
	}
	return box.Children(func() {
		if virtual {
			buffer := editor.NewBuffer(o.Text)
			if lang != nil {
				buffer.SetLanguage(lang)
			}
			state := &editor.State{
				Buffer: buffer, ReadOnly: true, LineNumbers: editor.LineNumbersOff,
				Font: editor.Font{Family: kit.MonoFont, Size: size}, LineHeight: 1.5,
				NoActiveLine: true, NoFolding: true, NoStickyScroll: true, NoScrollPastEnd: true, NoIndentGuides: true,
				NoInputMethod: true, NoDefinitionClick: true, NoDefinitionLink: true,
				Theme: &editor.Theme{Background: kit.Code, Text: base},
			}
			ui.Column().Style(st.Width(st.Fill), st.Height(min(natural, maxHeight)), st.Padding(6, 24, 6, 4)).Children(func() {
				editor.View(state).Style(st.Grow(1), st.Width(st.Fill))
			})
		} else {
			chunks := chunkCodeSpans(highlightCodeLines(lines, lang, base), codeChunkLines)
			text := func(attrs ...st.Attr) st.Attr {
				return st.Of(append([]st.Attr{st.Font(kit.MonoFont), st.FontSize(size), st.LineHeight(1.5), st.TabSize(4), st.TextColor(base)}, attrs...)...)
			}
			ui.ScrollView().Style(st.Width(st.Fill), st.MinWidth(0), st.MaxHeight(maxHeight)).Children(func() {
				if o.Wrap {
					ui.Column().Selectable().Style(st.Width(st.Fill), st.MinWidth(0), st.Padding(padTop, 36, padBottom, padLeft)).Children(func() {
						for _, chunk := range chunks {
							ui.Spans(chunk).PreserveSpaces().Style(st.Width(st.Fill), text())
						}
					})
					return
				}
				ui.Column().Style(st.Width(st.Fill), st.MinWidth(0), st.Overflow(st.ScrollX)).Children(func() {
					ui.Column().Selectable().Style(st.Padding(padTop, 36, padBottom, padLeft), st.NoShrink(true), st.Align(st.Start)).Children(func() {
						for _, chunk := range chunks {
							ui.Spans(chunk).PreserveSpaces().Style(st.NoWrap(true), text())
						}
					})
				})
			})
		}
		ui.ButtonBase().Label(copyLabel).Tooltip(func() string {
			if copied.Get() {
				return "已复制"
			}
			return copyLabel
		}).FocusRing(false).OnClick(copy).Style(
			st.Position(st.Absolute), st.Top(6), st.Right(6),
			st.Size(22), st.Radius(5), st.Align(st.Center), st.Justify(st.Center),
			st.Background(kit.Fade(kit.Raised, 0.85)), st.TextColor(kit.Tertiary),
			st.Opacity(0), st.GroupHover(st.Opacity(1)), st.GroupFocusWithin(st.Opacity(1)), st.When(copied, st.Opacity(1), st.TextColor(kit.Green)),
			st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), st.Pressed(st.Scale(0.92)), kit.FocusRing, kit.Interactive(kit.Quick),
		).Children(func() {
			kit.IconOf(func() string {
				if copied.Get() {
					return "check"
				}
				return "copy"
			}, 14)
		})
	})
}

// commandOutputBlock 显示命令输出：首屏只给前 10 行，其余按需展开，展开后限高滚动。
func (s *Store) commandOutputBlock(o toolCodeOpts) {
	lines := strings.Split(strings.TrimRight(o.Text, "\n"), "\n")
	if len(lines) <= outputPreviewLines {
		s.toolCodeBlock(o)
		return
	}
	hidden := len(lines) - outputPreviewLines
	preview := strings.Join(lines[:outputPreviewLines], "\n")
	var expanded func() bool
	var toggleExpanded func()
	if o.ExpandKey != "" {
		key := o.ExpandKey
		expanded = func() bool { return s.expanded.Has(key) }
		toggleExpanded = func() { s.expanded.Toggle(key) }
	} else {
		local := ui.NewSignal(false)
		expanded = local.Get
		toggleExpanded = func() { local.Set(!local.Peek()) }
	}
	ui.Column().Role(ui.RoleGroup).Label(firstOf(o.GroupLabel, "命令输出")).Style(
		st.Width(st.Fill), st.MinWidth(0), st.Overflow(st.Clip),
		st.Radius(8), st.BorderWidth(1), st.BorderColor(kit.Border), st.Background(kit.Fade(kit.Soft, 0.4)),
	).Children(func() {
		ui.DynamicOn(expanded, func(open bool) {
			part := o
			part.Bare, part.GroupLabel = true, ""
			if open {
				part.MaxHeight = outputExpandedHeight
			} else {
				part.Text, part.MaxHeight = preview, 1e6
				if part.OnCopy == nil {
					full := o.Text
					part.OnCopy = func() { ui.Current().WriteClipboard(full) }
				}
			}
			s.toolCodeBlock(part)
		})
		label := func() string {
			if expanded() {
				return "收起输出"
			}
			return fmt.Sprintf("显示其余 %d 行…", hidden)
		}
		ui.ButtonBase().Label(label).Expanded(expanded).FocusRing(false).OnClick(toggleExpanded).Style(
			st.Width(st.Fill), st.Direction(st.Horizontal), st.Align(st.Center), st.Padding(6, 14),
			st.BorderWidth(1, 0, 0, 0), st.BorderColor(kit.Fade(kit.Border, 0.6)),
			st.TextColor(kit.Accent), st.Hover(st.TextColor(kit.AccentHover), st.Background(kit.Fade(kit.Hover, 0.5))),
			kit.FocusRing, kit.Colors(kit.Quick),
		).Children(func() {
			ui.Text(label).Style(kit.Font(11.5), kit.Tabular, st.NoWrap(true))
		})
	})
}

func highlightCodeLines(lines []string, lang *syntax.Language, base st.Color) [][]ui.Span {
	out := make([][]ui.Span, len(lines))
	var state uint64
	var toks []syntax.Token
	for i, line := range lines {
		if lang == nil || lang.Tokenizer == nil {
			if line != "" {
				out[i] = []ui.Span{{Text: line, Style: st.TextColor(base)}}
			}
			continue
		}
		toks, state = lang.Tokenizer.Tokenize(line, state, toks[:0])
		spans := make([]ui.Span, 0, len(toks)+1)
		start := 0
		for _, t := range toks {
			end := min(t.End, len(line))
			if end > start {
				spans = append(spans, ui.Span{Text: line[start:end], Style: tokenStyle(codeSyntaxColors, t.Kind, base)})
			}
			start = max(start, end)
		}
		if start < len(line) {
			spans = append(spans, ui.Span{Text: line[start:], Style: st.TextColor(base)})
		}
		out[i] = spans
	}
	return out
}

func tokenStyle(cc *markdown.CodeColors, kind syntax.TokenKind, base st.Color) st.Attr {
	style := cc.Tokens[kind]
	color := base
	if style.Color.IsSet() {
		color = style.Color
	}
	attr := st.TextColor(color)
	switch {
	case style.Bold:
		attr = st.Of(attr, st.FontWeight(st.Semibold))
	case style.Italic:
		attr = st.Of(attr, st.Italic(true))
	}
	return attr
}

// chunkCodeSpans 把若干行排成一段文字，长输出只需重排用到的段。
func chunkCodeSpans(lines [][]ui.Span, size int) [][]ui.Span {
	var chunks [][]ui.Span
	for first := 0; first < len(lines); first += size {
		last := min(first+size, len(lines))
		var spans []ui.Span
		for i := first; i < last; i++ {
			if i > first {
				spans = append(spans, ui.Span{Text: "\n"})
			}
			spans = append(spans, lines[i]...)
		}
		if len(spans) == 0 {
			spans = append(spans, ui.Span{Text: " "})
		}
		chunks = append(chunks, spans)
	}
	return chunks
}

// resolveCodeLanguage 依次采用适配器给出的语言、文件路径，最后只认 JSON。
// 与 Alma 一样不去猜其他语言：普通命令输出就是纯文本。
func resolveCodeLanguage(hint, target, text string) *syntax.Language {
	if name := strings.ToLower(strings.TrimSpace(hint)); name != "" && name != "text" && name != "plaintext" {
		if lang := syntax.LanguageNamed(name); lang != nil {
			return lang
		}
	}
	if target != "" {
		if lang := syntax.LanguageFor(path.Base(target)); lang != nil {
			return lang
		}
	}
	if len(text) <= 40000 {
		if trimmed := strings.TrimSpace(text); len(trimmed) >= 2 && (trimmed[0] == '{' && trimmed[len(trimmed)-1] == '}' || trimmed[0] == '[' && trimmed[len(trimmed)-1] == ']') && json.Valid([]byte(trimmed)) {
			return syntax.LanguageNamed("json")
		}
	}
	return nil
}
