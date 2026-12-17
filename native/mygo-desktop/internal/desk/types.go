package desk

import (
	"encoding/json"
	"slices"
)

// 以下结构对应 src/desktop/protocol.ts，只保留界面用到的字段。

type Project struct {
	ID           string `json:"id"`
	Path         string `json:"path"`
	Name         string `json:"name"`
	IconDataURL  string `json:"iconDataUrl,omitempty"`
	Branch       string `json:"branch,omitempty"`
	Dirty        bool   `json:"dirty"`
	Missing      bool   `json:"missing"`
	Pinned       bool   `json:"pinned"`
	AddedAt      string `json:"addedAt"`
	LastOpenedAt string `json:"lastOpenedAt"`
}

// Session 是侧栏和搜索里的一条会话摘要。
type Session struct {
	ID               string          `json:"id"`
	ProjectID        string          `json:"projectId"`
	Title            string          `json:"title"`
	FirstUserMessage string          `json:"firstUserMessage"`
	CreatedAt        string          `json:"createdAt"`
	UpdatedAt        string          `json:"updatedAt"`
	Pinned           bool            `json:"pinned"`
	Status           string          `json:"status"`
	ParentSessionID  string          `json:"parentSessionId,omitempty"`
	Archived         bool            `json:"archived,omitempty"`
	Unread           bool            `json:"unread,omitempty"`
	Isolation        string          `json:"isolation,omitempty"`
	MetadataRevision string          `json:"metadataRevision,omitempty"`
	HasChildren      *bool           `json:"hasChildren,omitempty"`
	FastMode         *bool           `json:"fastMode,omitempty"`
	Background       json.RawMessage `json:"background,omitempty"`
	// ToolSelection 是会话保存的工具选择，未设置时用默认值。
	ToolSelection   json.RawMessage  `json:"toolSelection,omitempty"`
	Personalization *Personalization `json:"personalization,omitempty"`
}

// Choice 是可以沿用全局设置的开关：inherit、on 或 off。
type Choice string

const (
	Inherit Choice = "inherit"
	On      Choice = "on"
	Off     Choice = "off"
)

func ChoiceOf(on bool) Choice {
	if on {
		return On
	}
	return Off
}

func (c Choice) MarshalJSON() ([]byte, error) {
	if c == On || c == Off {
		return json.Marshal(c == On)
	}
	return json.Marshal("inherit")
}

func (c *Choice) UnmarshalJSON(body []byte) error {
	switch string(body) {
	case "true":
		*c = On
	case "false":
		*c = Off
	default:
		*c = Inherit
	}
	return nil
}

// Resolve 在沿用全局设置时取 fallback。
func (c Choice) Resolve(fallback bool) bool { return c == On || c != Off && fallback }

// Personalization 是一个会话对记忆的覆盖设置。
type Personalization struct {
	UseMemories        Choice `json:"useMemories"`
	ContributeMemories Choice `json:"contributeMemories"`
}

// MemoryPolicy 是全局记忆设置。
type MemoryPolicy struct {
	Enabled          bool `json:"enabled"`
	UseMemories      bool `json:"useMemories"`
	GenerateMemories bool `json:"generateMemories"`
}

// Running 表示会话正在执行或等待确认。
func (s Session) Running() bool { return s.Status == "running" || s.Status == "waiting_permission" }

// IsBackground 表示会话由例行任务等后台流程创建。
func (s Session) IsBackground() bool { return len(s.Background) > 0 && string(s.Background) != "null" }

func (s Session) Ref() SessionRef { return SessionRef{s.ProjectID, s.ID} }

// SessionRef 唯一指定一个会话。
type SessionRef struct {
	ProjectID string `json:"projectId"`
	SessionID string `json:"sessionId,omitempty"`
}

type SessionPage struct {
	ProjectID            string    `json:"projectId"`
	Revision             string    `json:"revision"`
	Sessions             []Session `json:"sessions"`
	PinnedSessions       []Session `json:"pinnedSessions,omitempty"`
	SupplementalSessions []Session `json:"supplementalSessions,omitempty"`
	NextCursor           string    `json:"nextCursor,omitempty"`
	RevisionChanged      bool      `json:"revisionChanged,omitempty"`
}

// PageOptions 是读取会话分页的条件。
type PageOptions struct {
	ParentSessionID       string   `json:"parentSessionId,omitempty"`
	Limit                 int      `json:"limit"`
	IncludeArchived       bool     `json:"includeArchived"`
	IncludePinnedSessions bool     `json:"includePinnedSessions,omitempty"`
	SessionIDs            []string `json:"sessionIds,omitempty"`
	Cursor                string   `json:"cursor,omitempty"`
}

type DeleteFailure struct {
	SessionRef
	Error string `json:"error"`
}

type DeleteResult struct {
	Deleted   []SessionRef    `json:"deleted"`
	Failures  []DeleteFailure `json:"failures"`
	Cancelled bool            `json:"cancelled,omitempty"`
}

// MetadataReceipt 是重命名、置顶、归档等操作写入后的结果，未提到的字段保持原值。
type MetadataReceipt struct {
	SessionRef
	Metadata json.RawMessage `json:"metadata"`
}

// Merge 把回执写进会话摘要。
func (r MetadataReceipt) Merge(session Session) Session {
	_ = json.Unmarshal(r.Metadata, &session)
	return session
}

type RuntimeError struct {
	Kind      string `json:"kind"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

// Model 是模型选择器里的一项。
type Model struct {
	Alias        string `json:"alias"`
	DisplayName  string `json:"displayName"`
	Description  string `json:"description,omitempty"`
	Provider     string `json:"provider"`
	ProviderType string `json:"providerType"`
	Model        string `json:"model"`
	BaseURL      string `json:"baseUrl,omitempty"`
	Capabilities struct {
		Tools        *bool    `json:"tools,omitempty"`
		Vision       bool     `json:"vision,omitempty"`
		Reasoning    bool     `json:"reasoning,omitempty"`
		ServiceTiers []string `json:"serviceTiers,omitempty"`
	} `json:"capabilities"`
	SupportsTools           *bool              `json:"supportsTools,omitempty"`
	ThinkingLevelMap        map[string]*string `json:"thinkingLevelMap,omitempty"`
	ContextWindow           int                `json:"contextWindow,omitempty"`
	ContextWindowIsFallback bool               `json:"contextWindowIsFallback,omitempty"`
	Efforts                 []string           `json:"efforts"`
	DefaultThinking         string             `json:"defaultThinking"`
	ShowInPicker            *bool              `json:"showInPicker,omitempty"`
	Available               bool               `json:"available"`
	Source                  string             `json:"source"`
}

// UsesTools 表示模型可以调用工具，没有说明时按可以处理。
func (m Model) UsesTools() bool { return m.SupportsTools == nil || *m.SupportsTools }

// Fast 表示模型提供优先服务档位。
func (m Model) Fast() bool { return slices.Contains(m.Capabilities.ServiceTiers, "priority") }

// Levels 是可选的推理强度，能关闭思考时第一项是 off。
func (m Model) Levels() []string {
	if len(m.Efforts) == 0 {
		return nil
	}
	if m.ThinkingLevelMap["off"] == nil || slices.Contains(m.Efforts, "off") {
		return m.Efforts
	}
	return append([]string{"off"}, m.Efforts...)
}

var effortOrder = []string{"minimal", "low", "medium", "high", "xhigh", "max"}

// Fit 把推理强度换成这个模型支持的档位，不能调节时为空。
func (m Model) Fit(level string) string {
	if len(m.Efforts) == 0 {
		return ""
	}
	native, known := m.ThinkingLevelMap[level]
	switch {
	case level == "off" && native != nil, slices.Contains(m.Efforts, level):
		return level
	case level != "off" && m.ThinkingLevelMap != nil && native != nil:
		// 服务商用同一个值表示的档位可以互换。
		for _, effort := range m.Efforts {
			if value := m.ThinkingLevelMap[effort]; value != nil && *value == *native {
				return effort
			}
		}
	case level != "off" && m.ThinkingLevelMap != nil && (!known || native == nil):
		// 没有对应档位时取不高于它的最高一档。
		fit, lowest := "", ""
		for _, effort := range effortOrder {
			if !slices.Contains(m.Efforts, effort) || m.ThinkingLevelMap[effort] == nil {
				continue
			}
			lowest = firstOf(lowest, effort)
			if slices.Index(effortOrder, effort) <= slices.Index(effortOrder, level) {
				fit = effort
			}
		}
		if fit = firstOf(fit, lowest); fit != "" {
			return fit
		}
	}
	return firstOf(m.DefaultThinking, "off")
}

func firstOf(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

// ModelSelection 是当前生效的模型和推理强度。
type ModelSelection struct {
	Alias         string `json:"modelAlias"`
	Provider      string `json:"provider"`
	Label         string `json:"modelLabel"`
	Thinking      string `json:"thinking"`
	ContextWindow int    `json:"contextWindow,omitempty"`
}

type Connection struct {
	ProviderAlias string `json:"providerAlias"`
	ProviderType  string `json:"providerType"`
	DisplayName   string `json:"displayName,omitempty"`
	Icon          string `json:"icon,omitempty"`
	BaseURL       string `json:"baseUrl,omitempty"`
	HasCredential bool   `json:"hasCredential"`
}

// Workspace 是一个项目的完整快照。
type Workspace struct {
	Project            Project         `json:"project"`
	Sessions           []Session       `json:"sessions"`
	SessionPage        *SessionPage    `json:"sessionPage,omitempty"`
	SelectedSessionID  string          `json:"selectedSessionId,omitempty"`
	SelectedModel      *ModelSelection `json:"selectedModel,omitempty"`
	RuntimeError       *RuntimeError   `json:"runtimeError,omitempty"`
	Memory             *MemoryPolicy   `json:"memory,omitempty"`
	PermissionMode     string          `json:"permissionMode"`
	CapabilityDefaults struct {
		Tools  string `json:"tools"`
		Skills string `json:"skills"`
	} `json:"capabilityDefaults"`
	RequiresModel bool         `json:"requiresModelConfiguration"`
	PickerModels  []Model      `json:"pickerModels"`
	Models        []Model      `json:"models"`
	Connections   []Connection `json:"connections"`
}

type FontPreference struct {
	Family string  `json:"family"`
	Size   float32 `json:"size"`
}

// Appearance 是主题和字体偏好，设置页预览时也用它推送。
type Appearance struct {
	Theme string         `json:"themePreference"`
	Font  FontPreference `json:"fontPreference"`
}

// Bootstrap 是启动时的全部界面数据。
type Bootstrap struct {
	Appearance
	Version               string          `json:"version"`
	Projects              []Project       `json:"projects"`
	SidebarSessions       []Session       `json:"sidebarSessions"`
	ActiveProjectID       string          `json:"activeProjectId,omitempty"`
	SelectedSessionID     string          `json:"selectedSessionId,omitempty"`
	ActiveView            string          `json:"activeView"`
	Workspace             *Workspace      `json:"workspace,omitempty"`
	SidebarWidth          float32         `json:"sidebarWidth"`
	FilePanelWidth        float32         `json:"filePanelWidth"`
	PersonalWorkspacePath string          `json:"personalWorkspacePath"`
	PersonalMain          *SessionRef     `json:"personalMain,omitempty"`
	ChatResponse          json.RawMessage `json:"chatResponse,omitempty"`
}
