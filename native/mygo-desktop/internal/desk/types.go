package desk

import (
	"encoding/json"
	"slices"
)

// 接口里的结构由 scripts/generate-mygo-protocol.mjs 生成在 protocol_gen.go，这里是它们的方法。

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

// Running 表示会话正在执行或等待确认。
func (s Session) Running() bool { return s.Status == "running" || s.Status == "waiting_permission" }

// IsBackground 表示会话由例行任务等后台流程创建。
func (s Session) IsBackground() bool { return len(s.Background) > 0 && string(s.Background) != "null" }

func (s Session) Ref() SessionRef { return SessionRef{s.ProjectID, s.ID} }

// Merge 把回执写进会话摘要。
func (r MetadataReceipt) Merge(session Session) Session {
	_ = json.Unmarshal(r.Metadata, &session)
	return session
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
