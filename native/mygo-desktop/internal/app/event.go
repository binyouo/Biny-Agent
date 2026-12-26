package app

import (
	"encoding/json"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// Event 是适配器的一条推送，各窗口共用同一份，收到后只读不改。
type Event struct {
	Type      string          `json:"type"`
	ProjectID string          `json:"projectId"`
	SessionID string          `json:"sessionId"`
	ID        string          `json:"id"`
	Action    string          `json:"action"`
	Params    json.RawMessage `json:"params"`
	Method    string          `json:"method"`
	Payload   json.RawMessage `json:"payload"`
	Window    string          `json:"window"`

	body     json.RawMessage
	timeline *TimelineFrame
	state    *SessionState
}

// DecodeEvent 在读取线程上解开推送。长会话的一份快照有几 MB，放到界面线程上解会卡住滚动和拖动。
// 读不懂的推送返回空的 Event，各窗口会忽略它。
func DecodeEvent(body json.RawMessage) Event {
	event := Event{body: body}
	if json.Unmarshal(body, &event) != nil {
		return Event{}
	}
	var err error
	switch event.Type {
	case "timeline":
		event.timeline = &TimelineFrame{}
		err = json.Unmarshal(body, event.timeline)
	case "session":
		event.state = &SessionState{}
		err = json.Unmarshal(body, event.state)
	}
	if err != nil {
		return Event{}
	}
	return event
}

func (e Event) ref() desk.SessionRef {
	return desk.SessionRef{ProjectID: e.ProjectID, SessionID: e.SessionID}
}
