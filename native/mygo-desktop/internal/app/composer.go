package app

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

const (
	maxAttachments     = 8
	maxAttachmentBytes = 50 << 20
	draftHistory       = 100
)

// upload 是正在添加或添加失败的附件。
type upload struct {
	ID, Name, Path, Error string
	Size                  int64
	temporary             bool
}

// outgoing 是一条交出去的消息，没有送出时据此恢复草稿。
type outgoing struct {
	MessageID, Text string
	Draft           draftText
	Attachments     []Attachment
	Checking        bool
}

// field 是一个输入框的内容。正在编辑的历史消息用自己的 field，原来的草稿不受影响。
type field struct {
	text    *ui.Signal[string]
	tokens  *ui.Signal[[]refToken]
	last    draftText
	history []draftStep
	// input 是当前显示它的输入框，没有显示时为 nil。
	input   *ui.TextAreaElement
	changed func()
}

func newField(changed func()) *field {
	return &field{text: ui.NewSignal(""), tokens: ui.NewSignalFunc[[]refToken](nil, slices.Equal), changed: changed}
}

func (f *field) draft() draftText { return draftText{f.text.Peek(), f.tokens.Peek()} }

func (f *field) record(next draftText) {
	f.history = append(f.history, draftStep{f.last, next})
	if len(f.history) > draftHistory {
		f.history = slices.Clone(f.history[len(f.history)-draftHistory:])
	}
	f.use(next)
}

func (f *field) use(next draftText) {
	f.last = next
	f.tokens.Set(next.Tokens)
	f.changed()
}

// edited 在用户改动文字后调整引用。撤销和重做会带回当时的引用。
func (f *field) edited() {
	value := f.text.Peek()
	if value == f.last.Value {
		return
	}
	for _, step := range slices.Backward(f.history) {
		switch {
		case step.after.equal(f.last) && step.before.Value == value:
			f.use(step.before)
			return
		case step.before.equal(f.last) && step.after.Value == value:
			f.use(step.after)
			return
		}
	}
	next := normalize(value, carry(f.last, value))
	if next.Value != value {
		caret := len([]rune(next.Value))
		if f.input != nil && f.input.Valid() {
			start, _ := f.input.TextSelection()
			caret = max(0, min(len([]rune(next.Value)), start+(len([]rune(next.Value))-len([]rune(value)))))
		}
		f.apply(next, caret)
		return
	}
	f.record(next)
}

// apply 由程序改写内容，可以撤销。
func (f *field) apply(next draftText, caret int) {
	f.record(next)
	if f.input == nil || !f.input.Valid() {
		f.text.Set(next.Value)
		return
	}
	f.input.ReplaceText(0, math.MaxInt, next.Value)
	f.input.SetTextSelection(caret, caret)
}

// reset 换上一份新内容，之前的撤销记录不再有意义。
func (f *field) reset(next draftText) {
	f.history = nil
	f.text.Set(next.Value)
	f.use(next)
}

// editTarget 是正在编辑的历史消息。
type editTarget struct {
	*field
	MessageID, Title string
	Attachments      []Attachment
}

// Composer 是一个会话自己的草稿。切换会话、关闭窗口都不影响它，上传也归属原草稿。
type Composer struct {
	s         *Store
	key       string
	projectID string
	sessionID string
	draft     *field
	text      *ui.Signal[string]
	files     *ui.Signal[[]Attachment]
	uploads   *ui.Signal[[]upload]
	rejected  *ui.Signal[[]outgoing]
	unsure    *ui.Signal[[]outgoing]
	edit      *ui.Signal[*editTarget]
	// failure 是这份草稿最近一次没有成功的发送或继续。
	failure *ui.Signal[string]
	// skills 为 nil 时跟随工作区的默认技能设置；非 nil 表示本轮由用户显式覆盖。
	skills *ui.Signal[*capability]
	// working 表示发送、命令或附件正在处理；waiting 表示消息已交出、正在等回执，此时仍可输入。
	working *ui.Signal[bool]
	waiting *ui.Signal[bool]
	// memory、tools、fast 是尚未写入会话的选择，新会话创建前都留在这里。
	memory     *ui.Signal[*desk.Personalization]
	memoryBusy *ui.Signal[bool]
	tools      *ui.Signal[*toolSelection]
	toolWrite  int
	fast       *ui.Signal[*bool]
	// isolated 表示新任务要在独立工作树里执行，发送时才创建工作树。
	isolated   *ui.Signal[bool]
	touch      func()
	flushDraft func()
}

func draftKey(projectID, sessionID string) string {
	if sessionID == "" {
		sessionID = "new"
	}
	return projectID + ":" + sessionID
}

func (s *Store) composer(key string) *Composer {
	if c := s.composers[key]; c != nil {
		return c
	}
	projectID, sessionID, _ := strings.Cut(key, ":")
	if sessionID == "new" {
		sessionID = ""
	}
	c := &Composer{
		s: s, key: key, projectID: projectID, sessionID: sessionID,
		files: ui.NewSignalFunc[[]Attachment](nil, slices.Equal), uploads: ui.NewSignalFunc[[]upload](nil, slices.Equal),
		rejected: ui.NewSignalFunc[[]outgoing](nil, nil), unsure: ui.NewSignalFunc[[]outgoing](nil, nil), edit: ui.NewSignal[*editTarget](nil),
		failure: ui.NewSignal(""), working: ui.NewSignal(false), waiting: ui.NewSignal(false), memoryBusy: ui.NewSignal(false),
		memory: ui.NewSignal[*desk.Personalization](nil), tools: ui.NewSignal[*toolSelection](nil), fast: ui.NewSignal[*bool](nil),
		isolated: ui.NewSignal(false),
		skills: ui.NewSignalFunc[*capability](nil, func(a, b *capability) bool {
			if a == nil || b == nil {
				return a == b
			}
			return a.equal(*b)
		}),
	}
	c.touch, c.flushDraft = s.debounce(400*time.Millisecond, c.save)
	c.draft = newField(c.touch)
	c.text = c.draft.text
	s.composers[key] = c
	return c
}

// composerKey 是当前输入区对应的草稿。新任务页可以先选别的项目，草稿跟着目标项目走。
func (s *Store) composerKey() string {
	return draftKey(firstOf(s.draftProject.Get(), s.project.Get()), s.session.Get())
}

func (s *Store) targetProject() string { return firstOf(s.draftProject.Peek(), s.project.Peek()) }

// claimStray 把项目加载前写下的内容接到现在显示的输入区。
func (s *Store) claimStray() {
	key := draftKey("", "")
	stray := s.composers[key]
	if stray == nil || s.project.Peek() == "" {
		return
	}
	delete(s.composers, key)
	if ui.Untrack(stray.filled) {
		s.currentComposer().reject(outgoing{MessageID: newID(), Draft: stray.draft.draft(), Attachments: stray.files.Peek()})
	}
}

func (s *Store) currentComposer() *Composer { return s.composer(ui.Untrack(s.composerKey)) }

// field 是当前显示的输入框内容。
func (c *Composer) field() *field {
	if edit := c.edit.Get(); edit != nil {
		return edit.field
	}
	return c.draft
}

// sendText 直接发送一段现成的文字，输入框里的草稿不受影响。
func (s *Store) sendText(text string) {
	c := s.currentComposer()
	if ui.Untrack(c.edit.Get) == nil {
		c.submit("", &text)
	}
}

// FlushDrafts 立即保存尚未写出的草稿，用于关窗和退出。
func (s *Store) FlushDrafts() {
	for _, c := range s.composers {
		c.flushDraft()
	}
}

// WindowClosed 在主窗口关闭后调用。应用留在后台时任务照常运行，只有电脑控制会暂停。
func (s *Store) WindowClosed() {
	s.FlushDrafts()
	s.call("window.closed", nil, nil, func(error) {})
}

// PauseTasks 在退出前暂停正在运行的任务。没有全部暂停时说明原因并留在应用里。
func (s *Store) PauseTasks(done func(paused bool)) {
	s.call("tasks.pause", nil, nil, func(err error) {
		if err != nil {
			s.warn("任务没有全部暂停：" + err.Error())
		}
		done(err == nil)
	})
}

func (c *Composer) restore(draft Draft) {
	if !ui.Untrack(c.filled) {
		c.draft.reset(normalize(draft.Text, nil))
		c.files.Set(draft.Attachments)
	}
}

func (c *Composer) skillSelection() capability {
	if chosen := c.skills.Get(); chosen != nil {
		return *chosen
	}
	return defaultCapability(c.s.workspace.Get().CapabilityDefaults.Skills)
}

func (c *Composer) setSkills(next capability) {
	copyVal := next
	c.skills.Set(&copyVal)
}

func (c *Composer) save() {
	// 快速对话的草稿只留在内存：它的键和主窗口相同，写出去会互相覆盖。
	if c.s.quick != nil {
		return
	}
	c.s.call("draft.save", c.saved(), nil, func(err error) {
		var failure *bridge.Error
		if errors.As(err, &failure) {
			c.s.warn("草稿保存失败：" + failure.Message)
		}
	})
}

func (c *Composer) saved() params {
	in := params{"key": c.key}
	// 合并顺序：未送出的消息在前（按发送顺序），状态待确认的消息带前缀，当前草稿在末尾。
	// 附件优先保留当前草稿，避免超过上限时先丢掉用户刚刚添加的附件。
	var parts []string
	var extraFiles []Attachment
	for _, item := range c.rejected.Peek() {
		if body := strings.TrimSpace(item.Draft.materialize()); body != "" {
			parts = append(parts, body)
		}
		extraFiles = append(extraFiles, item.Attachments...)
	}
	for _, item := range c.unsure.Peek() {
		if body := strings.TrimSpace(item.Draft.materialize()); body != "" {
			parts = append(parts, "可能已发送：\n"+body)
		}
		extraFiles = append(extraFiles, item.Attachments...)
	}
	if current := strings.TrimSpace(c.draft.draft().materialize()); current != "" {
		parts = append(parts, current)
	}
	text := strings.Join(parts, "\n\n")
	files := append(slices.Clone(c.files.Peek()), extraFiles...)
	if text != "" || len(files) > 0 {
		in["draft"] = Draft{Text: text, Attachments: append([]Attachment{}, files[:min(len(files), maxAttachments)]...)}
	}
	return in
}

// SaveDrafts 在退出前同步写出全部草稿，最多等待 timeout。单条因校验失败时继续保存其余草稿。
func (s *Store) SaveDrafts(timeout time.Duration) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	for _, c := range s.composers {
		err := s.client.Call(ctx, "draft.save", c.saved(), nil)
		if err != nil {
			var failure *bridge.Error
			if errors.As(err, &failure) {
				continue
			}
			return
		}
	}
}

func newID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// state 是这个草稿所属会话的运行状态，新会话还没有状态。
func (c *Composer) state() SessionState {
	state := c.s.state.Get()
	if c.sessionID == "" || state.SessionID != c.sessionID || state.ProjectID != c.projectID {
		return SessionState{}
	}
	return state
}

func (c *Composer) running() bool { return c.state().Busy }

func (c *Composer) compacting() bool {
	return c.state().Compacting || c.s.compactions.pending(c.projectID, c.sessionID)
}

func (c *Composer) uploading() bool {
	return slices.ContainsFunc(c.uploads.Get(), func(u upload) bool { return u.Error == "" })
}

// busy 不包含附件上传中，允许在上传附件的同时继续打字和拖入更多文件。
func (c *Composer) busy() bool {
	return c.s.historyBusy.Get() || c.compacting() || c.working.Get()
}

// locked 表示输入框不可编辑。等待回执时可以先写下一条。
func (c *Composer) locked() bool {
	return c.state().Conflict != nil || c.compacting() || c.busy() && (!c.waiting.Get() || c.edit.Get() != nil)
}

// filled 表示草稿里有内容。
func (c *Composer) filled() bool {
	return c.text.Get() != "" || len(c.files.Get())+len(c.uploads.Get()) > 0
}

func (c *Composer) editing() bool { return c.edit.Get() != nil }

func (c *Composer) attachments() int {
	if c.editing() {
		return 0
	}
	return len(c.files.Get()) + len(c.uploads.Get())
}

func (c *Composer) hasDraft() bool {
	return trimmed(c.field().text.Get()) != "" || !c.editing() && len(c.files.Get()) > 0
}

// resuming 表示空输入时的发送按钮用来继续暂停的任务。
func (c *Composer) resuming() bool {
	recovery := c.state().Recovery
	return recovery != nil && recovery.Paused && !c.running() && !c.editing() && c.attachments() == 0 && trimmed(c.field().text.Get()) == ""
}

func (c *Composer) needsModel(text string) bool {
	return c.s.workspace.Get().RequiresModel && (c.editing() || !commandNeedsNoModel(trimmed(text)))
}

// blocked 返回暂时不能发送的原因，空字符串表示可以发送。
func (c *Composer) blocked() string {
	state, text, resuming := c.state(), c.field().text.Get(), c.resuming()
	switch {
	case c.s.phase.Get() != bridge.Ready:
		return "后台尚未就绪，请稍候。"
	case state.ExternalAgent && (state.Busy || c.editing() || c.attachments() > 0 || resuming):
		return "ACP 仅支持运行结束后的文本新回合。"
	case c.projectID == "":
		return "请先打开一个项目。"
	case c.s.workspace.Get().Project.Missing:
		return "项目文件夹不可用。"
	case c.needsModel(text):
		return "还没有可用的模型连接，请先配置模型。"
	case c.memoryBusy.Get():
		return "正在确认当前聊天的记忆状态，请稍候。"
	case state.Conflict != nil:
		return "会话已在另一个应用中打开，请先在那里关闭后重试。"
	case c.compacting():
		return "正在压缩上下文，请稍候。"
	case c.waiting.Get():
		return "上一条消息正在送达，请稍候。"
	case c.busy():
		return "当前命令或操作正在处理，请稍候。"
	case !c.editing() && len(c.uploads.Get()) > 0:
		return "请等待附件处理完成，或移除失败附件。"
	case resuming && !state.Recovery.CanContinue:
		return firstOf(state.Recovery.Message, "当前任务无法继续。")
	case !resuming && !c.hasDraft():
		return "输入消息或添加附件后发送。"
	}
	return ""
}

// Send 发送输入框里的内容。delivery 为空时由运行状态决定：空闲直接发送，运行中排队。
func (c *Composer) Send(delivery string) {
	if ui.Untrack(c.editing) {
		c.submitEdit()
		return
	}
	c.submit(delivery, nil)
}

// prepare 等模型切换完成，再让后台做好接收准备。准备期间可以去看别的会话，消息照常发往这里。
func (c *Composer) prepare(skip bool, ready func(), failed func(error)) {
	s := c.s
	s.afterModel(func(ok bool) {
		if !ok {
			failed(nil)
			return
		}
		if skip || ui.Untrack(c.state).ExternalAgent {
			ready()
			return
		}
		s.client.Invoke(func(_ json.RawMessage, err error) {
			if err != nil {
				failed(err)
				return
			}
			ready()
		}, "preparePrompt", c.projectID)
	})
}

// submit 发送草稿，或一段与草稿无关的建议文字。
func (c *Composer) submit(delivery string, suggestion *string) {
	s, state := c.s, ui.Untrack(c.state)
	if state.ExternalAgent && (state.Busy || len(c.files.Peek()) > 0 || delivery != "") {
		s.warn("ACP 当前支持文本新回合，请等待运行结束；附件、插话和历史改写暂不可用。")
		return
	}
	item := outgoing{MessageID: newID(), Draft: c.draft.draft(), Attachments: c.files.Peek()}
	if suggestion != nil {
		item.Draft, item.Attachments = draftText{Value: *suggestion}, nil
	}
	item.Text = trimmed(item.Draft.materialize())
	if item.Text == "" && len(item.Attachments) > 0 {
		item.Text = "请分析这些附件。"
	}
	if work := ui.Untrack(s.work.target); work != nil && suggestion == nil && c.isTarget() && commandOf(item.Text) == "" {
		c.sendToWork(*work, item)
		return
	}
	if state.Busy {
		delivery = firstOf(delivery, "queue")
	} else {
		delivery = ""
	}
	resume := suggestion == nil && ui.Untrack(c.resuming)
	ready := ui.Untrack(func() bool {
		return s.phase.Get() == bridge.Ready && c.projectID != "" && (item.Text != "" || resume) && !c.busy() && state.Conflict == nil && !c.needsModel(item.Text) && !c.memoryBusy.Get() && len(c.uploads.Get()) == 0
	})
	if !ready {
		switch {
		case s.phase.Peek() != bridge.Ready:
			s.warn("后台尚未就绪，内容已保留。")
		case c.projectID == "":
			s.warn("先打开一个项目再发送，内容已保留。")
		case c.waiting.Peek():
			s.warn("上一条消息正在送达，请稍候再发。")
		}
		return
	}
	c.working.Set(true)
	history, files := c.draft.history, c.files.Peek()
	done := func(err error) {
		c.working.Set(false)
		if err != nil {
			c.fail(err)
		}
		s.refocus()
	}
	command := commandOf(item.Text)
	unchanged := func() bool {
		if suggestion != nil || c.draft.draft().equal(item.Draft) && len(c.draft.history) == len(history) && slices.Equal(c.files.Peek(), files) && len(c.uploads.Peek()) == 0 {
			return true
		}
		s.warn("准备期间草稿已更新，内容已保留，请重新发送。")
		done(nil)
		return false
	}
	deliver := func() { c.deliver(item, delivery, suggestion == nil, done) }
	c.prepare(command == "/memories", func() {
		switch {
		case !unchanged():
		case !resume && command != "":
			c.runCommand(item, suggestion == nil, done)
		case resume:
			c.resume(done)
		case c.sessionID == "" && c.projectID != s.project.Peek() && c.isTarget():
			// 新任务页选了别的项目：先切过去，失败时草稿原样保留。
			s.selectProject(c.projectID, deliver, done)
		default:
			deliver()
		}
	}, done)
}

// setIsolated 切换新任务的执行位置。发送失败时工作树可能已经建好，改回当前目录要让后台放弃它。
func (c *Composer) setIsolated(isolated bool) {
	if c.isolated.Peek() == isolated {
		return
	}
	c.isolated.Set(isolated)
	if !isolated {
		c.s.client.Run(c.s.fail, "startDraft", c.projectID, nil, true)
	}
}

func (c *Composer) resume(done func(error)) {
	recovery := ui.Untrack(c.state).Recovery
	if recovery == nil || !recovery.CanContinue {
		done(errors.New("当前任务无法继续。"))
		return
	}
	c.failure.Set("")
	c.s.call("run.resume", params{"projectId": c.projectID, "sessionId": c.sessionID}, nil, done)
}

// deliver 交出一条消息，没有送出的内容会回到草稿。
func (c *Composer) deliver(item outgoing, delivery string, consume bool, done func(error)) {
	s := c.s
	in := params{
		"projectId": c.projectID, "text": item.Text, "messageId": item.MessageID, "attachments": append([]Attachment{}, item.Attachments...),
		"capabilities": c.capabilities(), "fastMode": ui.Untrack(c.fastMode),
	}
	memory, tools := c.memory.Peek(), c.tools.Peek()
	if c.sessionID != "" {
		in["sessionId"] = c.sessionID
		tools = nil
	} else {
		// 独立工作树在发送时创建，没有送达时后台留着它给下一次发送用。
		in["isolated"] = c.isolated.Peek()
		if memory != nil {
			in["memory"] = memory
		}
	}
	if delivery != "" {
		in["delivery"] = delivery
	}
	if delivery == "steer" {
		in["expectedRunId"] = ui.Untrack(c.state).RunID
	}
	if s.quick != nil {
		in["window"] = "quick"
		if context := s.quick.promptContext(); context != "" && delivery == "" {
			in["promptContext"] = context
			s.quick.attached.Add(item.MessageID)
		}
	}
	if consume {
		c.draft.reset(draftText{})
		c.files.Set(nil)
		c.waiting.Set(true)
	}
	c.failure.Set("")
	if c.isVisible() && delivery == "" {
		s.addPending(item.MessageID, item.Text, item.Attachments)
		s.toEnd.Set(s.toEnd.Peek() + 1)
	}
	nav := s.nav
	var receipt Receipt
	s.call("send", in, &receipt, func(err error) {
		c.waiting.Set(false)
		if err == nil {
			// 技能手选只作用于这一轮回复，工具选择随会话保存。
			c.skills.Set(nil)
			c.accepted(receipt.SessionID, nav, memory, tools)
			done(nil)
			return
		}
		s.removePending(item.MessageID)
		if bridge.OutcomeUnknown(err) {
			c.unsure.Set(append(slices.Clone(c.unsure.Peek()), item))
			c.verify(item.MessageID)
			done(nil)
			return
		}
		if consume {
			c.reject(item)
		}
		done(err)
	})
}

// capabilities 是这一轮回复可用的工具和技能。
func (c *Composer) capabilities() params {
	return params{"tools": ui.Untrack(c.toolSelection).Tools, "skills": ui.Untrack(c.skillSelection)}
}

func (c *Composer) isVisible() bool {
	return c.projectID == c.s.project.Peek() && c.sessionID == c.s.session.Peek()
}

// fail 说明这份草稿没有发出去。已经去看别的会话时另外提示，回来后仍能看到原因。
func (c *Composer) fail(err error) {
	c.failure.Set(err.Error())
	if !c.isTarget() {
		c.s.warn("有一条消息没有发送成功，内容保留在原来的输入框：" + err.Error())
	}
}

// isTarget 表示输入区仍在显示这份草稿。
func (c *Composer) isTarget() bool {
	return c.s.composers[c.key] == c && ui.Untrack(c.s.composerKey) == c.key
}

// accepted 处理回执。只有用户仍停在发出消息的新会话页时才跟随跳转。
func (c *Composer) accepted(sessionID string, nav int, memory *desk.Personalization, tools *toolSelection) {
	if c.sessionID != "" || sessionID == "" {
		return
	}
	if tools != nil {
		// 创建会话前改过的工具选择，随会话创建写回。
		c.s.saveTools(desk.SessionRef{ProjectID: c.projectID, SessionID: sessionID}, *tools, func() {})
	}
	if c.memory.Peek() == memory {
		c.memory.Set(nil)
	}
	if c.isVisible() && nav == c.s.nav {
		c.move(sessionID)
		c.s.adoptSession(c.projectID, sessionID)
	} else {
		if c.tools.Peek() == tools {
			c.tools.Set(nil)
		}
		c.isolated.Set(false)
	}
}

// move 把新会话的草稿改归正式会话。等待回执期间继续输入的文字、正在上传的附件和输入法状态都留在同一个输入区里。
func (c *Composer) move(sessionID string) {
	key := draftKey(c.projectID, sessionID)
	if c.s.composers[key] != nil {
		return
	}
	if c.s.quick == nil {
		c.s.run("draft.save", params{"key": c.key})
	}
	delete(c.s.composers, c.key)
	c.key, c.sessionID = key, sessionID
	c.s.composers[key] = c
	c.touch()
}

// reject 放回没有送出的内容。草稿为空时直接复原，否则单独保留，不覆盖新输入。
func (c *Composer) reject(item outgoing) {
	if ui.Untrack(c.filled) {
		c.rejected.Set(append(slices.Clone(c.rejected.Peek()), item))
	} else {
		c.draft.reset(item.Draft)
		c.files.Set(item.Attachments)
	}
	c.touch()
}

// takeBack 把最早一条没有送出的消息放回空的输入框。
func (c *Composer) takeBack() {
	items := c.rejected.Peek()
	if len(items) == 0 || ui.Untrack(c.filled) {
		return
	}
	c.rejected.Set(slices.Clone(items[1:]))
	c.draft.reset(items[0].Draft)
	c.files.Set(items[0].Attachments)
	c.touch()
	c.s.focusComposer()
}

func (c *Composer) setChecking(messageID string, checking bool) {
	items := slices.Clone(c.unsure.Peek())
	for i := range items {
		if items[i].MessageID == messageID {
			items[i].Checking = checking
		}
	}
	c.unsure.Set(items)
}

func (c *Composer) verifyUnsure() {
	for _, item := range c.unsure.Peek() {
		c.verify(item.MessageID)
	}
}

// verify 核对一条结果未知的消息是否已经送达，不重发。
func (c *Composer) verify(messageID string) {
	in := params{"projectId": c.projectID, "messageId": messageID}
	if c.sessionID != "" {
		in["sessionId"] = c.sessionID
	}
	nav := c.s.nav
	c.setChecking(messageID, true)
	var result struct {
		State     string `json:"state"`
		SessionID string `json:"sessionId"`
	}
	c.s.call("send.verify", in, &result, func(err error) {
		items := c.unsure.Peek()
		at := slices.IndexFunc(items, func(item outgoing) bool { return item.MessageID == messageID })
		if at < 0 {
			return
		}
		if err != nil {
			c.setChecking(messageID, false)
			return
		}
		c.unsure.Set(slices.Delete(slices.Clone(items), at, at+1))
		if result.State == "accepted" {
			c.accepted(result.SessionID, nav, nil, nil)
			return
		}
		c.reject(items[at])
		c.fail(errors.New("后台没有收到这条消息，内容已放回输入框。"))
	})
}

// EditMessage 把一条历史消息放进输入区修改，原来的草稿保持不变。
func (s *Store) EditMessage(messageID, text string, attachments []Attachment) {
	c := s.currentComposer()
	edit := &editTarget{field: newField(func() {}), MessageID: messageID, Title: text, Attachments: attachments}
	edit.reset(normalize(text, nil))
	c.edit.Set(edit)
	s.focusComposer()
}

func (c *Composer) cancelEdit() {
	c.edit.Set(nil)
	c.s.focusComposer()
}

// submitEdit 用修改后的内容重新生成回复。
func (c *Composer) submitEdit() {
	s, edit := c.s, c.edit.Peek()
	if edit == nil || ui.Untrack(c.blocked) != "" {
		return
	}
	draft := edit.draft()
	text := trimmed(draft.materialize())
	c.working.Set(true)
	finish := func(err error) {
		c.working.Set(false)
		if err != nil && c.edit.Peek() == edit {
			edit.reset(draft)
			c.fail(err)
		}
		s.refocus()
	}
	c.prepare(false, func() {
		if c.edit.Peek() != edit {
			finish(nil)
			return
		}
		edit.reset(draftText{})
		c.failure.Set("")
		var receipt Receipt
		s.call("run.edit", params{
			"projectId": c.projectID, "sessionId": c.sessionID, "messageId": edit.MessageID,
			"text": text, "attachments": append([]Attachment{}, edit.Attachments...), "requestKey": newID(),
			"capabilities": c.capabilities(), "fastMode": ui.Untrack(c.fastMode),
		}, &receipt, func(err error) {
			if err == nil {
				c.skills.Set(nil)
			}
			if err == nil && c.edit.Peek() == edit {
				c.edit.Set(nil)
				s.toEnd.Set(s.toEnd.Peek() + 1)
				if c.isVisible() && receipt.SessionID != c.sessionID {
					s.OpenSession(desk.SessionRef{ProjectID: c.projectID, SessionID: receipt.SessionID})
				}
			}
			finish(err)
		})
	}, finish)
}

// AppendText 在草稿末尾接上一段文字。
func (c *Composer) AppendText(text string) {
	f := ui.Untrack(c.field)
	current := f.draft()
	next := normalize(spaced(current.Value)+text+" ", current.Tokens)
	f.apply(next, len([]rune(next.Value)))
	c.s.focusComposer()
}

// AppendReference 在草稿末尾接上一处引用。
func (c *Composer) AppendReference(r reference) {
	f := ui.Untrack(c.field)
	current := f.draft()
	current.Value = spaced(current.Value)
	end := len([]rune(current.Value))
	if next, caret, ok := insertReference(current, end, end, r); ok {
		f.apply(next, caret)
		c.s.focusComposer()
	}
}

func spaced(text string) string {
	if runes := []rune(text); len(runes) > 0 && !isBlank(runes[len(runes)-1]) {
		return text + " "
	}
	return text
}

// Prefill 在空草稿时填入一段文字；草稿非空时保留原内容并追加，均支持撤销。
func (c *Composer) Prefill(text string) {
	current := c.draft.draft()
	if trimmed(current.Value) == "" {
		next := normalize(text, nil)
		c.draft.apply(next, len([]rune(next.Value)))
		c.s.focusComposer()
		return
	}
	next := normalize(strings.TrimRight(current.Value, "\n")+"\n\n"+text, current.Tokens)
	c.draft.apply(next, len([]rune(next.Value)))
	c.s.focusComposer()
}

func (s *Store) focusComposer() { s.focusInput.Set(s.focusInput.Peek() + 1) }

// refocus 在处理完一次发送后把焦点还给输入框，弹层打开时不抢。
func (s *Store) refocus() {
	if !s.search.open.Peek() {
		s.focusComposer()
	}
}

// AddFiles 把本机文件交给附件服务，字节由适配器读取，不经过界面进程。
func (c *Composer) AddFiles(paths []string, temporary bool) {
	s := c.s
	discard := func(path string) { upload{Path: path, temporary: temporary}.discard() }
	if len(paths) == 0 {
		return
	}
	if reason := ui.Untrack(c.addBlocked); reason != "" {
		s.warn(reason)
		for _, path := range paths {
			discard(path)
		}
		return
	}
	var items []upload
	var skipped []string
	known := func(name string, size int64) bool {
		return slices.ContainsFunc(c.files.Peek(), func(a Attachment) bool { return a.Name == name && a.Size == size }) ||
			slices.ContainsFunc(slices.Concat(c.uploads.Peek(), items), func(u upload) bool { return u.Name == name && u.Size == size })
	}
	for _, path := range paths {
		item := upload{ID: newID(), Name: filepath.Base(path), Path: path, temporary: temporary}
		if info, err := os.Stat(path); err == nil {
			item.Size = info.Size()
		}
		switch {
		case item.Size > maxAttachmentBytes:
			skipped = append(skipped, item.Name+" 超过 50 MB")
		case !temporary && known(item.Name, item.Size):
			skipped = append(skipped, item.Name+" 已经添加")
		default:
			items = append(items, item)
			continue
		}
		discard(path)
	}
	room := maxAttachments - len(c.files.Peek()) - len(c.uploads.Peek())
	if len(items) > 0 && room <= 0 {
		skipped = []string{"最多添加 8 个附件"}
	} else if len(items) > room {
		skipped = append(skipped, "最多添加 8 个附件，已跳过超出部分")
	}
	if len(skipped) > 0 {
		s.warn(strings.Join(skipped, "；") + "。")
	}
	for _, item := range items[min(len(items), max(room, 0)):] {
		discard(item.Path)
	}
	items = items[:min(len(items), max(room, 0))]
	c.uploads.Set(append(slices.Clone(c.uploads.Peek()), items...))
	for _, item := range items {
		c.startUpload(item)
	}
}

// addBlocked 是暂时不能添加附件的原因。
func (c *Composer) addBlocked() string {
	switch {
	case c.state().ExternalAgent:
		return "ACP 暂不发送附件，请提供项目内文件路径。"
	case c.editing():
		return "编辑历史消息时保留原草稿附件"
	case c.projectID == "":
		return "请先打开项目"
	case c.state().Conflict != nil:
		return "会话已在另一个应用中打开"
	case c.busy():
		return "正在处理附件，请稍候"
	}
	return ""
}

func (c *Composer) startUpload(item upload) {
	var saved Attachment
	c.s.call("attachment.add", params{"projectId": c.projectID, "path": item.Path, "consume": item.temporary}, &saved, func(err error) {
		// 上传期间被移除的附件不再加入。
		index := slices.IndexFunc(c.uploads.Peek(), func(u upload) bool { return u.ID == item.ID })
		if index < 0 {
			item.discard()
			return
		}
		next := slices.Clone(c.uploads.Peek())
		if err != nil {
			next[index].Error = err.Error()
			c.uploads.Set(next)
			c.s.fail(err)
			return
		}
		c.uploads.Set(slices.Delete(next, index, index+1))
		item.discard()
		c.files.Set(append(slices.Clone(c.files.Peek()), saved))
		c.touch()
	})
}

func (c *Composer) removeUpload(id string) {
	c.uploads.Set(slices.DeleteFunc(slices.Clone(c.uploads.Peek()), func(u upload) bool {
		if u.ID == id && u.Error != "" {
			u.discard()
		}
		return u.ID == id
	}))
}

// discard 删除粘贴图片用过的临时目录，用户自己的文件不动。
func (u upload) discard() {
	if u.temporary {
		_ = os.Remove(u.Path)
		_ = os.Remove(filepath.Dir(u.Path))
	}
}

func (c *Composer) removeFile(path string) {
	c.files.Set(slices.DeleteFunc(slices.Clone(c.files.Peek()), func(a Attachment) bool { return a.Path == path }))
	c.touch()
}

// mutateQueue 修改排队消息。done 可以为空。
func (c *Composer) mutateQueue(action string, options params, done func(error)) {
	c.s.client.Invoke(func(_ json.RawMessage, err error) {
		if err != nil {
			c.s.fail(err)
		}
		if done != nil {
			done(err)
		}
	}, "mutateQueuedMessage", c.projectID, c.sessionID, action, options)
}
