package app

import (
	"strings"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// stopSpeech 结束当前朗读，不等待系统语音进程退出。
func (s *Store) stopSpeech() {
	s.speechGeneration++
	if s.speechStop != nil {
		stop := s.speechStop
		s.speechStop = nil
		stop()
	}
	if s.speakingKey.Peek() != "" {
		s.speakingKey.Set("")
	}
}

// toggleSpeech 朗读一条回复；再次点击同一条会停止，切换消息时先停掉旧的。
func (s *Store) toggleSpeech(key, text string) {
	if s.speakingKey.Peek() == key {
		s.stopSpeech()
		return
	}
	s.stopSpeech()
	text = strings.TrimSpace(text)
	if s.platform.Speak == nil || text == "" {
		return
	}
	s.speakingKey.Set(key)
	generation := s.speechGeneration
	finish := func() {
		s.post(func() {
			if s.speechGeneration == generation {
				s.speechStop = nil
				s.speakingKey.Set("")
			}
		})
	}
	stop := s.platform.Speak(text, finish)
	if s.speechGeneration != generation || s.speakingKey.Peek() != key {
		if stop != nil {
			stop()
		}
		return
	}
	s.speechStop = stop
}

// speakButton 在回复操作里提供系统朗读入口。
func (v *timelineView) speakButton(row *Row) {
	s := v.s
	if s.platform.Speak == nil {
		return
	}
	speaking := func() bool { return s.speakingKey.Get() == row.Key }
	label := func() string {
		if speaking() {
			return "停止朗读"
		}
		return "朗读回复"
	}
	ui.Show(func() bool { return strings.TrimSpace(s.turnText(row.data.Peek().Turn)) != "" }, func() {
		ui.ButtonBase().Label(label).Tooltip(label).Checked(speaking).FocusRing(false).OnClick(func() {
			s.toggleSpeech(row.Key, s.turnText(row.data.Peek().Turn))
		}).Style(
			st.Size(28), st.NoShrink(true), st.Radius(8), st.Align(st.Center), st.Justify(st.Center), st.TextColor(kit.Tertiary),
			st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), st.Pressed(st.Scale(0.94)),
			st.When(speaking, st.TextColor(kit.Accent), st.Background(kit.AccentSoft)), kit.FocusRing, kit.Interactive(kit.Quick),
		).Children(func() {
			ui.Show(speaking, func() { kit.Icon("volume-off", 15) }, func() { kit.Icon("volume", 15) })
		})
	})
}
