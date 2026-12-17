package app

import (
	"net/url"
	"regexp"
	"strings"

	"github.com/egoist/mygo/ui"
)

var lineSuffix = regexp.MustCompile(`(?::\d+(?:-\d+)?(?::\d+)?|#L\d+(?:-L?\d+)?)$`)

// openLink 处理回复里的链接：网页交给浏览器，项目文件在检查器里打开，其余协议一律忽略。
func (s *Store) openLink(target string) {
	if s.browserLinks && s.project.Peek() != "" && browserLink(target) {
		s.panels.OpenBrowser(target)
		return
	}
	if isWebLink(target) {
		s.platform.OpenURL(target)
		return
	}
	if path, ok := projectPath(target, s.workspace.Peek().Project.Path); ok {
		s.PreviewFile(path)
		return
	}
	s.warn("这个链接不能在 Beta 中打开：" + target)
}

func (s *Store) linkMenu(m *ui.Menu, target string) {
	if browserLink(target) && s.project.Peek() != "" {
		m.Item("在系统浏览器中打开").OnClick(func() { s.platform.OpenURL(target) })
		m.Item("在项目浏览器中打开").OnClick(func() { s.panels.OpenBrowser(target) })
	}
	m.Item("复制链接").OnClick(func() { ui.Current().WriteClipboard(target) })
	if path, ok := projectPath(target, s.workspace.Peek().Project.Path); ok && !isWebLink(target) {
		m.Item("在 Finder 中显示").OnClick(func() { s.platform.RevealPath(s.workspace.Peek().Project.Path + "/" + path) })
	}
	m.Separator()
	m.EditItems()
}

func isWebLink(target string) bool {
	parsed, err := url.Parse(target)
	return err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https" || parsed.Scheme == "mailto")
}

// projectPath 把文件引用换成项目内相对路径。带协议、绝对且在项目外、或含 .. 的一律拒绝。
func projectPath(target, root string) (string, bool) {
	path := lineSuffix.ReplaceAllString(strings.TrimPrefix(target, "file://"), "")
	if decoded, err := url.PathUnescape(path); err == nil {
		path = decoded
	}
	if rest, ok := strings.CutPrefix(path, root+"/"); ok && root != "" {
		path = rest
	}
	path = strings.TrimPrefix(path, "./")
	if path == "" || strings.HasPrefix(path, "/") || strings.HasPrefix(path, "~") || strings.HasPrefix(path, "#") || strings.Contains(path, "://") {
		return "", false
	}
	for _, part := range strings.Split(path, "/") {
		if part == ".." {
			return "", false
		}
	}
	if scheme, _, found := strings.Cut(path, ":"); found && !strings.Contains(scheme, "/") && !strings.Contains(scheme, ".") {
		return "", false
	}
	return path, true
}

func browserLink(target string) bool {
	u, err := url.Parse(target)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil
}
