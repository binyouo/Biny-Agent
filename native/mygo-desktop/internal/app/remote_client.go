package app

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

const remoteUnsupported = "远程客户端暂不支持这个操作，请在主机 Biny 上完成。"

// remoteRetryDelays 是断线后自动重连的间隔，用完后只能手动重连。
var remoteRetryDelays = []time.Duration{3 * time.Second, 6 * time.Second, 12 * time.Second, 24 * time.Second, 30 * time.Second}

// RemoteWindow 是远程窗口能做的窗口动作，测试用空实现代替。
type RemoteWindow struct {
	Focus         func()
	SetTitle      func(string)
	SetFullScreen func(bool)
	NewPage       panels.PageFactory
}

// RemoteClients 管理全部远程窗口。每个窗口各连一台电脑，互不影响。
type RemoteClients struct {
	main    *Store
	backend desk.Backend
	show    func(*RemoteClient) RemoteWindow
	windows []*RemoteClient
}

// NewRemoteClients 在后台要求打开远程窗口时调用 show 建立窗口。
func NewRemoteClients(main *Store, backend desk.Backend, show func(*RemoteClient) RemoteWindow) *RemoteClients {
	c := &RemoteClients{main: main, backend: backend, show: show}
	main.client.On("remoteClientWindow", func(request struct{ Link string }) { c.open(request.Link) })
	return c
}

func (c *RemoteClients) open(link string) {
	// 同一台电脑已有窗口时直接用它。后台重启后也会再次要求打开上次的电脑。
	for _, window := range c.windows {
		if window.link == link {
			window.window.Focus()
			return
		}
	}
	window := newRemoteClient(c, link)
	c.windows = append(c.windows, window)
	window.window = c.show(window)
	window.connect(0)
}

// OnEvent 把推送交给对应的窗口。
func (c *RemoteClients) OnEvent(body json.RawMessage) {
	var head struct{ Type, Window, ProjectID string }
	if len(c.windows) == 0 || json.Unmarshal(body, &head) != nil {
		return
	}
	for _, window := range slices.Clone(c.windows) {
		switch head.Type {
		case "remote":
			if window.id == head.Window {
				window.receive(body)
			}
		case "timeline", "session":
			if strings.HasPrefix(head.ProjectID, window.projectID("")) {
				window.chat.OnEvent(body)
			}
		}
	}
}

func (c *RemoteClients) OnPhase(phase bridge.Phase) {
	for _, window := range c.windows {
		window.onPhase(phase)
	}
}

func (c *RemoteClients) Close() {
	for _, window := range slices.Clone(c.windows) {
		window.Close()
	}
}

type remoteComputer struct {
	HostName, Relay   string
	Direct, ScreenRTC bool
}

type remotePageKind int

const (
	remoteProjects remotePageKind = iota
	remoteSessions
	remoteChat
)

type remoteProject struct{ ID, Name, Path string }

type remoteSession struct{ ID, Title string }

// remotePage 是当前停留的页面。电脑画面盖在它上面，返回后还在原处。
type remotePage struct {
	kind             remotePageKind
	project          remoteProject
	sessionID, title string
}

// remoteList 是主机上的一份列表，loaded 之前没有内容可显示。
type remoteList[T comparable] struct {
	items        *ui.Signal[[]T]
	loaded, busy *ui.Signal[bool]
	err, cursor  *ui.Signal[string]
	seq          int
}

func newRemoteList[T comparable]() *remoteList[T] {
	return &remoteList[T]{items: ui.NewSignalFunc[[]T](nil, slices.Equal), loaded: ui.NewSignal(false), busy: ui.NewSignal(false), err: ui.NewSignal(""), cursor: ui.NewSignal("")}
}

func (l *remoteList[T]) reset() {
	l.seq++
	l.items.Set(nil)
	l.loaded.Set(false)
	l.busy.Set(false)
	l.err.Set("")
	l.cursor.Set("")
}

// RemoteClient 是一个连着另一台电脑的窗口。配对链接只留在内存里，关窗即清除。
type RemoteClient struct {
	owner  *RemoteClients
	chat   *Store
	window RemoteWindow
	id     string
	link   string

	input      *ui.Signal[string]
	paired     *ui.Signal[bool]
	online     *ui.Signal[bool]
	connecting *ui.Signal[bool]
	host       *ui.Signal[remoteComputer]
	pairError  *ui.Signal[string]
	// reason 是断线原因，连着时为空。
	reason    *ui.Signal[string]
	scheduled *ui.Signal[bool]
	retry     *time.Timer
	// attempt 随每次连接和断开递增，迟到的结果据此丢弃。
	attempt int

	confirming   *ui.Signal[bool]
	confirmTimer *time.Timer

	page     *ui.Signal[remotePage]
	projects *remoteList[remoteProject]
	sessions *remoteList[remoteSession]
	draft    *ui.Signal[string]
	// drafts 是各会话还没发出去的文字，只留在内存里。
	drafts  map[desk.SessionRef]string
	sending *ui.Signal[bool]
	problem *ui.Signal[string]
	screen  *ui.Signal[*remoteScreen]
	full    *ui.Signal[bool]
}

func newRemoteClient(owner *RemoteClients, link string) *RemoteClient {
	main := owner.main
	r := &RemoteClient{
		owner: owner, id: newID(), link: link,
		input: ui.NewSignal(link), paired: ui.NewSignal(false), online: ui.NewSignal(false), connecting: ui.NewSignal(false),
		host: ui.NewSignal(remoteComputer{}), pairError: ui.NewSignal(""), reason: ui.NewSignal(""), scheduled: ui.NewSignal(false),
		confirming: ui.NewSignal(false), page: ui.NewSignal(remotePage{}), projects: newRemoteList[remoteProject](), sessions: newRemoteList[remoteSession](),
		draft: ui.NewSignal(""), drafts: map[desk.SessionRef]string{}, sending: ui.NewSignal(false), problem: ui.NewSignal(""), screen: ui.NewSignal[*remoteScreen](nil), full: ui.NewSignal(false),
	}
	platform := main.platform
	platform.Notify, platform.ActivityState = nil, nil
	platform.NewPage = nil
	if main.platform.NewPage != nil {
		platform.NewPage = r.newPage
	}
	r.chat = NewStore(remoteBackend{owner.backend}, main.prefs, platform, main.post)
	r.chat.remote = true
	r.chat.follow(main)
	return r
}

// newPage 让网页内容建在这个窗口里，而不是主窗口。
func (r *RemoteClient) newPage(options mygo.WebViewOptions) (*mygo.WebView, error) {
	return r.window.NewPage(options)
}

// Close 在窗口关闭时断开并清除全部内容。主机上的任务继续运行。
func (r *RemoteClient) Close() {
	if r.chat.client.Closed() {
		return
	}
	r.leaveScreen()
	r.drop()
	r.chat.Close()
	r.owner.windows = slices.DeleteFunc(r.owner.windows, func(window *RemoteClient) bool { return window == r })
}

// projectID 把主机上的项目编号换成本机不会用到的编号，后台据此找到对应的窗口。
func (r *RemoteClient) projectID(host string) string { return "remote:" + r.id + ":" + host }

// remoteBackend 让聊天区在远程会话上照常工作：远程协议提供的操作原样交给后台，其余的给出说明。
type remoteBackend struct{ desk.Backend }

func (b remoteBackend) Call(ctx context.Context, op string, in, out any) error {
	switch op {
	case "remote.connect", "remote.request", "remote.screen", "remote.page",
		"session.open", "session.close", "session.resync", "session.earlier", "send", "run.stop", "permission.resolve", "question.answer",
		"item.detail", "item.widget", "item.images", "item.output", "turn.text", "change.read", "render.diagram", "render.pattern":
		return b.Backend.Call(ctx, op, in, out)
	case "composer.catalog", "activity.summary":
		// 切换会话时顺带读取的附加信息，远程会话里没有。
		return nil
	case "desktop":
		if method := in.(map[string]any)["method"]; method == "recipeSuggestions" || method == "planProjection" {
			return nil
		}
	}
	return errors.New(remoteUnsupported)
}

// pair 用输入框里的链接连接。
func (r *RemoteClient) pair() {
	link := strings.TrimSpace(r.input.Peek())
	if link == "" || r.connecting.Peek() {
		return
	}
	r.link = link
	r.connect(0)
}

// connect 发起一次连接，失败后按第 next 个间隔再试，0 表示不自动重试。
func (r *RemoteClient) connect(next int) {
	r.stopRetry()
	if r.link == "" {
		return
	}
	r.attempt++
	attempt := r.attempt
	r.pairError.Set("")
	r.connecting.Set(true)
	if r.owner.main.phase.Peek() != bridge.Ready {
		// 后台就绪后由 onPhase 接着连接。
		return
	}
	r.chat.call("remote.connect", params{"window": r.id, "link": r.link}, nil, func(err error) {
		if attempt != r.attempt {
			return
		}
		r.connecting.Set(false)
		switch {
		case err == nil:
		case r.paired.Peek():
			r.reason.Set(err.Error())
			r.schedule(next)
		default:
			r.link = ""
			r.pairError.Set(err.Error())
		}
	})
}

func (r *RemoteClient) stopRetry() {
	r.scheduled.Set(false)
	if r.retry != nil {
		r.retry.Stop()
		r.retry = nil
	}
}

func (r *RemoteClient) schedule(next int) {
	r.stopRetry()
	if next < 1 || next > len(remoteRetryDelays) {
		return
	}
	r.scheduled.Set(true)
	var timer *time.Timer
	timer = time.AfterFunc(remoteRetryDelays[next-1], func() {
		r.chat.client.Post(func() {
			if timer == r.retry {
				r.connect(next + 1)
			}
		})
	})
	r.retry = timer
}

func (r *RemoteClient) onPhase(phase bridge.Phase) {
	switch phase {
	case bridge.Ready:
		if r.link != "" {
			r.connect(1)
		}
	case bridge.Restarting, bridge.Failed:
		// 连接随后台进程一起结束，进行中的请求都会得到明确失败。
		r.attempt++
		r.stopRetry()
		r.chat.stopping.Set("")
		message := firstOf(r.owner.main.phaseError.Peek(), "本机 Biny 后台正在重启。")
		r.connecting.Set(phase == bridge.Restarting && r.link != "")
		if r.paired.Peek() {
			r.lost(message)
		} else if phase == bridge.Failed {
			r.pairError.Set(message)
		}
	}
}

func (r *RemoteClient) receive(body json.RawMessage) {
	var event struct {
		remoteComputer
		Kind, Reason, Message, Method, Error string
		Key                                  *int
		Push, Result                         json.RawMessage
	}
	// 断开以后还在路上的推送不再属于这个窗口。
	if r.link == "" || json.Unmarshal(body, &event) != nil {
		return
	}
	switch event.Kind {
	case "connected":
		r.host.Set(event.remoteComputer)
		r.connected()
	case "closed":
		if r.paired.Peek() {
			r.lost(event.Reason)
			// 正在重连时由那次连接的结果决定下一步。
			if !r.connecting.Peek() {
				r.schedule(1)
			}
		}
	case "error":
		r.problem.Set(event.Message)
	case "screen", "reply":
		screen := r.screen.Peek()
		if screen == nil {
			return
		}
		if event.Kind == "screen" {
			screen.push(event.Push)
		} else {
			screen.reply(event.Key, event.Method, event.Result, event.Error)
		}
	}
}

// connected 在连上或换了线路后执行。主机上的会话选择和画面随旧通道结束，当前页面要重新读取。
func (r *RemoteClient) connected() {
	r.stopRetry()
	if !r.paired.Peek() {
		r.paired.Set(true)
		r.input.Set("")
	}
	r.reason.Set("")
	r.online.Set(true)
	if screen := r.screen.Peek(); screen != nil {
		screen.disconnected()
	}
	switch r.page.Peek().kind {
	case remoteProjects:
		r.loadProjects()
	case remoteSessions:
		r.loadSessions("")
	case remoteChat:
		r.refresh()
	}
}

func (r *RemoteClient) lost(reason string) {
	r.online.Set(false)
	r.reason.Set(firstOf(reason, "与主机的连接已断开。"))
	if screen := r.screen.Peek(); screen != nil {
		screen.disconnected()
	}
}

func (r *RemoteClient) askDisconnect() {
	r.confirming.Set(true)
	var timer *time.Timer
	timer = time.AfterFunc(5*time.Second, func() {
		r.chat.client.Post(func() {
			if timer == r.confirmTimer {
				r.keep()
			}
		})
	})
	r.confirmTimer = timer
}

func (r *RemoteClient) keep() {
	if r.confirmTimer != nil {
		r.confirmTimer.Stop()
		r.confirmTimer = nil
	}
	r.confirming.Set(false)
}

// drop 结束连接，不再自动重连。
func (r *RemoteClient) drop() {
	r.attempt++
	r.stopRetry()
	r.keep()
	r.link = ""
	r.connecting.Set(false)
	r.online.Set(false)
	// 窗口关闭后自己的请求会被放弃，断开要由主窗口送出。
	r.owner.main.client.Op("remote.disconnect", params{"window": r.id}, nil, nil)
}

// disconnect 断开并回到配对页。
func (r *RemoteClient) disconnect() {
	r.leaveScreen()
	r.closeChat()
	r.drop()
	clear(r.drafts)
	r.paired.Set(false)
	r.reason.Set("")
	r.host.Set(remoteComputer{})
	r.page.Set(remotePage{})
	r.projects.reset()
	r.sessions.reset()
}

func (r *RemoteClient) back() {
	if r.screen.Peek() != nil {
		r.leaveScreen()
		return
	}
	switch page := r.page.Peek(); page.kind {
	case remoteChat:
		r.closeChat()
		r.openProject(page.project)
	case remoteSessions:
		// 正在新建的会话迟到时不再打开，下次进列表能看到它。
		r.sessions.seq++
		r.page.Set(remotePage{})
		r.loadProjects()
	}
}

func (r *RemoteClient) request(input params, out any, done func(error)) {
	r.chat.call("remote.request", params{"window": r.id, "input": input}, out, done)
}

func (r *RemoteClient) loadProjects() {
	list := r.projects
	list.seq++
	seq := list.seq
	list.err.Set("")
	if !r.online.Peek() {
		return
	}
	var page struct{ Items []remoteProject }
	r.request(params{"method": "projects"}, &page, func(err error) {
		if seq != list.seq {
			return
		}
		if err != nil {
			list.err.Set(err.Error())
			return
		}
		list.items.Set(page.Items)
		list.loaded.Set(true)
	})
}

func (r *RemoteClient) openProject(project remoteProject) {
	r.sessions.reset()
	r.page.Set(remotePage{kind: remoteSessions, project: project})
	r.loadSessions("")
}

// loadSessions 读取会话列表，cursor 不为空时接在已有内容后面。
func (r *RemoteClient) loadSessions(cursor string) {
	list := r.sessions
	if !r.online.Peek() {
		return
	}
	list.seq++
	seq := list.seq
	list.err.Set("")
	list.busy.Set(true)
	input := params{"method": "sessions", "projectId": r.page.Peek().project.ID}
	if cursor != "" {
		input["cursor"] = cursor
	}
	var page struct {
		Items      []remoteSession
		NextCursor string
	}
	r.request(input, &page, func(err error) {
		if seq != list.seq {
			return
		}
		list.busy.Set(false)
		if err != nil {
			list.err.Set(err.Error())
			return
		}
		items := page.Items
		if cursor != "" {
			items = slices.Clone(list.items.Peek())
			for _, item := range page.Items {
				if !slices.ContainsFunc(items, func(known remoteSession) bool { return known.ID == item.ID }) {
					items = append(items, item)
				}
			}
		}
		list.items.Set(items)
		list.cursor.Set(page.NextCursor)
		list.loaded.Set(true)
	})
}

func (r *RemoteClient) createSession() {
	list := r.sessions
	if list.busy.Peek() || !r.online.Peek() {
		return
	}
	list.seq++
	seq := list.seq
	list.err.Set("")
	list.busy.Set(true)
	var created struct{ SessionID string }
	project := r.page.Peek().project
	r.request(params{"method": "create", "projectId": project.ID}, &created, func(err error) {
		if seq != list.seq {
			return
		}
		list.busy.Set(false)
		if err != nil {
			list.err.Set(err.Error())
			return
		}
		r.openSession(project, remoteSession{ID: created.SessionID, Title: "新会话"})
	})
}

func (r *RemoteClient) openSession(project remoteProject, session remoteSession) {
	// 途中的列表读取不再需要，返回时重新读取。
	r.sessions.seq++
	ref := desk.SessionRef{ProjectID: r.projectID(project.ID), SessionID: session.ID}
	r.draft.Set(r.drafts[ref])
	r.problem.Set("")
	r.page.Set(remotePage{kind: remoteChat, project: project, sessionID: session.ID, title: session.Title})
	r.chat.useWorkspace(desk.Workspace{Project: desk.Project{ID: ref.ProjectID, Name: project.Name, Path: project.Path}})
	r.chat.OpenSession(ref)
}

func (r *RemoteClient) closeChat() {
	if r.page.Peek().kind != remoteChat {
		return
	}
	r.drafts[r.viewing()] = r.draft.Peek()
	r.chat.begin(desk.SessionRef{})
	r.chat.finish(r.chat.nav)
	r.chat.showDraft()
}

// viewing 是当前页面的会话，内容还没到齐时也有值。
func (r *RemoteClient) viewing() desk.SessionRef {
	page := r.page.Peek()
	return desk.SessionRef{ProjectID: r.projectID(page.project.ID), SessionID: page.sessionID}
}

// refresh 重新打开当前会话，已显示的内容保留到新内容到达。
func (r *RemoteClient) refresh() {
	r.problem.Set("")
	target := r.viewing()
	if r.chat.here() != target {
		r.chat.OpenSession(target)
		return
	}
	r.chat.nav++
	r.chat.finish(r.chat.nav)
	r.chat.reopen()
}

// send 发送草稿。主机收下之前草稿一直保留，结果不明时由用户刷新确认，不自动重发。
func (r *RemoteClient) send() {
	text := strings.TrimSpace(r.draft.Peek())
	if text == "" || !ui.Untrack(r.canSend) {
		return
	}
	r.sending.Set(true)
	r.problem.Set("")
	draft, here, title := r.draft.Peek(), r.chat.here(), r.page.Peek().title
	in := r.chat.target()
	in["text"], in["messageId"] = text, newID()
	r.chat.call("send", in, nil, func(err error) {
		r.sending.Set(false)
		if here != r.viewing() {
			if err != nil {
				r.chat.warn("「" + title + "」里的消息没有发送成功，文字还在那个会话的输入框：" + err.Error())
			} else if r.drafts[here] == draft {
				delete(r.drafts, here)
			}
			return
		}
		if err != nil {
			r.problem.Set(err.Error())
			return
		}
		if r.draft.Peek() == draft {
			r.draft.Set("")
		}
		r.chat.toEnd.Set(r.chat.toEnd.Peek() + 1)
	})
}

func (r *RemoteClient) canSend() bool {
	return r.online.Get() && !r.sending.Get() && r.chat.session.Get() != "" && !r.chat.loading.Get() && !r.chat.state.Get().Busy
}

func (r *RemoteClient) openScreen() {
	if r.screen.Peek() == nil && r.online.Peek() {
		r.screen.Set(newRemoteScreen(r))
	}
}

// leaveScreen 离开时结束画面，对方电脑随即撤掉「正在查看」的提示。
func (r *RemoteClient) leaveScreen() {
	screen := r.screen.Peek()
	if screen == nil {
		return
	}
	screen.close()
	r.screen.Set(nil)
	if r.full.Peek() {
		r.window.SetFullScreen(false)
	}
}

// FullScreenChanged 报告窗口进入或离开全屏。
func (r *RemoteClient) FullScreenChanged(on bool) { r.full.Set(on) }

func (r *RemoteClient) title() string {
	if name := r.host.Get().HostName; name != "" {
		return "Biny 远程 · " + name
	}
	return "Biny 远程"
}
