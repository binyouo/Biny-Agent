package app

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// slashResult 是一条命令的输出，在弹窗里显示。
type slashResult struct {
	// body 不为空时代替纯文字的 Content。
	body       func()
	Command    string `json:"command"`
	Title      string `json:"title"`
	Content    string `json:"content"`
	SessionID  string `json:"sessionId"`
	Compaction *struct {
		Outcome string `json:"outcome"`
	} `json:"compaction"`
	Goal *struct {
		Action string `json:"action"`
		Status string `json:"status"`
	} `json:"sessionGoal"`
	Metadata *struct {
		Receipt desk.MetadataReceipt `json:"receipt"`
	} `json:"chatMetadata"`
}

// goalNotice 是设置、暂停或清除目标后的提示，查看目标时为空。
func (r slashResult) goalNotice() string {
	if r.Goal == nil || r.Goal.Action == "get" {
		return ""
	}
	switch r.Goal.Action {
	case "clear":
		return "已清除目标并退出 Goal 模式。"
	case "pause":
		return "Goal 模式已暂停。"
	}
	switch r.Goal.Status {
	case "active":
		return "已进入 Goal 模式，持续推进当前目标。"
	case "paused":
		return "目标已更新，Goal 模式仍暂停。"
	case "blocked":
		return "目标已更新，Goal 正等待处理。"
	case "budget_limited":
		return "目标已更新，Goal 已达到 token 预算。"
	case "completed":
		return "目标已完成。"
	}
	return "已设置当前会话目标。"
}

// runCommand 执行一条斜杠命令。失败时命令回到输入框。
func (c *Composer) runCommand(item outgoing, consume bool, done func(error)) {
	s, command := c.s, item.Text
	if consume {
		c.draft.reset(draftText{})
	}
	finish := func(err error) {
		if err != nil {
			// 命令没有带走附件，只看文字是否已经改写。
			if consume && c.text.Peek() == "" {
				c.draft.reset(item.Draft)
			}
			s.fail(err)
		}
		done(nil)
	}
	name := commandOf(command)
	if name == "/compact" {
		s.slashResult.Set(nil)
		s.compactions.run(c.projectID, c.sessionID, command)
		done(nil)
		return
	}
	if name == "/memories" && c.sessionID == "" {
		finish(c.draftMemories(strings.FieldsFunc(command, isBlank)[1:]))
		return
	}
	nav := s.nav
	s.client.Invoke(func(result slashResult, err error) {
		if err != nil {
			finish(err)
			return
		}
		if result.Metadata != nil {
			s.catalog.update(c.ref(), result.Metadata.Receipt.Merge)
		}
		if nav != s.nav || !c.isTarget() {
			if notice := result.goalNotice(); notice != "" {
				s.tell(notice)
			} else if result.Title != "" {
				s.tell(result.Title + "已完成")
			}
			done(nil)
			return
		}
		if result.Goal != nil {
			if c.sessionID == "" && result.SessionID != "" {
				// 设置已经写进新会话，下一个新任务从默认值开始。
				c.memory.Set(nil)
				c.tools.Set(nil)
				c.isolated.Set(false)
				s.OpenSession(desk.SessionRef{ProjectID: c.projectID, SessionID: result.SessionID})
				s.catalog.Refresh(c.projectID, "", result.SessionID)
			} else if c.sessionID == s.session.Peek() {
				s.loadPlan()
			}
		}
		if notice := result.goalNotice(); notice != "" {
			s.slashResult.Set(nil)
			s.tell(notice)
		} else {
			s.slashResult.Set(&result)
		}
		finish(nil)
	}, "runSlashCommand", c.projectID, optional(c.sessionID), command, c.goalSettings(name))
}

// goalSettings 是目标开始前要写进会话的设置。后台自动续跑时没有输入框可读，只认会话里保存的。
func (c *Composer) goalSettings(command string) any {
	if command != "/goal" {
		return nil
	}
	settings := params{"fastMode": ui.Untrack(c.fastMode)}
	if tools := c.tools.Peek(); tools != nil {
		settings["toolSelection"] = tools.saved()
	}
	if c.sessionID == "" {
		settings["isolated"] = c.isolated.Peek()
		if memory := c.memory.Peek(); memory != nil {
			settings["personalization"] = memory
		}
	}
	return settings
}

func optional(id string) any {
	if id == "" {
		return nil
	}
	return id
}

// draftMemories 在会话创建前查看或修改它的记忆设置。
func (c *Composer) draftMemories(args []string) error {
	var policy *desk.MemoryPolicy
	var override desk.Personalization
	ui.Untrack(func() bool { policy, override = c.memoryPolicy(); return true })
	if policy == nil {
		return errors.New("当前记忆策略尚未载入。")
	}
	if len(args) > 0 {
		choices := map[string]desk.Personalization{
			"inherit": {UseMemories: desk.Inherit, ContributeMemories: desk.Inherit}, "both": {UseMemories: desk.On, ContributeMemories: desk.On},
			"use": {UseMemories: desk.On, ContributeMemories: desk.Off}, "contribute": {UseMemories: desk.Off, ContributeMemories: desk.On}, "off": {UseMemories: desk.Off, ContributeMemories: desk.Off},
		}
		next, ok := choices[args[0]]
		if !ok {
			return errors.New("Usage: /memories [inherit|both|use|contribute|off]")
		}
		override = next
		c.memory.Set(&next)
	}
	line := func(name string, choice desk.Choice, fallback bool) string {
		answer, value := "no", map[desk.Choice]string{desk.On: "true", desk.Off: "false"}[choice]
		if policy.Enabled && choice.Resolve(fallback) {
			answer = "yes"
		}
		return fmt.Sprintf("%s memories: %s (override: %s)", name, answer, firstOf(value, "inherit"))
	}
	c.s.slashResult.Set(&slashResult{Command: "/memories", Title: "Memories", Content: line("Use", override.UseMemories, policy.UseMemories) + "\n" + line("Contribute", override.ContributeMemories, policy.GenerateMemories)})
	return nil
}

// compaction 是一个会话的压缩进度。
type compaction struct {
	Status, Message, command string
	Retryable                bool
}

type compactions struct {
	s     *Store
	state *ui.Signal[map[string]compaction]
}

func newCompactions(s *Store) *compactions {
	return &compactions{s: s, state: ui.NewSignalFunc[map[string]compaction](nil, nil)}
}

func (c *compactions) of(projectID, sessionID string) compaction {
	return c.state.Get()[draftKey(projectID, sessionID)]
}

func (c *compactions) pending(projectID, sessionID string) bool {
	return c.of(projectID, sessionID).Status == "pending"
}

func (c *compactions) set(key string, value compaction) {
	next := map[string]compaction{}
	for k, v := range c.state.Peek() {
		next[k] = v
	}
	if next[key] = value; value.Status == "" {
		delete(next, key)
	}
	c.state.Set(next)
}

func (c *compactions) run(projectID, sessionID, command string) {
	key := draftKey(projectID, sessionID)
	if c.state.Peek()[key].Status == "pending" {
		return
	}
	c.set(key, compaction{Status: "pending", Message: "正在压缩上下文", command: command})
	c.s.client.Invoke(func(result slashResult, err error) {
		next := compaction{command: command}
		switch {
		case err != nil:
			next = compactionFailure(err.Error())
			next.command = command
		case result.Compaction != nil && result.Compaction.Outcome == "unchanged":
			next.Status, next.Message = "unchanged", "本次未压缩，上下文保持原样。"
		}
		c.set(key, next)
	}, "runSlashCommand", projectID, optional(sessionID), command)
}

func (c *compactions) retry(projectID, sessionID string) {
	c.run(projectID, sessionID, firstOf(c.state.Peek()[draftKey(projectID, sessionID)].command, "/compact"))
}

func (c *compactions) dismiss(projectID, sessionID string) {
	if key := draftKey(projectID, sessionID); c.state.Peek()[key].Status != "pending" {
		c.set(key, compaction{})
	}
}

var compactionRejected = regexp.MustCompile(`Compaction summary rejected: (\w+)`)

func compactionFailure(text string) compaction {
	if slices.ContainsFunc([]string{"AbortError", "cancelled", "canceled", "已取消"}, func(mark string) bool { return strings.Contains(text, mark) }) {
		return compaction{Status: "cancelled", Message: "上下文压缩已取消", Retryable: true}
	}
	if strings.Contains(text, "Checkpoint persistence failed;") {
		return compaction{Status: "failed", Message: "压缩结果保存失败，请关闭并重新打开会话后重试。"}
	}
	messages := map[string]string{
		"invalid_structure": "摘要结构不完整，原上下文已保留。", "invalid_evidence": "摘要来源校验失败，原上下文已保留。", "output_truncated": "摘要超出输出长度，原上下文已保留。",
		"empty_checkpoint": "摘要没有可核验来源，原上下文已保留。", "input_budget": "摘要模型的输入容量不足，请检查模型容量或减少待压缩内容。",
	}
	kind := ""
	if match := compactionRejected.FindStringSubmatch(text); match != nil {
		kind = match[1]
	}
	return compaction{Status: "failed", Message: firstOf(messages[kind], "上下文压缩失败："+text), Retryable: true}
}
