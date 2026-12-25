package app

import (
	"encoding/json"
	"net/url"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

// QuickWindow 是快速对话浮窗能做的窗口动作，测试用空实现代替。
type QuickWindow struct {
	Hide, ShowMain  func()
	SetClickThrough func(bool)
	// NewPage 和 ChooseFiles 让网页内容和文件面板出现在浮窗上，而不是主窗口。
	NewPage panels.PageFactory
	// ChooseFiles 取消时也要回调，参数为空。
	ChooseFiles func(func([]string))
}

// QuickSettings 是设置里「悬浮窗口」的三个开关。
type QuickSettings struct {
	AutoHideOnBlur      bool `json:"autoHideOnBlur"`
	InjectScreenContext bool `json:"injectScreenContext"`
	ClickThrough        bool `json:"clickThrough"`
}

// screenContext 是唤起时的前台应用。PromptContext 由后台整理，发送时原样附带。
type screenContext struct {
	FrontApp *struct {
		PID                       int
		AppName, WindowTitle, URL string
		PermissionDenied          bool
	}
	Traversal *struct{ Source, Content string }
	// 字段名与后台一致：appIconDataUrl。
	AppIconDataURL, PromptContext string
}

// QuickChat 是快速对话浮窗。对话部分是一份只看单个会话的 Store，
// 与主窗口共用目录、外观和回复偏好，草稿、滚动位置和正在看的会话各自独立。
type QuickChat struct {
	main, chat   *Store
	window       QuickWindow
	settings     *ui.Signal[QuickSettings]
	settingsSave int
	context      *ui.Signal[screenContext]
	reading      *ui.Signal[bool]
	clickThrough *ui.Signal[bool]
	// attached 是这次打开以来附带了前台内容的消息。
	attached *ui.Set[string]
	// choosing 表示文件面板开着。它会拿走浮窗的键盘，此时不能按失焦收起。
	choosing bool
}

func NewQuickChat(main *Store, backend desk.Backend, window QuickWindow) *QuickChat {
	platform := main.platform
	platform.Notify, platform.ActivityState, platform.NewPage = nil, nil, window.NewPage
	q := &QuickChat{
		main: main, window: window,
		settings: ui.NewSignal(QuickSettings{InjectScreenContext: true}), context: ui.NewSignalFunc(screenContext{}, nil),
		reading: ui.NewSignal(false), clickThrough: ui.NewSignal(false), attached: ui.NewSet[string](),
	}
	platform.ChooseFiles = q.chooseFiles
	chat := NewStore(backend, main.prefs, platform, main.post)
	q.chat, chat.quick = chat, q
	chat.catalog = main.catalog
	chat.follow(main)
	main.client.On("quickChatContext", q.context.Set)
	main.client.On("quickChatSettings", q.settings.Set)
	return q
}

// follow 让另一个窗口里的对话跟随主窗口的后台状态、外观和回复偏好。
func (s *Store) follow(main *Store) {
	s.phase, s.phaseError, s.theme, s.clock = main.phase, main.phaseError, main.theme, main.clock
	s.renderMarkdown, s.streaming, s.dollarMath = main.renderMarkdown, main.streaming, main.dollarMath
	s.showTokens, s.collapseThinking = main.showTokens, main.collapseThinking
	s.toolDetailExpansion, s.showEditDiffPreview = main.toolDetailExpansion, main.showEditDiffPreview
	s.loading.Set(false)
}

func (q *QuickChat) Close() { q.chat.Close() }

// OnEvent 只取会话内容。目录、通知和设置等推送由主窗口处理。
func (q *QuickChat) OnEvent(body json.RawMessage) {
	var head struct{ Type, ProjectID, SessionID string }
	if json.Unmarshal(body, &head) == nil && (head.Type == "timeline" || head.Type == "session") {
		q.chat.OnEvent(body)
	}
}

// OnPhase 在后台重启后重新接上正在看的会话。
func (q *QuickChat) OnPhase(phase bridge.Phase) {
	switch phase {
	case bridge.Ready:
		if q.chat.session.Peek() != "" {
			q.chat.nav++
			q.chat.finish(q.chat.nav)
			q.chat.reopen()
		}
		for _, composer := range q.chat.composers {
			composer.verifyUnsure()
		}
	case bridge.Restarting, bridge.Failed:
		q.chat.stopping.Set("")
	}
}

func (q *QuickChat) chooseFiles(done func([]string)) {
	q.choosing = true
	q.window.ChooseFiles(func(files []string) {
		q.choosing = false
		if len(files) > 0 {
			done(files)
		}
	})
}

// Opened 在浮窗显示时调用。浮窗不会激活应用，此时前台仍是用户原来的应用。
func (q *QuickChat) Opened() {
	q.setClickThrough(false)
	// 上次唤起时的应用可能已经不在前台，识别完成前不能把它的内容附带出去。
	q.context.Set(screenContext{})
	q.adopt()
	q.chat.focusComposer()
	if q.main.phase.Peek() != bridge.Ready {
		return
	}
	q.main.client.Invoke(func(settings QuickSettings, err error) {
		if err == nil && q.settingsSave == 0 {
			q.settings.Set(settings)
		}
	}, "quickChatSettings")
	// 前台应用只是附加信息，识别失败时照常对话，不提示错误。
	q.main.client.Invoke(func(context screenContext, err error) {
		if err == nil {
			q.context.Set(context)
		}
	}, "quickChatRecaptureContext")
}

// Blurred 在浮窗失去键盘后按设置收起，或转为不挡鼠标的悬浮显示。
func (q *QuickChat) Blurred() {
	if q.choosing {
		return
	}
	switch settings := q.settings.Peek(); {
	case settings.AutoHideOnBlur:
		q.window.Hide()
	case settings.ClickThrough:
		q.setClickThrough(true)
	}
}

func (q *QuickChat) ClickThrough() bool { return q.clickThrough.Peek() }

func (q *QuickChat) setClickThrough(on bool) {
	q.clickThrough.Set(on)
	q.window.SetClickThrough(on)
}

// adopt 让空白对话跟随主窗口的当前项目；已有内容时留在原项目，只更新模型等信息。
func (q *QuickChat) adopt() {
	workspace := q.main.workspace.Peek()
	// 草稿按项目保存，写了一半或正在送出时也不换项目。
	used := q.chat.session.Peek() != "" || len(q.chat.rows.Peek()) > 0 || ui.Untrack(q.chat.currentComposer().filled)
	if used && q.chat.project.Peek() != "" && workspace.Project.ID != q.chat.project.Peek() {
		return
	}
	changed := q.chat.project.Peek() != workspace.Project.ID
	q.chat.browserLinks = q.main.browserLinks
	q.chat.fastDefault.Set(q.main.fastDefault.Peek())
	q.chat.project.Set(workspace.Project.ID)
	q.chat.workspace.Set(workspace)
	if changed {
		q.chat.tools.Set(composerCatalog{})
		q.chat.loadTools()
	}
}

// modelChanged 把在浮窗里切换的模型同步给主窗口，两边用的是同一个项目运行时。
func (q *QuickChat) modelChanged(project string, selected desk.ModelSelection) {
	workspace := q.main.workspace.Peek()
	if workspace.Project.ID == project {
		workspace.SelectedModel = &selected
		q.main.workspace.Set(workspace)
	}
}

// NewChat 换到一段空白对话，原会话留在侧栏里。
func (q *QuickChat) NewChat() {
	if q.chat.state.Peek().Busy {
		return
	}
	q.chat.nav++
	q.chat.finish(q.chat.nav)
	q.chat.showDraft()
	q.chat.currentComposer().failure.Set("")
	q.adopt()
	q.chat.focusComposer()
}

// promptContext 是这次发送要附带的前台内容，关闭附带时为空。
func (q *QuickChat) promptContext() string {
	if !q.settings.Peek().InjectScreenContext {
		return ""
	}
	return q.context.Peek().PromptContext
}

func (q *QuickChat) toggleContext() {
	next := q.settings.Peek()
	next.InjectScreenContext = !next.InjectScreenContext
	q.settings.Set(next)
	q.settingsSave++
	q.main.client.Run(func(err error) {
		q.chat.warn(err.Error() + "。保存尚未确认，当前选择仅在本窗口保留。")
	}, "setQuickChatSettings", next)
}

func (q *QuickChat) readWindow() {
	front := q.context.Peek().FrontApp
	if front == nil || q.reading.Peek() {
		return
	}
	q.reading.Set(true)
	q.main.client.Invoke(func(context screenContext, err error) {
		q.reading.Set(false)
		if err != nil {
			q.chat.fail(err)
			return
		}
		q.context.Set(context)
	}, "quickChatTraverseApp", front.PID)
}

// inMain 回到主窗口的同一段对话再执行 run。检查器、设置和引用跳转都只在主窗口里有。
func (q *QuickChat) inMain(run func()) {
	here := q.chat.here()
	q.raise(func() {
		switch {
		case here.ProjectID == "" || here.SessionID == "" && here.ProjectID == q.main.project.Peek():
		case here.SessionID == "":
			q.main.selectProject(here.ProjectID, run, nil)
			return
		case here != q.main.here():
			q.main.OpenSession(here)
			q.main.going.afterOpen = run
			return
		}
		if run != nil {
			run()
		}
	})
}

// raise 收起浮窗并在主窗口里执行 run。run 经由队列执行，主窗口才会随之重画。
func (q *QuickChat) raise(run func()) {
	q.window.Hide()
	q.window.ShowMain()
	q.main.post(run)
}

// inspect 在检查器里打开内容。快速对话没有检查器，先回到主窗口。
func (s *Store) inspect(run func(*panels.Panels)) {
	if s.remote {
		s.warn(remoteUnsupported)
		return
	}
	if q := s.quick; q != nil {
		q.inMain(func() { run(q.main.panels) })
		return
	}
	run(s.panels)
}

// railInset 是右侧工具栏占去的宽度，只有主窗口有它。
func (s *Store) railInset() float32 {
	if s.quick != nil || s.remote {
		return 0
	}
	return s.panels.RailInset()
}

// View 是浮窗内容。
func (q *QuickChat) View() {
	s := q.chat
	s.mountTheme()
	ui.Shortcut(0, ui.KeyEscape, q.window.Hide)
	bind := func(key ui.Key, run func()) {
		ui.Shortcut(ui.Cmd, key, func() {
			if !ui.Current().ShortcutRepeated() {
				run()
			}
		})
	}
	bind(ui.KeyN, q.NewChat)
	bind(ui.KeyL, s.focusComposer)
	bind(ui.KeyPeriod, s.Stop)
	bind(ui.KeyW, q.window.Hide)
	ui.Column().Role(ui.RoleMain).Label("快速对话").Style(fill(), st.Background(kit.Surface), st.TextColor(kit.Text)).Children(func() {
		q.titleBar()
		q.contextChip()
		ui.Show(func() bool { return s.session.Get() == "" && len(s.rows.Get()) == 0 && !s.loading.Get() }, q.empty, s.timelineView)
		ui.Column().Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(8), st.Padding(0, 12, 12, 12)).Children(func() {
			s.statusBanner()
			ui.Show(func() bool {
				state := s.state.Get()
				return s.composer(s.composerKey()).failure.Get() != "" && state.Conflict == nil && state.RuntimeError == nil
			}, func() {
				ui.DynamicOn(func() string { return s.composer(s.composerKey()).failure.Get() }, func(text string) {
					if text != "" {
						errorBar("生成错误", text, "", func() { s.currentComposer().failure.Set("") })
					}
				})
			})
			ui.DynamicOn(func() *Composer { return s.composer(s.composerKey()) }, (*Composer).view)
		})
	})
	s.dialogViews()
	s.slashDialog()
	s.notices.View()
}

func (q *QuickChat) titleBar() {
	s := q.chat
	tool := func(name func() string, label string, run func()) ui.Element {
		return kit.IconButtonOf(name, 28, 15, label, run)
	}
	ui.Row().DragWindow().Style(st.Width(st.Fill), st.NoShrink(true), st.Height(42), st.Align(st.Center), st.Gap(4), st.Padding(0, 8, 0, 14), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.BorderSubtle)).Children(func() {
		kit.Icon("spark", 14).Style(st.NoShrink(true), st.TextColor(kit.Accent))
		ui.Text(func() string {
			if q.clickThrough.Get() {
				return "快速对话 · 按快捷键唤醒"
			}
			return firstOf(s.title(), "快速对话")
		}).Style(kit.Grow, st.MinWidth(0), st.PaddingLeft(4), kit.Font(12), st.FontWeight(st.Medium), st.SingleLine(true))
		tool(text("pointer-click"), "开启点击穿透", func() { q.setClickThrough(true) }).Tooltip("点击穿透：只看不挡鼠标，按快捷键唤醒")
		tool(text("external"), "在主窗口打开", func() { q.inMain(nil) })
		tool(text("add"), "新建快速对话", q.NewChat).Disabled(func() bool { return s.state.Get().Busy })
		tool(text("close"), "隐藏快速对话", q.window.Hide).Tooltip("隐藏（Esc）")
	})
}

func (q *QuickChat) contextChip() {
	ui.Dynamic(func() {
		context := q.context.Get()
		front := context.FrontApp
		if front == nil {
			return
		}
		detail := firstOf(front.WindowTitle, "当前窗口")
		if address, err := url.Parse(front.URL); err == nil && address.Host != "" {
			detail = address.Host
		}
		attached := func() bool { return q.settings.Get().InjectScreenContext }
		ui.Row().Role(ui.RoleGroup).Label("当前前台应用").Style(st.NoShrink(true), st.Align(st.Center), st.Gap(8), st.Margin(8, 12, 0, 12), st.Padding(5, 6, 5, 8), st.Radius(10), st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Soft)).Children(func() {
			ui.Row().Style(kit.Grow, st.MinWidth(0), st.Align(st.Center), st.Gap(8), st.When(func() bool { return !attached() }, st.Opacity(0.5))).Children(func() {
				if icon := dataImage(context.AppIconDataURL); icon != nil {
					ui.Image(func() ui.ImageSource { return icon }).Style(st.Size(18), st.NoShrink(true))
				} else {
					kit.Icon("display", 15).Style(st.NoShrink(true), st.TextColor(kit.Secondary))
				}
				ui.Text(firstOf(front.AppName, "前台应用")).Style(kit.Font(12), st.FontWeight(st.Medium), st.NoWrap(true), st.NoShrink(true))
				ui.Text(detail).Style(kit.Grow, st.MinWidth(0), kit.Font(12), st.TextColor(kit.Secondary), st.SingleLine(true))
			})
			switch {
			case front.PermissionDenied:
				kit.GhostButton("授权辅助功能", func() {
					q.main.client.Run(q.chat.fail, "openSystemSettings", "accessibility")
				}).Style(kit.Font(12), st.Padding(3, 8))
			case context.Traversal == nil || context.Traversal.Content == "":
				kit.GhostButton("读取内容", q.readWindow).Busy(q.reading).Disabled(q.reading).Style(kit.Font(12), st.Padding(3, 8))
			default:
				ui.Text("已读取文字").Style(kit.Font(11), st.TextColor(kit.Tertiary), st.NoShrink(true))
			}
			ui.DynamicOn(attached, func(on bool) {
				icon, label := "eye-off", "附带前台上下文"
				if on {
					icon, label = "eye", "不附带前台上下文"
				}
				kit.IconButton(icon, 26, 14, label, q.toggleContext)
			})
		})
	})
}

func (q *QuickChat) empty() {
	s := q.chat
	ui.Column().Style(st.Grow(1), st.MinHeight(0), st.Align(st.Center), st.Justify(st.Center), st.Gap(5), st.Padding(16)).Children(func() {
		ui.Text(func() string {
			if s.project.Get() == "" {
				return "先在主窗口打开一个项目"
			}
			return "问点什么…"
		}).Style(kit.Font(15), st.FontWeight(st.Semibold))
		ui.Text(func() string {
			project := s.workspace.Get().Project.Name
			switch front := q.context.Get().FrontApp; {
			case project == "":
				return "打开后回到这里就能直接提问。"
			case front != nil && q.settings.Get().InjectScreenContext:
				return "在「" + project + "」里回答，并附带 " + firstOf(front.AppName, "前台应用") + " 的内容。"
			}
			return "在「" + project + "」里回答。"
		}).Style(kit.Font(12), st.TextColor(kit.Secondary), st.TextAlign(st.Center))
	})
}
