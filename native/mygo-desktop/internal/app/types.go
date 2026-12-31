// Package app 是 Biny 的 MyGo 原生界面。运行事实来自适配器，这里只保存选择、草稿和展开状态。
package app

import (
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// 以下结构对应适配器推送与返回的 JSON，字段含义见 src/desktop/bridge。

// Bootstrap 是桌面启动数据，加上适配器保存的草稿。
type Bootstrap struct {
	desk.Bootstrap
	Drafts map[string]Draft `json:"drafts"`
}

type Attachment struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	MimeType string `json:"mimeType"`
	Size     int64  `json:"size"`
}

type Draft struct {
	Text        string       `json:"text"`
	Attachments []Attachment `json:"attachments"`
}

type QueuedMessage struct {
	MessageID   string `json:"messageId"`
	Text        string `json:"text"`
	Attachments int    `json:"attachments"`
}

type Recovery struct {
	CanContinue bool   `json:"canContinue"`
	Message     string `json:"message"`
	Paused      bool   `json:"paused"`
}

type Reaction struct{ Emoji, By string }

// MessageMemories 是一条回复之后新增和删除的长期记忆。
type MessageMemories struct {
	Created []string `json:"created"`
	Deleted []string `json:"deleted"`
}

type SessionState struct {
	Changes        []ChangedFile              `json:"changes"`
	Memories       map[string]MessageMemories `json:"memories,omitempty"`
	Reactions      map[string][]Reaction      `json:"reactions,omitempty"`
	ProjectID      string                     `json:"projectId"`
	SessionID      string                     `json:"sessionId"`
	View           int                        `json:"view"`
	Title          string                     `json:"title"`
	Busy           bool                       `json:"busy"`
	Rewriting      bool                       `json:"rewriting"`
	RunID          string                     `json:"runId"`
	RunStatus      string                     `json:"runStatus"`
	Compacting     bool                       `json:"compacting"`
	Queued         []QueuedMessage            `json:"queued"`
	Processes      []Process                  `json:"processes"`
	PermissionMode string                     `json:"permissionMode"`
	// Resources 是工具和技能的加载情况，ResourceRevision 变化时需要重读目录。
	Resources        string         `json:"resources"`
	ResourceRevision int            `json:"resourceRevision"`
	Model            string         `json:"model"`
	ExternalAgent    bool           `json:"externalAgent"`
	Usage            *Usage         `json:"usage"`
	Recovery         *Recovery      `json:"recovery"`
	Limits           *SessionLimits `json:"limits,omitempty"`
	// Conflict 是正在别处写入这个会话的进程，RuntimeError 是后台没能加载它的原因。
	Conflict     *WriterConflict    `json:"conflict"`
	RuntimeError *desk.RuntimeError `json:"runtimeError"`
	// Checkout 是独立工作树会话的代码目录，在项目目录里执行时为空。
	Checkout string `json:"checkout"`
}

// WriterConflict 说明会话正由哪个进程写入或执行。
type WriterConflict struct {
	SessionID    string `json:"sessionId"`
	OwnerSurface string `json:"ownerSurface"`
	OwnerPID     int    `json:"ownerPid"`
	ConflictKind string `json:"conflictKind"`
	RunID        string `json:"runId"`
}

// SessionLimits 是一个会话接近本地上限时的用量摘要。
type SessionLimits struct {
	NearSizeLimit bool  `json:"nearSizeLimit"`
	SizeBytes     int64 `json:"sizeBytes"`
	EventCount    int   `json:"eventCount"`
	MaxSizeBytes  int64 `json:"maxSizeBytes"`
	MaxEvents     int   `json:"maxEvents"`
}

// Process 是会话启动的一个后台进程。
type Process struct {
	ID          string     `json:"processId"`
	Command     string     `json:"command"`
	Description string     `json:"description"`
	State       string     `json:"state"`
	StartedAt   time.Time  `json:"startedAt"`
	ExitedAt    *time.Time `json:"exitedAt"`
	ExitCode    *int       `json:"exitCode"`
	Signal      string     `json:"signal"`
	URL         string     `json:"url"`
	Readiness   *struct {
		Status string `json:"status"`
	} `json:"readiness"`
}

// Usage 是上下文占用，文字都已由适配器按显示要求格式化。
type Usage struct {
	Percent         float64 `json:"percent"`
	FillPercent     float32 `json:"fillPercent"`
	Used            string  `json:"used"`
	Max             string  `json:"max"`
	CompactUsed     string  `json:"compactUsed"`
	CompactMax      string  `json:"compactMax"`
	CapacityUnknown bool    `json:"contextWindowIsFallback"`
	Estimated       bool    `json:"estimated"`
	CacheHitRate    string  `json:"cacheHitRate"`
	Categories      []struct {
		ID      string  `json:"id"`
		Label   string  `json:"label"`
		Percent string  `json:"percent"`
		Width   float32 `json:"width"`
	} `json:"categories"`
}

type ActivityHeader struct {
	SummaryAnchor string
	SummaryReady  bool
	Title, Detail string
	Live, Waiting bool
	Thinking      int
	StartedAt     int64
}

type ActivityImages struct {
	ID, Caption string
	Count       int
}

type ActivityItem struct {
	Truncated bool
	Icon      string `json:"icon"`
	ID        string `json:"id"`
	Type      string `json:"type"`
	Verb      string `json:"verb"`
	Object    string `json:"object"`
	Status    string `json:"status"`
	Running   bool   `json:"running"`
	Nested    bool   `json:"nested"`
	Plus      int    `json:"plus"`
	Minus     int    `json:"minus"`
	Duration  string `json:"duration"`
	Time      string `json:"time"`
	Revision  string `json:"revision"`
}

type Permission struct {
	// Item 是请求授权的那一步，卡片画在它下面。
	Item           string `json:"-"`
	Preview        string `json:"preview"`
	Critical       bool   `json:"critical"`
	RequestID      string `json:"requestId"`
	Tool           string `json:"tool"`
	Title          string `json:"title"`
	Details        string `json:"details"`
	Reason         string `json:"reason"`
	Command        string `json:"command"`
	Path           string `json:"path"`
	Diff           string `json:"diff"`
	RiskLevel      string `json:"riskLevel"`
	RequireFullYes bool   `json:"requireFullYes"`
	CanRemember    bool   `json:"canRemember"`
	RememberScope  string `json:"rememberScope"`
	Resolved       bool   `json:"resolved"`
	Approved       bool   `json:"approved"`
	Action         string `json:"action"`
	Message        string `json:"message"`
}

type QuestionOption struct {
	Label       string `json:"label"`
	Description string `json:"description"`
}

type QuestionItem struct {
	ID          string           `json:"id"`
	Question    string           `json:"question"`
	Options     []QuestionOption `json:"options"`
	MultiSelect bool             `json:"multiSelect"`
}

type Answer struct {
	ID       string   `json:"id"`
	Selected []string `json:"selected"`
	Text     string   `json:"text,omitempty"`
}

type Question struct {
	RunID      string         `json:"runId"`
	ToolCallID string         `json:"toolCallId"`
	State      string         `json:"state"`
	Questions  []QuestionItem `json:"questions"`
	Answers    []Answer       `json:"answers"`
	Error      string         `json:"error"`
}

type ChangedFile struct {
	SourcePath, Revision  string
	ChangeCount, Add, Del int
	Description           string `json:"description"`
	Path                  string `json:"path"`
	Operation             string `json:"operation"`
	Status                string `json:"status"`
}

type MessageVersion struct{ Index, Count int }

type TurnFinish struct {
	Reason string `json:"reason"`
	Tone   string `json:"tone"`
}

type TurnUsageItem struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

// PersonalNote 与 timelineRows.ts 的 BridgePersonalNote 对应。
type PersonalNote struct {
	Why, Topic string
	Replies    []string
}

type RowData struct {
	ReplyTo                         string `json:"-"`
	Header                          ActivityHeader
	Images                          []ActivityImages
	Widgets                         []string
	WidgetStates                    []ActivityItem
	RetryID                         string          `json:"-"`
	Version                         *MessageVersion `json:"version,omitempty"`
	TurnTools                       []string        `json:"-"`
	TurnSkills                      []string        `json:"-"`
	TurnFinish                      *TurnFinish     `json:"-"`
	TurnMemory                      string          `json:"-"`
	UsedMemories                    []string        `json:"-"`
	TurnUsage                       []TurnUsageItem `json:"-"`
	Approvals                       []Permission    `json:"-"`
	Suppressed, CanContinue, Inline bool
	Orb                             string         `json:"-"`
	Following                       bool           `json:"-"`
	Key                             string         `json:"key"`
	Kind                            string         `json:"kind"`
	Turn                            string         `json:"turn"`
	Text                            string         `json:"text"`
	Time                            string         `json:"time"`
	Tip                             string         `json:"tip"`
	Source                          string         `json:"source"`
	SourceID                        string         `json:"sourceId"`
	Notice                          bool           `json:"-"`
	MessageID                       string         `json:"messageId"`
	Attachments                     []Attachment   `json:"attachments"`
	Delivery                        string         `json:"delivery"`
	Done                            bool           `json:"done"`
	Live                            bool           `json:"live"`
	Items                           []ActivityItem `json:"items"`
	Permission                      *Permission    `json:"permission"`
	Question                        *Question      `json:"question"`
	Tone                            string         `json:"tone"`
	Title                           string         `json:"title"`
	Model                           string         `json:"model"`
	Duration                        string         `json:"duration"`
	Tokens                          string         `json:"tokens"`
	Files                           []ChangedFile  `json:"files"`
	CanRetry                        bool           `json:"canRetry"`
	// Settings 表示要改模型设置才能解决这次失败。
	Settings bool `json:"settings"`
	// Pending 标记只在本地显示、尚未收到回执的用户消息。
	Pending bool `json:"-"`
	// TaskID、TaskRunID、TaskStatus 是子代理任务行的标识，用于打开执行记录。
	TaskLabel, TaskColor, TaskRecorded, TaskFailure string
	TaskDeferred                                    bool
	TaskID                                          string `json:"-"`
	TaskRunID                                       string `json:"-"`
	TaskName                                        string `json:"-"`
	TaskStatus                                      string `json:"-"`
	// WorkID 和 Title 标识项目对话里派出的一件事，进展从 projectWork 读取。
	WorkID string `json:"-"`
	// WorkFollowUp 表示补充给已有的那件事，只显示一行去向，不再出一张卡片。
	WorkFollowUp bool `json:"-"`
	// Note 是主动说的话下面的快捷回应和原因。
	Note *PersonalNote `json:"note,omitempty"`
}

type TimelineFrame struct {
	Hidden     int       `json:"hidden"`
	Stored     bool      `json:"stored"`
	ProjectID  string    `json:"projectId"`
	SessionID  string    `json:"sessionId"`
	View       int       `json:"view"`
	Seq        int       `json:"seq"`
	Reset      bool      `json:"reset"`
	HasEarlier bool      `json:"hasEarlier"`
	Rows       []RowData `json:"rows"`
	Append     []struct {
		Key  string `json:"key"`
		Text string `json:"text"`
	} `json:"append"`
	Order []string `json:"order"`
}

type detailDiff struct {
	Files                []string
	Additions, Deletions int
	Marks                string
}

type DetailSection struct {
	Diff                    *detailDiff   `json:"diff,omitempty"`
	Script                  *scriptResult `json:"script,omitempty"`
	Scalar                  bool          `json:"scalar,omitempty"`
	Target, Status, Command string
	Query                   string `json:"query,omitempty"`
	Language                string `json:"language,omitempty"`
	Title                   string `json:"title"`
	Kind                    string `json:"kind"`
	Text                    string `json:"text"`
	Truncated               bool   `json:"truncated"`
	// Running 表示命令还在执行，输出会继续增加。
	Running bool `json:"running,omitempty"`
}

type ItemDetail struct {
	ID       string          `json:"id"`
	Error    string          `json:"error"`
	Sections []DetailSection `json:"sections"`
}

type Receipt struct {
	SessionID string `json:"sessionId"`
	RunID     string `json:"runId"`
	MessageID string `json:"messageId"`
}
