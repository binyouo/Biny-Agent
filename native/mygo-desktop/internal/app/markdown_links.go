package app

import (
	"path"
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// singleFileLink 找出整段只有一个项目内文件链接的段落，用于显示文件卡片。
func singleFileLink(in []parser.Inline, root mediaRoot) (string, bool) {
	var link *parser.Inline
	count := 0
	for k := 0; k < len(in); k = in[k].Next {
		item := in[k]
		if item.Kind == parser.SoftBreak || item.Kind == parser.LineBreak || item.Kind == parser.Text && strings.TrimSpace(item.Text) == "" {
			continue
		}
		count++
		if item.Kind == parser.Link && !item.Pending {
			copy := item
			link = &copy
		}
	}
	if count != 1 || link == nil || link.Dest == "" {
		return "", false
	}
	return projectPath(root.resolve(link.Dest), root.project)
}

func (s *Store) chatFileCard(name string) {
	display := path.Base(name)
	dir := path.Dir(name)
	if dir == "." {
		dir = ""
	}
	location := appFileLocation(name)
	ui.ButtonBase().Label(display).Tooltip("在右侧预览 "+name).FocusRing(false).OnClick(func() { s.PreviewFile(name) }).Style(
		st.Width(st.Fill), st.Direction(st.Horizontal), st.Align(st.Center), st.Gap(10), st.Padding(8, 10), st.Radius(10),
		st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Soft), st.Hover(st.Background(kit.Hover)), kit.FocusRing,
	).Children(func() {
		kit.FileMarker(display)
		ui.Column().Style(kit.Grow, st.Gap(2), st.MinWidth(0)).Children(func() {
			ui.Row().Style(st.Align(st.Center), st.Gap(6), st.MinWidth(0)).Children(func() {
				ui.Text(display).Style(kit.Font(12), st.FontWeight(st.Medium), st.SingleLine(true), st.MinWidth(0))
				if location != "" {
					ui.Text(location).Style(kit.Font(10), st.Padding(1, 5), st.Radius(4), st.Background(kit.BorderSubtle), st.TextColor(kit.Tertiary), st.NoShrink(true))
				}
			})
			if dir != "" {
				ui.Text(dir).Style(kit.Font(11), st.TextColor(kit.Tertiary), st.SingleLine(true))
			}
		})
		kit.Icon("external", 14).Style(st.TextColor(kit.Tertiary))
	})
}

func appFileLocation(name string) string {
	normalized := strings.ReplaceAll(name, "\\", "/")
	if strings.HasPrefix(normalized, "/tmp/") || strings.HasPrefix(normalized, "/var/tmp/") ||
		strings.HasPrefix(normalized, "/var/folders/") || strings.HasPrefix(normalized, "/private/var/folders/") ||
		strings.Contains(normalized, "/AppData/Local/Temp/") {
		return "临时"
	}
	for _, marker := range []string{"/.config/", "/.biny/", "/Library/Application Support/", "/AppData/Roaming/"} {
		if strings.Contains(normalized, marker) {
			return "全局"
		}
	}
	if !strings.HasPrefix(normalized, "/") && !strings.HasPrefix(normalized, "../") && !(len(normalized) > 2 && normalized[1] == ':' && normalized[2] == '/') {
		return "项目"
	}
	return ""
}
