package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

var lineSuffix = regexp.MustCompile(`(?::\d+(?:-\d+)?(?::\d+)?|#L\d+(?:-L?\d+)?)$`)

// openLink 处理回复里的链接：网页交给浏览器，项目文件在检查器里打开，本地引用和应用深链接转到对应入口。
func (s *Store) openLink(target string) {
	if s.remote && !isWebLink(target) {
		// 路径和本地引用指的都是那台电脑上的内容，不能拿到本机来打开。
		s.warn(remoteUnsupported)
		return
	}
	if strings.HasPrefix(target, "biny://") {
		s.openBinyLink(target)
		return
	}
	// 按住 Cmd（Windows 上是 Ctrl）单击时改用系统浏览器。
	if s.browserLinks && s.project.Peek() != "" && browserLink(target) && ui.Current().Modifiers()&ui.Cmd == 0 {
		s.inspect(func(p *panels.Panels) { p.OpenBrowser(target) })
		return
	}
	if isWebLink(target) {
		s.platform.OpenURL(target)
		return
	}
	if path, ok := s.localPath(target); ok {
		s.PreviewFile(path)
		return
	}
	s.warn("这个链接不能在 Beta 中打开：" + target)
}

var deepReferenceKinds = map[string]bool{
	"date": true, "project": true, "file": true, "thread": true, "memory": true, "snippet": true,
	"scratch": true, "skill": true, "agent": true, "mcp": true, "model": true, "provider": true, "tool": true,
	"tool-call": true, "task": true, "cron": true, "plan": true,
}

func (s *Store) openBinyLink(target string) {
	if q := s.quick; q != nil {
		q.inMain(func() { q.main.openBinyLink(target) })
		return
	}
	s.referenceRequest++
	request, nav := s.referenceRequest, s.nav
	parsed, err := url.Parse(target)
	if err != nil || parsed.Scheme != "biny" || parsed.Host == "" {
		s.warn("这个链接不能在 Beta 中打开：" + target)
		return
	}
	switch parsed.Host {
	case "settings":
		s.OpenSettings("")
		return
	case "compose":
		text := strings.TrimSpace(parsed.Query().Get("text"))
		if text == "" {
			s.warn("链接缺少要发送的文字")
			return
		}
		s.currentComposer().AppendText(text)
		s.FocusInput()
		return
	case "session":
		id := strings.TrimSpace(parsed.Query().Get("s"))
		if id == "" {
			s.warn("链接缺少会话 ID")
			return
		}
		for _, session := range s.catalog.sessions.Get() {
			if session.ID == id {
				project := firstOf(session.ProjectID, s.project.Peek())
				s.OpenSession(desk.SessionRef{ProjectID: project, SessionID: id})
				return
			}
		}
		// 侧栏只读到最近的一页，更早的会话到各项目里找，从当前项目找起。
		projects := []string{s.project.Peek()}
		for _, project := range s.catalog.projects.Peek() {
			if project.ID != projects[0] {
				projects = append(projects, project.ID)
			}
		}
		s.findSession(id, slices.DeleteFunc(projects, func(id string) bool { return id == "" }), func() bool { return request == s.referenceRequest && nav == s.nav })
		return
	case "connect":
		s.OpenSettings("远程访问")
		s.settings.PrefillRemoteLink(target)
		return
	}
	if !deepReferenceKinds[parsed.Host] {
		s.warn("这个链接不能在 Beta 中打开：" + target)
		return
	}
	project := s.project.Peek()
	if project == "" {
		s.warn("请先打开项目再查看引用。")
		return
	}
	current := func() bool { return request == s.referenceRequest && nav == s.nav && project == s.project.Peek() }
	var file *panels.Reservation
	if parsed.Host == "file" {
		file = s.panels.Reserve(project, s.session.Peek(), current)
	}
	args := s.fileArgs(project, target)
	s.client.Invoke(func(ref panels.Reference, callErr error) {
		s.noteReference(fmt.Sprint(args), callErr)
		if file != nil {
			if !file.Current() {
				file.Cancel()
				return
			}
			if callErr == nil && ref.Kind == "file" && ref.Label != "" {
				file.Open(ref.Label)
				return
			}
			file.Cancel()
		}
		if !current() {
			return
		}
		if callErr != nil {
			if missingTarget(callErr) {
				s.warn("引用已失效：" + target)
			} else {
				s.warn("暂时打不开这个引用：" + callErr.Error())
			}
			return
		}
		if ref.ProjectID == "" {
			ref.ProjectID = project
		}
		if ref.URI == "" {
			ref.URI = target
		}
		if ref.Label == "" {
			ref.Label = target
		}
		s.openResolvedReference(ref)
	}, "referenceResolve", args...)
}

// findSession 依次到各项目里找会话，找到就打开。
func (s *Store) findSession(id string, projects []string, current func() bool) {
	if len(projects) == 0 {
		s.warn("找不到对应的会话：" + id)
		return
	}
	s.client.Invoke(func(_ json.RawMessage, err error) {
		if !current() {
			return
		}
		if err == nil {
			s.OpenSession(desk.SessionRef{ProjectID: projects[0], SessionID: id})
			return
		}
		if !missingTarget(err) {
			s.warn("暂时打不开这个会话：" + err.Error())
			return
		}
		s.findSession(id, projects[1:], current)
	}, "referenceResolve", projects[0], "biny://thread/"+url.PathEscape(id))
}

// missingTarget 报告引用的目标是否已经不在了。后台没有答复、正在恢复等暂时的原因不算。
func missingTarget(err error) bool {
	var failure *bridge.Error
	return errors.As(err, &failure) && failure.Code == "not_found"
}

// deadReference 报告回复里的本地引用是否已经找不到目标。引用显示出来时才核对，每条只查一次，点开时再以最新结果为准。
func (s *Store) deadReference(target string) bool {
	project := s.project.Peek()
	if s.remote || project == "" || !strings.HasPrefix(target, "biny://") {
		return false
	}
	if parsed, err := url.Parse(target); err != nil || !deepReferenceKinds[parsed.Host] {
		return false
	}
	args := s.fileArgs(project, target)
	key := fmt.Sprint(args)
	if !s.checkedReferences[key] {
		s.checkedReferences[key] = true
		s.client.Invoke(func(_ json.RawMessage, err error) { s.noteReference(key, err) }, "referenceResolve", args...)
	}
	return s.deadReferences.Has(key)
}

// noteReference 记下一次核对的结果，key 是核对时的参数。暂时查不到的不算失效，下次显示再查。
func (s *Store) noteReference(key string, err error) {
	switch {
	case err == nil:
		s.deadReferences.Delete(key)
	case missingTarget(err):
		s.deadReferences.Add(key)
	default:
		delete(s.checkedReferences, key)
	}
}

func (s *Store) linkMenu(m *ui.Menu, target string) {
	if browserLink(target) && s.project.Peek() != "" && !s.remote {
		m.Item("在系统浏览器中打开").OnClick(func() { s.platform.OpenURL(target) })
		m.Item("在项目浏览器中打开").OnClick(func() { s.inspect(func(p *panels.Panels) { p.OpenBrowser(target) }) })
	}
	m.Item("复制链接").OnClick(func() { ui.Current().WriteClipboard(target) })
	if path, ok := s.localPath(target); ok && !isWebLink(target) && !s.remote {
		m.Item(kit.RevealLabel()).OnClick(func() { s.platform.RevealPath(s.root() + "/" + path) })
	}
	m.Separator()
	m.EditItems()
}

func isWebLink(target string) bool {
	parsed, err := url.Parse(target)
	return err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https" || parsed.Scheme == "mailto")
}

var windowsPath = regexp.MustCompile(`^[A-Za-z]:[\\/]`)

// projectPath 把文件引用换成项目内相对路径。带协议、绝对且在项目外、或含 .. 的一律拒绝。
func projectPath(target, root string) (string, bool) {
	path := lineSuffix.ReplaceAllString(strings.TrimPrefix(target, "file://"), "")
	if decoded, err := url.PathUnescape(path); err == nil {
		path = decoded
	}
	if windowsPath.MatchString(root) {
		// 盘符路径不区分大小写，回复里两种分隔符都会出现，file:// 地址还会多一个开头的斜杠。
		path, root = strings.ReplaceAll(path, `\`, "/"), strings.ReplaceAll(root, `\`, "/")
		if rest := strings.TrimPrefix(path, "/"); windowsPath.MatchString(rest) {
			path = rest
		}
		if len(path) > len(root) && strings.EqualFold(path[:len(root)+1], root+"/") {
			path = path[len(root)+1:]
		}
	} else if rest, ok := strings.CutPrefix(path, root+"/"); ok && root != "" {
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

func (s *Store) openResolvedReference(ref panels.Reference) {
	switch ref.Kind {
	case "message", "snippet", "thread":
		if ref.ThreadID != "" {
			s.openSource(ref.ProjectID, ref.ThreadID, ref.MessageID)
			return
		}
	case "date":
		s.dialogs.date.Set(reference{ProjectID: ref.ProjectID, URI: ref.URI, Label: ref.Label, Kind: "date"})
		return
	case "file":
		s.PreviewFile(ref.Label)
		return
	case "project":
		s.SelectProject(ref.ProjectID)
		return
	case "skill", "mcp", "model", "provider", "memory":
		s.OpenSettings(map[string]string{"skill": "技能", "mcp": "MCP 服务器", "model": "模型", "provider": "模型", "memory": "记忆"}[ref.Kind])
		return
	}
	s.inspect(func(p *panels.Panels) { p.PreviewReference(ref) })
}

// 回复可能由多个正文块组成。较早的记录只在操作栏或版本行保存回复 ID。
func sourceRow(rows []*Row, message string) *Row {
	if message == "" {
		return nil
	}
	var turn string
	for _, row := range rows {
		data := row.data.Get()
		if data.MessageID != message {
			continue
		}
		switch row.Kind {
		case "assistant", "user":
			return row
		case "actions", "footer", "versions":
			turn = data.Turn
		}
	}
	if turn != "" {
		for _, row := range rows {
			if row.Kind == "assistant" && row.data.Get().Turn == turn {
				return row
			}
		}
	}
	return nil
}

// 每次点击都产生新的定位。即使消息相同，上一次的定时器也不能清除这次高亮。
type sourceLocation struct {
	message string
	nav     int
}

func (s *Store) openSource(project, session, message string) {
	target := desk.SessionRef{ProjectID: project, SessionID: session}
	s.OpenSession(target)
	if message == "" {
		return
	}
	focus := func() {
		location := sourceLocation{message, s.nav}
		s.referenceTarget.Set(location)
		if sourceRow(s.rows.Peek(), message) != nil {
			return
		}
		if !s.hasEarlier.Peek() {
			s.referenceTarget.Set(sourceLocation{})
			s.warn("未在当前会话找到原消息。")
			return
		}
		in := s.target()
		in["target"] = message
		s.call("session.earlier", in, nil, func(err error) {
			if s.nav != location.nav || s.referenceTarget.Peek() != location {
				return
			}
			if err != nil {
				s.referenceTarget.Set(sourceLocation{})
				s.fail(err)
			} else if sourceRow(s.rows.Peek(), message) == nil {
				s.referenceTarget.Set(sourceLocation{})
				s.warn("未在当前会话找到原消息。")
			}
		})
	}
	if s.going != nil {
		s.going.afterOpen = focus
	} else {
		focus()
	}
}
