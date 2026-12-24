package app

import (
	"fmt"
	"path/filepath"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/syntax"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// diffHighlightBytes 以上的补丁只标增删，不做语法高亮，避免打开时卡顿。
const diffHighlightBytes = 200_000

// diffBlock 显示补丁。marks 是共享解析器给出的行类型，filename 在补丁没有文件头时决定语言。
func diffBlock(text, marks, filename string, maxHeight float32) ui.Element {
	size, lineHeight, height, box := codeDimensions(text, maxHeight)
	lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
	type line struct {
		index int
		mark  byte
		spans []ui.Span
	}
	items := make([]line, len(lines))
	spans := diffSpans(lines, marks, filename)
	for i, text := range lines {
		items[i] = line{i, diffMark(text, marks, i), spans[i]}
	}
	return ui.Column().Style(box, st.Height(height), st.Padding(8, 0)).Children(func() {
		ui.List(items, func(l line) int { return l.index }, func(l line, r ui.ListRow) {
			ui.Spans(l.spans).PreserveSpaces().Style(st.Font(kit.MonoFont), st.FontSize(size), st.Width(st.Fill), st.MinHeight(lineHeight), st.LineHeight(1.55), st.Padding(0, 12), diffLine(l.mark))
		}).EstimatedRowHeight(lineHeight).RowStyle(st.Of(st.Padding(0), st.Width(st.Fill), st.Align(st.Stretch))).Label("差异").Style(st.Grow(1))
	})
}

// diffSpans 逐行着色。增删前后的内容各自保持语法状态，删除的半截字符串不会影响后面的新增行。
func diffSpans(lines []string, marks, filename string) [][]ui.Span {
	size := 0
	for _, text := range lines {
		size += len(text)
	}
	language := func(name string) *syntax.Language {
		if size > diffHighlightBytes || name == "" {
			return nil
		}
		return syntax.LanguageFor(filepath.Base(name))
	}
	lang := language(filename)
	var before, after uint64
	var tokens []syntax.Token
	out := make([][]ui.Span, len(lines))
	for i, text := range lines {
		mark := diffMark(text, marks, i)
		header := mark == 'm' || marks == ""
		if name, ok := strings.CutPrefix(text, "+++ "); ok && header && strings.TrimSpace(name) != "/dev/null" {
			name, _, _ = strings.Cut(name, "\t")
			lang = language(strings.TrimSpace(name))
		} else if header && strings.HasPrefix(text, "diff --git ") {
			lang = language(text[strings.LastIndex(text, " ")+1:])
		}
		if mark == 'h' || mark == 'm' {
			before, after = 0, 0
		}
		text = strings.ReplaceAll(text, "\t", "    ")
		if lang == nil || lang.Tokenizer == nil || text == "" || !strings.ContainsRune(" +-", rune(text[0])) || mark == 'h' || mark == 'm' {
			out[i] = []ui.Span{{Text: text}}
			continue
		}
		body := text[1:]
		state := after
		if mark == 'd' {
			state = before
		}
		tokens, state = lang.Tokenizer.Tokenize(body, state, tokens[:0])
		if mark != 'd' {
			after = state
		}
		if mark != 'a' {
			before = state
		}
		out[i] = append([]ui.Span{{Text: text[:1]}}, tokenSpans(body, tokens, kit.Text)...)
	}
	return out
}

// 补丁正文可能恰好以 +++ 或 --- 开头，优先采用共享解析器给出的行类型。
func diffMark(text, marks string, index int) byte {
	if index < len(marks) {
		return marks[index]
	}
	switch {
	case strings.HasPrefix(text, "+") && !strings.HasPrefix(text, "+++"):
		return 'a'
	case strings.HasPrefix(text, "-") && !strings.HasPrefix(text, "---"):
		return 'd'
	case strings.HasPrefix(text, "@@"):
		return 'h'
	}
	return 'c'
}

func diffLine(mark byte) st.Attr {
	switch mark {
	case 'a':
		return st.Of(st.Background(kit.GreenBg), st.TextColor(kit.Green))
	case 'd':
		return st.Of(st.Background(kit.RedBg), st.TextColor(kit.Red))
	case 'h', 'm':
		return st.TextColor(kit.Tertiary)
	}
	return st.TextColor(kit.Text)
}

// diffContextLines 是默认在每处变更前后保留的行数。
const diffContextLines = 3

// compactDiff 只留变更附近的行，其余收成一行说明。marks 与返回的文本逐行对应，没有可收起的内容时 trimmed 为假。
func compactDiff(text string) (near, marks string, trimmed bool) {
	lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
	all := make([]byte, len(lines))
	keep := make([]bool, len(lines))
	body := false
	for i, line := range lines {
		if strings.HasPrefix(line, "diff --git ") || strings.HasPrefix(line, "--- ") && i+1 < len(lines) && strings.HasPrefix(lines[i+1], "+++ ") {
			body = false
		}
		switch {
		case strings.HasPrefix(line, "@@"):
			body, all[i] = true, 'h'
		case !body && (strings.HasPrefix(line, "diff --git ") || strings.HasPrefix(line, "index ") || strings.HasPrefix(line, "--- ") || strings.HasPrefix(line, "+++ ")):
			all[i] = 'm'
		case strings.HasPrefix(line, "+"):
			all[i] = 'a'
		case strings.HasPrefix(line, "-"):
			all[i] = 'd'
		default:
			all[i] = 'c'
			continue
		}
		keep[i] = true
	}
	for i, mark := range all {
		if mark == 'a' || mark == 'd' {
			for j := max(0, i-diffContextLines); j < min(len(lines), i+diffContextLines+1); j++ {
				keep[j] = true
			}
		}
	}
	var out []string
	var shown []byte
	for i := 0; i < len(lines); {
		if keep[i] {
			out, shown = append(out, lines[i]), append(shown, all[i])
			i++
			continue
		}
		start := i
		for i < len(lines) && !keep[i] {
			i++
		}
		if i-start == 1 { // 一行说明并不比原文短。
			out, shown = append(out, lines[start]), append(shown, all[start])
			continue
		}
		out, shown = append(out, fmt.Sprintf("⋯ %d 行未变更", i-start)), append(shown, 'h')
		trimmed = true
	}
	return strings.Join(out, "\n"), string(shown), trimmed
}
