package kit

import (
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// FileMark 是文件名前的类型标记。
type FileMark struct{ Label, Tone string }

// fileMarks 按扩展名分组，每组第一项是标记文字和配色。
var fileMarks = func() map[string]FileMark {
	marks := map[string]FileMark{}
	for _, group := range []struct{ label, tone, extensions string }{
		{"SH", "shell", "bash sh zsh"}, {"IMG", "image", "bmp jpeg jpg png webp"}, {"GIF", "image", "gif"}, {"MOV", "image", "mov"}, {"MP3", "image", "mp3"}, {"MP4", "image", "mp4"},
		{"C", "systems", "c"}, {"C+", "systems", "cc cpp"}, {"GO", "systems", "go"}, {"H", "systems", "h"}, {"H+", "systems", "hpp"}, {"JV", "systems", "java"}, {"RS", "systems", "rs"},
		{"CSS", "style", "css less sass scss"}, {"CSV", "data", "csv"}, {"TSV", "data", "tsv"}, {"DB", "data", "db sqlite"},
		{"DOC", "document", "doc docx"}, {"PDF", "document", "pdf"}, {"PPT", "document", "ppt pptx"}, {"XLS", "document", "xls xlsx"},
		{"<>", "markup", "htm html"}, {"SVG", "markup", "svg"}, {"VUE", "markup", "vue"}, {"XML", "markup", "xml"}, {"INI", "config", "ini"}, {"TOM", "config", "toml"},
		{"JS", "javascript", "js mjs"}, {"JSX", "javascript", "jsx"}, {"{}", "json", "json jsonc"}, {"LOG", "text", "log"}, {"TXT", "text", "txt"}, {"MD", "markdown", "md"}, {"MDX", "markdown", "mdx"},
		{"PY", "python", "py"}, {"TS", "typescript", "ts"}, {"TSX", "typescript", "tsx"}, {"YML", "yaml", "yaml yml"},
	} {
		for _, extension := range strings.Fields(group.extensions) {
			marks[extension] = FileMark{group.label, group.tone}
		}
	}
	return marks
}()

func FileMarkOf(name string) FileMark {
	name = strings.ToLower(name)
	switch {
	case name == ".gitignore", name == ".gitattributes", name == ".gitmodules":
		return FileMark{"◆", "git"}
	case name == ".env", strings.HasPrefix(name, ".env."):
		return FileMark{"ENV", "config"}
	case name == "dockerfile":
		return FileMark{"DK", "container"}
	case name == "makefile":
		return FileMark{"MK", "config"}
	case name == "license":
		return FileMark{"TXT", "text"}
	}
	dot := strings.LastIndex(name, ".")
	if dot <= 0 || dot == len(name)-1 {
		return FileMark{"FILE", "file"}
	}
	if mark, ok := fileMarks[name[dot+1:]]; ok {
		return mark
	}
	extension := []rune(name[dot+1:])
	return FileMark{strings.ToUpper(string(extension[:min(3, len(extension))])), "file"}
}

// Color 是标记文字的颜色，TypeScript 和 JavaScript 另有底色。
func (m FileMark) Color() st.Color {
	switch m.Tone {
	case "markdown", "shell":
		return Green
	case "json", "container", "markup":
		return Amber
	case "yaml", "document", "style":
		return Red
	case "git":
		return FileGit
	case "python", "data":
		return Info
	case "systems", "image":
		return FilePurple
	case "typescript":
		return pair("#ffffff", "#171717")
	case "javascript":
		return pair("#ffffff", "#332b05")
	}
	return Tertiary
}

// FileMarker 按扩展名显示一个小标记，宽 16、高 17。
func FileMarker(name string) ui.Element {
	mark := FileMarkOf(name)
	size, spacing := float32(8), float32(-0.35)
	style := []st.Attr{st.FontSize(8)}
	switch {
	case len([]rune(mark.Label)) > 2:
		size, spacing = 6.5, -0.65
		style = []st.Attr{Font(size)}
	case mark.Tone == "json", mark.Tone == "git":
		size = 11
		style = []st.Attr{Font(size)}
	}
	box := ui.Row().Style(st.Width(16), st.Height(17), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(4), st.TextColor(mark.Color())).AccessHidden(true)
	switch mark.Tone {
	case "typescript":
		box.Style(st.Background(FileTypeScript))
	case "javascript":
		box.Style(st.Background(FileJavaScript))
	}
	return box.Children(func() {
		ui.Text(mark.Label).Style(st.Font(MonoFont), st.FontWeight(st.Semibold), st.LineHeight(1), st.LetterSpacing(spacing), st.NoWrap(true), st.Of(style...))
	})
}
