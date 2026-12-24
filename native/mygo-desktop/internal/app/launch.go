package app

import (
	"path/filepath"
	"regexp"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

var launchProjectID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// Launch 处理启动参数，包括第二个实例转来的参数。dir 是那次启动的工作目录。
//
//   - --biny-workspace <目录> --biny-session <会话>：从终端接着看同一个会话。
//   - --biny-ref=<引用> --biny-project=<项目>：打开一条本地引用。
func (s *Store) Launch(args []string, dir string) {
	var root, session, ref, project string
	for i, arg := range args {
		next := ""
		if i+1 < len(args) {
			next = args[i+1]
		}
		switch {
		case arg == "--biny-workspace":
			root = next
		case arg == "--biny-session":
			session = next
		case strings.HasPrefix(arg, "--biny-ref="):
			ref = strings.TrimPrefix(arg, "--biny-ref=")
		case strings.HasPrefix(arg, "--biny-project="):
			project = strings.TrimPrefix(arg, "--biny-project=")
		}
	}
	if root != "" && session != "" && len(session) <= 240 {
		if !filepath.IsAbs(root) {
			root = filepath.Join(dir, root)
		}
		s.whenBooted(func() { s.openHandoff(filepath.Clean(root), session) })
	}
	if strings.HasPrefix(ref, "biny://") && launchProjectID.MatchString(project) {
		s.whenBooted(func() { s.openReferenceIn(project, ref) })
	}
}

// OpenURL 打开系统交来的 biny:// 链接。链接可能来自网页，只做定位和预填，不发送消息也不建立连接。
func (s *Store) OpenURL(target string) {
	s.whenBooted(func() { s.openBinyLink(target) })
}

// whenBooted 等工作区首次读取完成后执行。后台恢复窗口上次的会话之后，再切到要打开的内容。
func (s *Store) whenBooted(run func()) {
	if s.booted {
		run()
		return
	}
	s.launches = append(s.launches, run)
}

func (s *Store) finishBoot() {
	s.booted = true
	launches := s.launches
	s.launches = nil
	for _, run := range launches {
		run()
	}
}

func (s *Store) openHandoff(root, session string) {
	var opened struct{ Project desk.Project }
	s.call("session.handoff", params{"path": root, "sessionId": session}, &opened, func(err error) {
		if err != nil {
			s.warn("无法打开会话：" + err.Error())
			return
		}
		if _, known := s.catalog.project(opened.Project.ID); !known {
			s.catalog.putProject(opened.Project)
		}
		s.OpenSession(desk.SessionRef{ProjectID: opened.Project.ID, SessionID: session})
	})
}

func (s *Store) openReferenceIn(project, ref string) {
	if project == s.project.Peek() {
		s.openBinyLink(ref)
		return
	}
	s.selectProject(project, func() { s.openBinyLink(ref) }, nil)
}
