package app

import (
	"encoding/json"
	"slices"
	"strings"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/egoist/mygo/ui"
)

const fastModePref = "biny.lastFastMode"

// modelSwitch 记录进行中的模型切换。界面先显示所选模型，发送会等切换完成。
type modelSwitch struct {
	pending *ui.Signal[*desk.ModelSelection]
	request int
	waiting []func(ok bool)
}

func (s *Store) afterModel(fn func(ok bool)) {
	if s.model.pending.Peek() == nil {
		fn(true)
		return
	}
	s.model.waiting = append(s.model.waiting, fn)
}

// SelectModel 切换当前项目使用的模型和推理强度。
func (s *Store) SelectModel(alias, thinking string) {
	project := s.project.Peek()
	s.model.request++
	request := s.model.request
	s.model.pending.Set(&desk.ModelSelection{Alias: alias, Thinking: thinking})
	s.client.Invoke(func(selected desk.ModelSelection, err error) {
		if request != s.model.request {
			return
		}
		if err == nil && project == s.project.Peek() {
			workspace := s.workspace.Peek()
			workspace.SelectedModel = &selected
			s.workspace.Set(workspace)
			s.currentComposer().failure.Set("")
			if s.quick != nil {
				s.quick.modelChanged(project, selected)
			}
		}
		s.model.pending.Set(nil)
		if err != nil {
			s.fail(err)
		}
		waiting := s.model.waiting
		s.model.waiting = nil
		for _, fn := range waiting {
			fn(err == nil)
		}
	}, "switchModel", project, alias, thinking)
}

// currentModel 是输入区显示的模型和推理强度。设置里的模型已不存在时退回第一个可用模型。
func (s *Store) currentModel() (desk.Model, string, bool) {
	workspace := s.workspace.Get()
	models := workspace.PickerModels
	if len(models) == 0 {
		models = workspace.Models
	}
	if len(models) == 0 {
		return desk.Model{}, "", false
	}
	selected := workspace.SelectedModel
	if pending := s.model.pending.Get(); pending != nil {
		selected = pending
	}
	model, thinking := models[0], ""
	if selected != nil {
		thinking = selected.Thinking
		if at := slices.IndexFunc(models, func(m desk.Model) bool { return m.Alias == selected.Alias }); at >= 0 {
			model = models[at]
		}
	}
	return model, model.Fit(firstOf(thinking, model.DefaultThinking, "off")), true
}

func (s *Store) chooseModel(alias string) {
	workspace := s.workspace.Peek()
	thinking := ui.Untrack(func() string { _, thinking, _ := s.currentModel(); return thinking })
	for _, model := range slices.Concat(workspace.PickerModels, workspace.Models) {
		if model.Alias == alias {
			s.SelectModel(alias, firstOf(model.Fit(firstOf(thinking, "off")), "off"))
			return
		}
	}
}

// fastMode 是优先服务档位，未在会话里设置时沿用上一次的选择。
func (c *Composer) fastMode() bool {
	if value := c.fast.Get(); value != nil {
		return *value
	}
	if session, ok := c.session(); ok && session.FastMode != nil {
		return *session.FastMode
	}
	return c.s.fastDefault.Get()
}

func (c *Composer) ref() desk.SessionRef {
	return desk.SessionRef{ProjectID: c.projectID, SessionID: c.sessionID}
}

func (c *Composer) setFastMode(on bool) {
	s, ref := c.s, c.ref()
	s.fastDefault.Set(on)
	s.prefs.SetBool(fastModePref, on)
	if c.sessionID == "" {
		return
	}
	pending := &on
	c.fast.Set(pending)
	session, _ := s.catalog.session(ref)
	s.client.Invoke(func(receipt desk.MetadataReceipt, err error) {
		if err != nil {
			s.fail(err)
		} else {
			s.catalog.update(ref, receipt.Merge)
		}
		if c.fast.Peek() == pending {
			c.fast.Set(nil)
		}
	}, "setSessionFastMode", ref.ProjectID, ref.SessionID, on, revision(session))
}

// session 是目录里的会话资料，变化时界面随之更新。
func (c *Composer) session() (desk.Session, bool) {
	c.s.catalog.sessions.Get()
	return c.s.catalog.session(c.ref())
}

// toolSelection 是当前生效的工具选择：刚改过的、会话保存的，或默认值。
func (c *Composer) toolSelection() toolSelection {
	if value := c.tools.Get(); value != nil {
		return *value
	}
	if session, ok := c.session(); ok && len(session.ToolSelection) > 0 {
		var saved toolSelection
		if json.Unmarshal(session.ToolSelection, &saved) == nil {
			return saved
		}
	}
	return toolSelection{Tools: defaultCapability(c.s.workspace.Get().CapabilityDefaults.Tools)}
}

func (c *Composer) setTools(value toolSelection) {
	pending := &value
	c.tools.Set(pending)
	if c.sessionID == "" {
		return
	}
	c.s.saveTools(c.ref(), value, func() {
		if c.tools.Peek() == pending {
			c.tools.Set(nil)
		}
	})
}

// saveTools 写回会话的工具选择。调用按发出顺序执行，后写覆盖先写。
func (s *Store) saveTools(ref desk.SessionRef, value toolSelection, done func()) {
	s.client.Invoke(func(receipt desk.MetadataReceipt, err error) {
		if err != nil {
			s.warn("工具选择未能保存：" + err.Error())
		} else {
			s.catalog.update(ref, receipt.Merge)
		}
		done()
	}, "setSessionToolSelection", ref.ProjectID, ref.SessionID, value.saved())
}

// loadTools 读取工具和技能目录，项目或资源版本变化后重读。新任务页选了别的项目时读那个项目的。
func (s *Store) loadTools() {
	project := s.targetProject()
	if project == "" {
		return
	}
	var catalog composerCatalog
	s.call("composer.catalog", params{"projectId": project}, &catalog, func(err error) {
		switch {
		case project != s.targetProject():
		case err != nil:
			s.warn("无法加载工具与技能：" + err.Error())
		default:
			s.tools.Set(catalog)
		}
	})
}

// memoryPolicy 返回全局记忆设置和当前会话的覆盖。
func (c *Composer) memoryPolicy() (*desk.MemoryPolicy, desk.Personalization) {
	policy := c.s.workspace.Get().Memory
	if override := c.memory.Get(); override != nil {
		return policy, *override
	}
	if session, ok := c.session(); ok && session.Personalization != nil {
		return policy, *session.Personalization
	}
	return policy, desk.Personalization{UseMemories: desk.Inherit, ContributeMemories: desk.Inherit}
}

// memoryState 是记忆开关的状态：unknown、enabled 或 disabled。
func (c *Composer) memoryState() string {
	policy, override := c.memoryPolicy()
	switch {
	case policy == nil:
		return "unknown"
	case policy.Enabled && override.UseMemories.Resolve(policy.UseMemories):
		return "enabled"
	}
	return "disabled"
}

func (c *Composer) memoryBlocked() string {
	policy, _ := c.memoryPolicy()
	switch {
	case c.projectID == "":
		return "请先打开一个项目。"
	case policy == nil:
		return "当前聊天记忆状态确认中"
	case !policy.Enabled:
		return "全局记忆已在设置中关闭，请先开启记忆功能。"
	case c.memoryBusy.Get():
		return "正在确认当前聊天的记忆状态…"
	case c.sessionID != "" && (c.running() || c.compacting()):
		return "当前会话运行或压缩尚未结束，请稍后再切换记忆。"
	}
	return ""
}

func (c *Composer) toggleMemory() {
	s := c.s
	if ui.Untrack(c.memoryBlocked) != "" {
		return
	}
	enabled := ui.Untrack(c.memoryState) != "enabled"
	change := "关闭记忆"
	if enabled {
		change = "开启记忆"
	}
	next := &desk.Personalization{UseMemories: desk.ChoiceOf(enabled), ContributeMemories: desk.ChoiceOf(enabled)}
	if c.sessionID == "" {
		c.memory.Set(next)
		s.tell("当前新聊天已" + change)
		return
	}
	ref := c.ref()
	session, _ := s.catalog.session(ref)
	if session.MetadataRevision == "" {
		s.warn("当前聊天状态尚未同步，请稍后再试。")
		return
	}
	c.memory.Set(next)
	c.memoryBusy.Set(true)
	s.client.Invoke(func(receipt desk.MetadataReceipt, err error) {
		c.memoryBusy.Set(false)
		c.memory.Set(nil)
		if err != nil {
			if c.isVisible() {
				s.fail(err)
			}
			return
		}
		s.catalog.update(ref, receipt.Merge)
		if c.isVisible() {
			s.tell("当前聊天已" + change)
		}
	}, "saveChatPersonalization", ref.ProjectID, ref.SessionID, next, session.MetadataRevision)
}

const favoriteModelsPref = "biny.favoriteModels"

func savedFavoriteModels(prefs *desk.Prefs) []string {
	return strings.FieldsFunc(prefs.Get(favoriteModelsPref), func(r rune) bool { return r == '\n' })
}

// toggleFavoriteModel 收藏或取消收藏一个模型，只保存在这台机器上。
func (s *Store) toggleFavoriteModel(alias string) {
	favorites := slices.Clone(s.favoriteModels.Peek())
	if at := slices.Index(favorites, alias); at >= 0 {
		favorites = slices.Delete(favorites, at, at+1)
	} else {
		favorites = append(favorites, alias)
	}
	s.favoriteModels.Set(favorites)
	s.prefs.Set(favoriteModelsPref, strings.Join(favorites, "\n"))
}
