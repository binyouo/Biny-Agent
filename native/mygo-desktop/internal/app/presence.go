package app

import (
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/mascot"
)

const (
	// typingLinger 是停下打字后仍算「在听」的时间。
	typingLinger = 4 * time.Second
	// failureSeen 是看着主对话多久算看过没做成的结果。
	failureSeen = 6 * time.Second
)

// presence 是侧栏头像的状态：后台推来的情绪、疲劳和活动，加上界面才知道的「在听」。
type presence struct {
	state  *ui.Signal[mascot.State]
	typing *ui.Signal[bool]
	touch  func()
}

func (s *Store) listenPresence() {
	p := &s.presence
	p.state, p.typing = ui.NewSignal(mascot.State{}), ui.NewSignal(false)
	p.touch, _ = s.debounce(typingLinger, func() { p.typing.Set(false) })
	s.client.On("personalPresenceChanged", p.state.Set)
}

// loadPresence 读取当前状态，后台从这次读取起开始推送变化。读不到时头像保持平静，不打扰用户。
func (s *Store) loadPresence() {
	s.client.Invoke(func(state mascot.State, err error) {
		if err == nil {
			s.presence.state.Set(state)
		}
	}, "personalPresence")
}

// typedTo 记下用户正在给主对话写字。
func (s *Store) typedTo(ref desk.SessionRef) {
	if ref.SessionID == "" || ref != s.personalMain.Peek() {
		return
	}
	s.presence.typing.Set(true)
	s.presence.touch()
}

// mascotState 是头像要表现的状态。Biny 正忙时不为打字分心。
func (s *Store) mascotState() mascot.State {
	state := s.presence.state.Get()
	switch state.Act {
	case "", "idle", "music", "done", "fail":
		if s.presence.typing.Get() {
			state.Act = "listen"
		}
	}
	return state
}

// mountPresence 在用户看过没做成的结果后告诉后台收起。
func (s *Store) mountPresence() {
	c := ui.Current()
	active := c.WindowActive()
	ui.Watch(func() bool { return s.presence.state.Get().Act == "fail" && active.Get() && s.viewingMain() }, func(seeing, _ bool) {
		if seeing {
			ui.OnCleanup(c.After(failureSeen, func() { s.client.Invoke(func(any, error) {}, "personalPresenceSeen") }))
		}
	})
}
