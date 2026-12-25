package app

import (
	"encoding/json"
	"maps"
	"reflect"
	"slices"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/settings"
)

// Platform 是需要系统窗口参与的动作，测试用空实现代替。
type Platform struct {
	Shared  bool
	NewPage panels.PageFactory
	// WindowOrigin 是主窗口内容区左上角在屏幕上的位置。
	WindowOrigin func() (x, y float32)
	ChooseFiles  func(done func([]string))
	OpenURL      func(string)
	RevealPath   func(string)
	// Quit 走一遍正常的退出流程，有任务在运行时会先询问。
	Quit func()
	// Notify 在窗口不在前台时发一条系统通知，sound 为真时带系统提示音，点按后执行 open。
	Notify func(title, body string, sound bool, open func())
	// OpenAtLogin 读取和设置登录时打开，没有这项能力时为空。
	OpenAtLogin    func() bool
	SetOpenAtLogin func(bool) error
	// ActivityState 更新菜单栏里 Computer History 的状态，没有菜单栏图标时为空。
	ActivityState func(state string)
	// Speak 用系统语音朗读文本，并返回停止函数。
	Speak func(text string, done func()) (stop func())
	// CaptureWindow 拍下主窗口当前的画面，结果是 PNG，可能在后台线程回调。
	CaptureWindow func(done func(png []byte, err error))
	// CaptureSettings 拍下设置窗口，其余与 CaptureWindow 相同。
	CaptureSettings func(done func(png []byte, err error))
	// Settings 控制设置所在的独立窗口。
	Settings SettingsWindow
	// CaptureBackgrounds 是截图背景图所在的目录。
	CaptureBackgrounds string
	// TextReader 是本机文字识别程序的路径，为空时截图不识别邮箱。
	TextReader string
	// Window 执行适配器转来的窗口请求，例如打开系统文件面板。
	Window func(action string, params json.RawMessage, done func(result any, err error))
}

// SettingsWindow 是设置窗口的显示与关闭，ShowMain 显示主窗口。没有窗口系统时都可以为空。
type SettingsWindow struct {
	ShowMain, Show, Hide func()
	Edited               func(bool)
}

// Row 是时间线的一行。整行变化写 data，正文增量只写 text，互不牵连。
type Row struct {
	selection      *ui.Signal[activitySelection]
	bulkOpen       *ui.Signal[*bool]
	activityTitle  *ui.Signal[string]
	summaryRequest *string
	Key            string
	Kind           string
	data           *ui.Signal[RowData]
	text           *ui.Signal[string]
	done           *ui.Signal[bool]
}

func newRow(data RowData) *Row {
	return &Row{activityTitle: ui.NewSignal(""), bulkOpen: ui.NewSignal[*bool](nil), Key: data.Key, Kind: data.Kind, data: ui.NewSignalFunc(data, nil), text: ui.NewSignal(data.Text), done: ui.NewSignal(data.Done)}
}

func (r *Row) update(data RowData) {
	if key := r.summaryRequest; key != nil && (*key != data.Header.SummaryAnchor || data.Live || !data.Header.SummaryReady) {
		r.summaryRequest = nil
		r.activityTitle.Set("")
	}
	r.data.Set(data)
	r.text.Set(data.Text)
	r.done.Set(data.Done)
}

type params map[string]any

// slowStart 之后后台还没就绪才显示提示，正常启动不闪出文字。
var slowStart = 3 * time.Second

// Store 是界面的全部状态，只在界面线程读写。窗口关闭后它继续存在，重开窗口直接沿用。
type Store struct {
	browserLinks                             bool
	toolDetailExpansion                      *ui.Signal[string]
	showEditDiffPreview                      *ui.Signal[bool]
	showTokens, collapseThinking, dollarMath *ui.Signal[bool]
	historyBusy                              *ui.Signal[bool]
	branching                                map[desk.SessionRef]bool
	earlierBusy                              *ui.Signal[bool]
	client                                   *desk.Client
	prefs                                    *desk.Prefs
	shell                                    desk.Shell
	platform                                 Platform
	post                                     func(func())
	speakingKey                              *ui.Signal[string]
	speechStop                               func()
	speechGeneration                         uint64
	referenceRequest                         int
	referenceTarget                          *ui.Signal[sourceLocation]
	recipeNotices                            *ui.Signal[[]recipeNotice]
	skillExtraction                          *ui.Signal[*skillExtractionState]
	limitDismissed                           *ui.Signal[string]
	handledRecipes                           map[string]bool
	projects                                 *projectSuggestions
	runtime                                  *runtimeView
	delivery                                 *deliveryView
	capture                                  *captureEditor
	// launches 是启动参数和系统链接要打开的内容，首次读取完成后依次执行。
	booted   bool
	launches []func()
	// quick 不为空表示这是快速对话里的会话，不是主窗口。
	quick *QuickChat
	// remote 表示这是远程窗口里的会话：内容在另一台电脑上，只能查看、发送、停止、授权和回答。
	remote bool

	phase      *ui.Signal[bridge.Phase]
	phaseError *ui.Signal[string]
	// bootError 是后台已经启动、但读不出设置或项目时的原因。
	bootError *ui.Signal[string]
	// connecting 是标题栏里的连接提示，后台就绪或启动正常时为空。
	connecting *ui.Signal[string]
	notices    *kit.Notices
	version    string

	catalog   *catalog
	project   *ui.Signal[string]
	workspace *ui.Signal[desk.Workspace]
	// session 为空表示新任务页。
	session *ui.Signal[string]
	// draftProject 是新任务页选中的目标项目，空值表示当前项目。
	draftProject *ui.Signal[string]
	heroStart    *ui.Signal[bool]
	pending      *ui.Signal[desk.SessionRef]
	going        *navigation
	// nav 随每次导航递增，迟到的结果据此丢弃。
	nav int

	personal     *ui.Signal[*personalUI]
	personalPath string
	personalMain *ui.Signal[desk.SessionRef]
	presence     presence

	// clock 每分钟递增一次，让相对时间保持准确。
	clock *ui.Signal[int]
	// focusInput 递增时把键盘焦点移到输入区。
	focusInput *ui.Signal[int]
	// toEnd 递增时时间线回到末尾：自己刚发出的消息应当看得见。
	toEnd *ui.Signal[int]

	state       *ui.Signal[SessionState]
	rows        *ui.Signal[[]*Row]
	rowIndex    map[string]*Row
	pendingRows []*Row
	view, seq   int
	resyncing   bool
	hasEarlier  *ui.Signal[bool]
	loading     *ui.Signal[bool]

	expanded  *ui.Set[string]
	details   map[string]*detail
	forms     map[string]*questionForm
	approvals map[string]*approvalForm
	diagrams  map[string]diagramPicture
	// diagramNetwork 记下用户已允许联网加载图标的图表。
	diagramNetwork map[string]bool
	// deadReferences 是已经找不到目标的本地引用，checkedReferences 是核对过的。
	deadReferences    *ui.Set[string]
	checkedReferences map[string]bool
	math              *mathPress
	// remoteImages 是读者点开过的联网图片，imageSizes 是图片的原始尺寸。
	remoteImages map[string]chatPicture
	imageSizes   map[string]ui.Size
	stopping     *ui.Signal[string]
	stopAsked    string
	composers    map[string]*Composer
	tools        *ui.Signal[composerCatalog]
	slashResult  *ui.Signal[*slashResult]
	compactions  *compactions
	// editQueued 递增时就地修改最后一条排队消息。
	editQueued      *ui.Signal[int]
	dismissedTasks  *ui.Signal[string]
	mcpExpanded     *ui.Signal[bool]
	collapsedModels *ui.Set[string]
	favoriteModels  *ui.Signal[[]string]
	pictures        map[string]*picture
	// inspectReference 在右侧面板查看一处引用。
	inspectReference func(uri, projectID string)
	model            modelSwitch
	fastDefault      *ui.Signal[bool]

	theme                     *ui.Signal[string]
	side                      *sidebar
	panels                    *panels.Panels
	settings                  *settings.Center
	settingsNotices           *kit.Notices
	renderMarkdown, streaming *ui.Signal[bool]
	search                    *search
	pointer                   *ui.Signal[kit.PointerAt]
	dialogs                   *dialogs
	branches                  *branches
	suggest                   suggestions
	systemDark                bool
	plan                      *ui.Signal[*PlanProjection]
	planBusy                  *ui.Signal[bool]
	planTimer                 *time.Timer
	planSeq                   int
	goalOpen                  *ui.Signal[bool]
	goalEdit                  *ui.Signal[*goalEdit]
	goalText                  *ui.Signal[string]
	goalSaving                *ui.Signal[bool]
	goalErr                   *ui.Signal[string]
}

type detail struct {
	latest   ActivityItem
	revision string
	loading  bool
	value    *ui.Signal[ItemDetail]
	// state 是 loading、ready 或读取失败的原因。
	state *ui.Signal[string]
}

func (d *detail) failed() bool { state := d.state.Get(); return state != "loading" && state != "ready" }

func NewStore(backend desk.Backend, prefs *desk.Prefs, platform Platform, post func(func())) *Store {
	s := &Store{
		client: desk.NewClient(backend, post), prefs: prefs, platform: platform, post: post, speakingKey: ui.NewSignal(""),
		recipeNotices: ui.NewSignalFunc[[]recipeNotice](nil, nil), skillExtraction: ui.NewSignal[*skillExtractionState](nil), limitDismissed: ui.NewSignal(""),
		phase: ui.NewSignal(bridge.Starting), phaseError: ui.NewSignal(""), connecting: ui.NewSignal(""), notices: kit.NewNotices(),
		project: ui.NewSignal(""), workspace: ui.NewSignalFunc(desk.Workspace{}, nil), session: ui.NewSignal(""), draftProject: ui.NewSignal(""),
		heroStart: ui.NewSignal(false), pending: ui.NewSignal(desk.SessionRef{}), personalMain: ui.NewSignal(desk.SessionRef{}), personal: ui.NewSignal[*personalUI](nil),
		referenceTarget: ui.NewSignal(sourceLocation{}), showTokens: ui.NewSignal(true), toolDetailExpansion: ui.NewSignal("auto"), showEditDiffPreview: ui.NewSignal(true), collapseThinking: ui.NewSignal(true), dollarMath: ui.NewSignal(true), clock: ui.NewSignal(0), focusInput: ui.NewSignal(0), toEnd: ui.NewSignal(0),
		state: ui.NewSignalFunc(SessionState{}, nil), rows: ui.NewSignalFunc[[]*Row](nil, slices.Equal),
		historyBusy: ui.NewSignal(false), branching: map[desk.SessionRef]bool{}, earlierBusy: ui.NewSignal(false),
		rowIndex: map[string]*Row{}, hasEarlier: ui.NewSignal(false), loading: ui.NewSignal(true),
		expanded: ui.NewSet[string](), details: map[string]*detail{}, forms: map[string]*questionForm{}, approvals: map[string]*approvalForm{}, diagrams: map[string]diagramPicture{},
		diagramNetwork: map[string]bool{}, deadReferences: ui.NewSet[string](), checkedReferences: map[string]bool{},
		stopping: ui.NewSignal(""), composers: map[string]*Composer{}, theme: ui.NewSignal("system"),

		renderMarkdown: ui.NewSignal(true), streaming: ui.NewSignal(true), pointer: ui.NewSignal(kit.PointerAt{}), dialogs: newDialogs(),
		plan: ui.NewSignal[*PlanProjection](nil), planBusy: ui.NewSignal(false),
		goalOpen: ui.NewSignal(false), goalEdit: ui.NewSignal[*goalEdit](nil), goalText: ui.NewSignal(""), goalSaving: ui.NewSignal(false), goalErr: ui.NewSignal(""),
	}
	s.notices.Reveal = platform.RevealPath
	s.shell = desk.Shell{Client: s.client, Prefs: prefs, Tell: s.tell, Fail: s.fail, Saved: s.notices.Saved, OpenURL: platform.OpenURL, RevealPath: platform.RevealPath, ChooseFiles: platform.ChooseFiles}
	s.tools = ui.NewSignalFunc(composerCatalog{}, nil)
	s.slashResult, s.bootError = ui.NewSignal[*slashResult](nil), ui.NewSignal("")
	s.compactions = newCompactions(s)
	s.editQueued, s.dismissedTasks, s.mcpExpanded = ui.NewSignal(0), ui.NewSignal(""), ui.NewSignal(false)
	s.collapsedModels, s.pictures = ui.NewSet[string](), map[string]*picture{}
	s.favoriteModels = ui.NewSignalFunc(savedFavoriteModels(prefs), slices.Equal)
	s.model.pending = ui.NewSignal[*desk.ModelSelection](nil)
	s.fastDefault = ui.NewSignal(prefs.Bool(fastModePref))
	s.catalog = newCatalog(s)
	s.side = newSidebar(s)
	s.settings = s.newSettings()
	s.panels = s.newPanels()
	s.search = newSearch(s)
	s.branches = newBranches(s)
	s.suggest.list = ui.NewSignalFunc[[]string](nil, slices.Equal)
	s.client.On("appearanceChanged", s.useAppearance)
	s.listenNativeServices()
	s.listenChatNotices()
	s.listenPresence()
	s.handledRecipes, s.projects, s.runtime = map[string]bool{}, newProjectSuggestions(s), newRuntimeView(s)
	s.delivery = newDeliveryView(s)
	s.capture = newCaptureEditor(s)
	s.math = newMathPress(s)
	s.remoteImages, s.imageSizes = map[string]chatPicture{}, map[string]ui.Size{}
	s.client.On("notify", s.notify)
	// 网页浮窗属于后台进程，在那里按 ⌘Q 由后台转告。
	s.client.On("quitRequested", func(json.RawMessage) { platform.Quit() })
	s.watchActivity()
	s.client.On("applicationImportsChanged", func(change struct {
		Projects []struct {
			ProjectID  string
			SessionIDs []string
		}
		SettingsChanged, MCPChanged bool
	}) {
		for _, project := range change.Projects {
			s.catalog.Refresh(project.ProjectID, "", project.SessionIDs...)
		}
		if change.SettingsChanged && s.project.Peek() != "" {
			s.RefreshProject(s.project.Peek())
		}
		if change.MCPChanged {
			s.loadTools()
		}
	})
	return s
}

// Close 放弃等待中的调用。之后到达的结果不再写入界面状态。
func (s *Store) Close() {
	s.cancelPlanTimer()
	s.stopSpeech()
	s.panels.Dispose()
	s.client.Close()
}

func (s *Store) call(op string, in, out any, done func(error)) { s.client.Op(op, in, out, done) }

// run 执行只需要报告失败的操作。
func (s *Store) run(op string, in any) {
	s.call(op, in, nil, func(err error) {
		if err != nil {
			s.fail(err)
		}
	})
}

func (s *Store) fail(err error)      { s.warn(err.Error()) }
func (s *Store) warn(message string) { s.notices.Error(message) }
func (s *Store) tell(message string) { s.notices.Info(message) }

// OnPhase 处理适配器进程状态变化。
func (s *Store) OnPhase(phase bridge.Phase, err error) {
	s.phase.Set(phase)
	if err != nil {
		s.phaseError.Set(err.Error())
	}
	s.connecting.Set("")
	switch phase {
	case bridge.Starting:
		time.AfterFunc(slowStart, func() {
			s.client.Post(func() {
				if s.phase.Peek() == bridge.Starting {
					s.connecting.Set("正在启动后台…")
				}
			})
		})
	case bridge.Ready:
		s.phaseError.Set("")
		s.SetSystemDark(s.systemDark)
		s.panels.Restarted()
		s.bootstrap()
	case bridge.Restarting, bridge.Failed:
		// 断线期间的停止、审批都会得到明确失败；运行事实等重连后重新读取。
		s.stopping.Set("")
		if phase == bridge.Restarting {
			s.connecting.Set("连接中断，正在重新连接…")
		}
	}
}

// OnEvent 处理适配器推送。
func (s *Store) OnEvent(body json.RawMessage) {
	var head struct {
		Type      string          `json:"type"`
		ProjectID string          `json:"projectId"`
		SessionID string          `json:"sessionId"`
		ID        string          `json:"id"`
		Action    string          `json:"action"`
		Params    json.RawMessage `json:"params"`
		Method    string          `json:"method"`
		Payload   json.RawMessage `json:"payload"`
	}
	if json.Unmarshal(body, &head) != nil {
		return
	}
	// 正在打开的会话先攒着，到齐后一次显示。
	going := s.going
	if going != nil && going.target != (desk.SessionRef{ProjectID: head.ProjectID, SessionID: head.SessionID}) {
		going = nil
	}
	switch head.Type {
	case "timeline":
		var frame TimelineFrame
		if json.Unmarshal(body, &frame) != nil {
			return
		}
		if going != nil {
			if frame.Reset {
				going.frames = nil
			}
			if frame.Reset || len(going.frames) > 0 {
				going.frames = append(going.frames, frame)
			}
			s.arrive(going)
			return
		}
		s.applyTimeline(frame)
		if frame.Reset && s.isCurrent(frame.ProjectID, frame.SessionID) {
			s.schedulePlan()
		}
	case "session":
		var state SessionState
		if json.Unmarshal(body, &state) != nil {
			return
		}
		if going != nil {
			going.state = &state
			return
		}
		if s.isCurrent(state.ProjectID, state.SessionID) {
			if !state.Busy || state.RunID != s.stopping.Peek() {
				s.stopping.Set("")
			}
			if state.ResourceRevision != s.state.Peek().ResourceRevision {
				s.loadTools()
			}
			// 发送时后台正忙会改为排队，消息已经列在队列里，不再显示「正在发送」。
			for _, queued := range state.Queued {
				s.removePending(queued.MessageID)
			}
			s.state.Set(state)
		}
	case "delivery":
		s.delivery.receive(desk.SessionRef{ProjectID: head.ProjectID, SessionID: head.SessionID}, body)
	case "plan":
		if s.isCurrent(head.ProjectID, head.SessionID) {
			s.schedulePlan()
		}
	case "sidebar":
		if p := s.personal.Peek(); p != nil {
			p.schedule()
		}
		s.catalog.Refresh(head.ProjectID, "")
	case "desktop":
		s.client.Emit(head.Method, head.Payload)
	case "window":
		s.platform.Window(head.Action, head.Params, func(result any, err error) {
			reply := params{"id": head.ID, "result": result}
			if err != nil {
				reply = params{"id": head.ID, "error": err.Error()}
			}
			s.run("window.reply", reply)
		})
	}
}

// SetSystemDark 告诉适配器系统当前是否为深色，供「跟随系统」换算。
func (s *Store) SetSystemDark(dark bool) {
	s.systemDark = dark
	if s.phase.Peek() == bridge.Ready {
		s.run("window.appearance", params{"dark": dark})
	}
}

func (s *Store) isCurrent(projectID, sessionID string) bool {
	return sessionID != "" && projectID == s.project.Peek() && sessionID == s.session.Peek()
}

func (s *Store) applyTimeline(frame TimelineFrame) {
	if !s.isCurrent(frame.ProjectID, frame.SessionID) {
		return
	}
	if frame.Reset {
		s.view, s.seq, s.resyncing = frame.View, frame.Seq, false
		kept := s.rowIndex
		s.rowIndex = make(map[string]*Row, len(frame.Rows))
		order := make([]string, 0, len(frame.Rows))
		for _, data := range frame.Rows {
			// 已有的行原样保留，重连后阅读位置和展开状态不变。
			if row := kept[data.Key]; row != nil && row.Kind == data.Kind {
				s.rowIndex[data.Key] = row
			}
			s.putRow(data)
			order = append(order, data.Key)
		}
		s.setOrder(order)
	} else {
		if frame.View != s.view || frame.Seq != s.seq+1 {
			s.resync()
			return
		}
		s.seq = frame.Seq
		order := frame.Order
		// 增量和原位更新不改变行顺序。只有插入、替换行对象时才扫描整张列表。
		for _, data := range frame.Rows {
			existing := s.rowIndex[data.Key]
			if order == nil && (existing == nil || existing.Kind != data.Kind) {
				order = s.confirmedOrder()
			}
			if s.putRow(data) && frame.Order == nil {
				order = append(order, data.Key)
			}
		}
		for _, change := range frame.Append {
			if row := s.rowIndex[change.Key]; row != nil {
				row.text.Set(row.text.Peek() + change.Text)
			}
		}
		if order != nil {
			s.setOrder(order)
		}
	}
	s.hasEarlier.Set(frame.Hidden > 0 || frame.Stored || frame.HasEarlier)
}

// putRow 更新或新建一行，返回是否新建。
func (s *Store) putRow(data RowData) bool {
	s.dropPending(data.Key)
	if row := s.rowIndex[data.Key]; row != nil && row.Kind == data.Kind {
		row.update(data)
		return false
	}
	_, existed := s.rowIndex[data.Key]
	s.rowIndex[data.Key] = newRow(data)
	return !existed
}

func (s *Store) confirmedOrder() []string {
	var order []string
	for _, row := range s.rows.Peek() {
		if !row.data.Peek().Pending {
			order = append(order, row.Key)
		}
	}
	return order
}

func (s *Store) setOrder(order []string) {
	rows := make([]*Row, 0, len(order)+len(s.pendingRows))
	keep := make(map[string]bool, len(order))
	for _, key := range order {
		if row := s.rowIndex[key]; row != nil && !keep[key] {
			rows = append(rows, row)
			keep[key] = true
		}
	}
	maps.DeleteFunc(s.rowIndex, func(key string, _ *Row) bool { return !keep[key] })
	s.rows.Set(append(rows, s.pendingRows...))
}

// addPending 立即显示刚发出的消息。键与正式记录相同，回执后原地替换，不会出现两条。
func (s *Store) addPending(messageID, text string, attachments []Attachment) {
	s.pendingRows = append(s.pendingRows, newRow(RowData{
		Key: messageID + "/user", Kind: "user", Turn: messageID, Text: text, MessageID: messageID, Attachments: attachments, Pending: true,
	}))
	s.setOrder(s.confirmedOrder())
}

func (s *Store) dropPending(key string) bool {
	before := len(s.pendingRows)
	s.pendingRows = slices.DeleteFunc(s.pendingRows, func(row *Row) bool { return row.Key == key })
	return len(s.pendingRows) != before
}

func (s *Store) removePending(messageID string) {
	if s.dropPending(messageID + "/user") {
		s.setOrder(s.confirmedOrder())
	}
}

// resync 在丢帧或视图错位时请求完整时间线，等待期间忽略后续增量。
func (s *Store) resync() {
	if s.resyncing {
		return
	}
	s.resyncing = true
	here := s.here()
	s.call("session.resync", here, nil, func(err error) {
		if err != nil && here == s.here() {
			s.resyncing = false
		}
	})
}

func (s *Store) bootstrap() {
	var boot Bootstrap
	first := s.project.Peek() == ""
	s.call("bootstrap", params{}, &boot, func(err error) {
		if err != nil {
			s.loading.Set(false)
			s.bootError.Set(err.Error())
			return
		}
		s.bootError.Set("")
		s.version, s.personalPath = boot.Version, boot.PersonalWorkspacePath
		if boot.PersonalMain != nil {
			s.personalMain.Set(*boot.PersonalMain)
		} else {
			s.personalMain.Set(desk.SessionRef{})
		}
		s.applyResponse(boot.ChatResponse)
		s.catalog.start(boot.Bootstrap)
		s.projects.load()
		s.loadActivityState()
		s.loadPresence()
		if !first {
			// 适配器重启：保留当前选择和草稿，重新读取事实。
			s.reconnect(boot.Bootstrap)
			return
		}
		s.useAppearance(boot.Appearance)
		s.side.layout.setWidth(boot.SidebarWidth)
		s.panels.SetWidth(boot.FilePanelWidth)
		for key, draft := range boot.Drafts {
			s.composer(key).restore(draft)
		}
		s.heroStart.Set(boot.SelectedSessionID == "")
		defer s.finishBoot()
		if boot.Workspace == nil {
			s.loading.Set(false)
			return
		}
		s.useWorkspace(*boot.Workspace)
		if boot.SelectedSessionID == "" {
			s.loading.Set(false)
			s.claimStray()
			return
		}
		s.OpenSession(desk.SessionRef{ProjectID: boot.Workspace.Project.ID, SessionID: boot.SelectedSessionID})
	})
}

func (s *Store) reconnect(boot desk.Bootstrap) {
	here := s.here()
	if boot.Workspace != nil && boot.Workspace.Project.ID == here.ProjectID {
		s.workspace.Set(*boot.Workspace)
	} else {
		s.RefreshProject(here.ProjectID)
	}
	if here.SessionID != "" {
		s.nav++
		s.finish(s.nav)
		s.reopen()
	}
	for _, composer := range s.composers {
		composer.verifyUnsure()
		// 断线期间写下的内容没有存成，补存一次。
		if ui.Untrack(composer.filled) {
			composer.touch()
		}
	}
}

// useAppearance 应用主题和字体，启动、设置预览和其他窗口的修改都走这里。
func (s *Store) useAppearance(appearance desk.Appearance) {
	s.theme.Set(firstOf(appearance.Theme, "system"))
	kit.FontSize.Set(kit.ClampFont(appearance.Font.Size))
	family := appearance.Font.Family
	if family == "system" {
		family = ""
	}
	kit.FontFamily.Set(family)
}

func (s *Store) resetTimeline() {
	s.stopSpeech()
	s.clearPlan()
	s.view, s.seq, s.resyncing = 0, 0, false
	s.rowIndex, s.pendingRows = map[string]*Row{}, nil
	s.rows.Set(nil)
	s.state.Set(SessionState{})
	s.hasEarlier.Set(false)
	s.stopping.Set("")
	s.historyBusy.Set(false)
	s.earlierBusy.Set(false)
	s.details = map[string]*detail{}
	s.expanded.Clear()
	s.dialogs.sources.Set(reference{})
	s.dialogs.date.Set(reference{})
	s.referenceTarget.Set(sourceLocation{})
	s.recipeNotices.Set(nil)
	s.handledRecipes = map[string]bool{}
	s.skillExtraction.Set(nil)
}

// adoptSession 在新会话首条消息被接收后切到正式会话，保留刚显示的消息。
func (s *Store) adoptSession(projectID, sessionID string) {
	if projectID != s.project.Peek() {
		s.OpenSession(desk.SessionRef{ProjectID: projectID, SessionID: sessionID})
		return
	}
	s.nav++
	s.finish(s.nav)
	s.clearPlan()
	s.session.Set(sessionID)
	s.heroStart.Set(false)
	s.setDraftProject("")
	s.reopen()
	s.catalog.Refresh(projectID, "", sessionID)
}

func (s *Store) target() params {
	return params{"projectId": s.project.Peek(), "sessionId": s.session.Peek()}
}

// Stop 停止当前回合，只作用于发出时的 runId。
func (s *Store) Stop() {
	run := s.state.Peek().RunID
	if run == "" || s.stopAsked == run {
		return
	}
	s.stopAsked = run
	s.stopping.Set(run)
	in := s.target()
	in["runId"] = run
	s.call("run.stop", in, nil, func(err error) {
		// 后台已经答复而任务还没停下时，可以再按一次。
		if s.stopAsked == run {
			s.stopAsked = ""
		}
		if err != nil {
			if s.stopping.Peek() == run {
				s.stopping.Set("")
			}
			s.fail(err)
		}
	})
}

func (s *Store) Resume() { s.run("run.resume", s.target()) }

// canRewrite 判断能否重新生成或切换回复版本，任务运行时不行。
func (s *Store) canRewrite() bool { return !s.state.Get().Busy && s.canEdit() }

// canEdit 判断能否修改已发送的消息。任务运行时也可以，提交后停止当前任务并替换这条消息。
func (s *Store) canEdit() bool {
	state := s.state.Get()
	return !s.remote && !s.historyBusy.Get() && !s.loading.Get() && !state.Compacting && !state.Rewriting && !state.ExternalAgent && state.Conflict == nil && state.RuntimeError == nil && !s.currentComposer().editing()
}

func (s *Store) historyAction(op, messageID string, extra params) {
	if messageID == "" || !ui.Untrack(s.canRewrite) {
		return
	}
	in := s.target()
	in["messageId"] = messageID
	maps.Copy(in, extra)
	s.historyBusy.Set(true)
	here := s.here()
	s.call(op, in, nil, func(err error) {
		if here == s.here() {
			s.historyBusy.Set(false)
		}
		if err != nil {
			s.fail(err)
		}
	})
}

func (s *Store) Retry(messageID string) {
	s.historyAction("run.retry", messageID, params{"requestKey": newID(), "fastMode": ui.Untrack(s.currentComposer().fastMode)})
}

func (s *Store) ShowEarlier() {
	if s.earlierBusy.Peek() || !s.hasEarlier.Peek() {
		return
	}
	s.earlierBusy.Set(true)
	here := s.here()
	s.call("session.earlier", s.target(), nil, func(err error) {
		if here == s.here() {
			s.earlierBusy.Set(false)
		}
		if err != nil {
			s.fail(err)
		}
	})
}

func (s *Store) SetPermissionMode(mode string) {
	project := s.project.Peek()
	s.client.Invoke(func(result struct {
		PermissionMode string `json:"permissionMode"`
	}, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		if project == s.project.Peek() {
			// 以 Host 返回的模式为准，不提前显示尚未生效的选择。
			workspace := s.workspace.Peek()
			workspace.PermissionMode = result.PermissionMode
			s.workspace.Set(workspace)
		}
	}, "setPermissionMode", project, mode)
}

func (s *Store) RetryRuntime() {
	here := s.here()
	var session any
	if here.SessionID != "" {
		session = here.SessionID
	}
	s.client.Invoke(func(result struct {
		Workspace desk.Workspace `json:"workspace"`
	}, err error) {
		if err != nil {
			s.fail(err)
			return
		}
		s.mergeWorkspace(result.Workspace)
		if here.SessionID != "" && here == s.here() {
			s.reopen()
		}
	}, "retryRuntime", here.ProjectID, session)
}

// 主会话与各次子代理运行可以使用相同的工具编号。
type activityScope struct{ task, attempt, turn string }

func (scope activityScope) key(id string) string {
	return scope.task + "\x00" + scope.attempt + "\x00" + scope.turn + "\x00" + id
}

func (scope activityScope) request(s *Store, id string) params {
	in := s.target()
	in["itemId"] = id
	if scope.task != "" {
		in["task"] = scope.task
		if scope.attempt != "" {
			in["attemptId"] = scope.attempt
		}
	} else if scope.turn != "" {
		in["turn"] = scope.turn
	}
	return in
}

func (s *Store) itemDetail(scope activityScope, item ActivityItem) *detail {
	entry := s.details[scope.key(item.ID)]
	if entry == nil {
		entry = &detail{value: ui.NewSignalFunc(ItemDetail{}, func(a, b ItemDetail) bool { return reflect.DeepEqual(a, b) }), state: ui.NewSignal("loading")}
		s.details[scope.key(item.ID)] = entry
	}
	entry.latest = item
	if !entry.loading && (entry.revision != item.Revision || entry.state.Peek() != "ready") {
		s.loadDetail(scope, entry, item)
	}
	return entry
}

func (s *Store) loadDetail(scope activityScope, entry *detail, item ActivityItem) {
	entry.revision, entry.loading = item.Revision, true
	in := scope.request(s, item.ID)
	var value ItemDetail
	s.call("item.detail", in, &value, func(err error) {
		entry.loading = false
		if s.details[scope.key(item.ID)] != entry {
			return
		}
		// 输出更新得比读取快时，先显示已经读到的，再读最新的。
		stale := entry.latest.Revision != item.Revision
		if stale {
			defer s.loadDetail(scope, entry, entry.latest)
		}
		if err != nil {
			entry.revision = ""
			if !stale && entry.state.Peek() != "ready" {
				entry.state.Set(err.Error())
			}
			return
		}
		entry.value.Set(value)
		entry.state.Set("ready")
	})
}

// PreviewFile 在检查器中显示项目内文件。路径是否可读由适配器判断。
func (s *Store) PreviewFile(path string) {
	s.inspect(func(p *panels.Panels) { p.PreviewFile(path) })
}

func (s *Store) setFontSize(size float32) {
	size = kit.ClampFont(size)
	kit.FontSize.Set(size)
	s.client.Run(s.fail, "setFontPreference", desk.FontPreference{Family: firstOf(kit.FontFamily.Peek(), "system"), Size: size})
}

// debounce 返回一个延迟执行的函数，连续调用只执行最后一次。
func (s *Store) debounce(delay time.Duration, fn func()) (touch func(), flush func()) {
	var timer *time.Timer
	run := func() {
		timer = nil
		fn()
	}
	touch = func() {
		if timer != nil {
			timer.Stop()
		}
		var current *time.Timer
		current = time.AfterFunc(delay, func() {
			s.client.Post(func() {
				if timer == current {
					run()
				}
			})
		})
		timer = current
	}
	flush = func() {
		if timer != nil {
			timer.Stop()
			run()
		}
	}
	return touch, flush
}
