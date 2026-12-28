package panels

import (
	"cmp"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// liveDialog 是网页自己的弹窗。Agree 不为空时是替网页提出的请求，例如使用摄像头。
type liveDialog struct {
	Confirm                bool
	Message, Refuse, Agree string
}

// liveUpdate 的 Dialog 为空表示弹窗已经消失。消息格式见 src/desktop/bridge/browserLive.ts。
type liveUpdate struct{ Dialog *liveDialog }

// livePage 是面板里正在显示的一个共享标签。网页由系统网页引擎运行，面板直接嵌入它，鼠标、键盘和输入法都由系统送达。
type livePage struct {
	panels      *Panels
	project, id string
	closed      bool
	// page 是网页在界面进程里的编号，取得前为空。
	page    *ui.Signal[string]
	failure *ui.Signal[string]
	dialog  *ui.Signal[*liveDialog]
}

func (l *livePage) open() {
	l.panels.shell.Client.Invoke(func(page string, err error) {
		switch {
		case l.closed:
		case err != nil:
			l.failure.Set(err.Error())
		default:
			l.page.Set(page)
			l.next()
		}
	}, "browserLiveShow", l.project, l.id, true)
}

// next 等待弹窗的变化，处理完再等下一次。
func (l *livePage) next() {
	l.panels.shell.Client.Invoke(func(update *liveUpdate, err error) {
		if l.closed || err != nil || update == nil {
			return
		}
		l.dialog.Set(update.Dialog)
		l.next()
	}, "browserLiveNext", l.project, l.id)
}

func (l *livePage) close() {
	l.closed = true
	l.panels.shell.Client.Run(nil, "browserLiveShow", l.project, l.id, false)
}

// liveView 显示一个共享标签的网页。面板收起或换标签后，网页回到后台继续运行。
func (p *Panels) liveView(project, id, title string) {
	l := &livePage{panels: p, project: project, id: id, page: ui.NewSignal(""), failure: ui.NewSignal(""), dialog: ui.NewSignal[*liveDialog](nil)}
	ui.OnCleanup(l.close)
	// 系统网页盖在界面之上，弹窗放在它上方，不能叠在里面。
	ui.DynamicOn(l.dialog.Get, func(dialog *liveDialog) {
		if dialog != nil {
			l.dialogCard(*dialog)
		}
	})
	ui.Box().Label("网页 "+title).Style(rest, st.Overflow(st.Clip), st.Background(st.RGB(255, 255, 255))).Children(func() {
		ui.Dynamic(func() {
			failure, page := l.failure.Get(), l.page.Get()
			if failure == "" && page != "" && p.EmbedPage != nil {
				if element, view, ok := p.EmbedPage(page, st.Width(st.Fill), st.Height(st.Fill)); ok {
					if p.MarkWeb != nil {
						p.MarkWeb(element, view)
					}
					return
				}
				failure = "网页已经关闭"
			}
			ui.Column().Style(st.Width(st.Fill), st.Height(st.Fill), st.Align(st.Center), st.Justify(st.Center), st.Gap(8), st.Padding(18), st.Background(kit.Surface)).Children(func() {
				if failure == "" {
					ui.Spinner().Style(st.Size(18))
					return
				}
				ui.Text("无法显示网页："+failure).Role(ui.RoleAlert).Selectable().Style(text12, st.TextColor(kit.Red), st.TextAlign(st.Center))
				textButton("refresh", "重试", 30, func() { l.failure.Set(""); l.open() })
			})
		})
	})
	l.open()
}

func (l *livePage) dialogCard(dialog liveDialog) {
	answer := func(accept bool) {
		l.dialog.Set(nil)
		l.panels.shell.Client.Run(nil, "browserLiveInput", l.project, l.id, []map[string]any{{"type": "dialog", "accept": accept}})
	}
	ui.Column().Role(ui.RoleDialog).Label("网页提示").Style(st.Width(st.Fill), st.NoShrink(true), st.Gap(12), st.Padding(12), st.Background(kit.Raised), st.BorderWidth(0, 0, 1, 0), st.BorderColor(kit.Border), st.TextColor(kit.Text)).Children(func() {
		ui.Text(dialog.Message).Selectable().PreserveSpaces().Style(text13, st.LineHeight(1.5), st.MaxHeight(200), st.Overflow(st.Scroll))
		kit.Actions(func() {
			option := func(label string, accept, focused bool) {
				button := boxButton("", label, 12, st.Edges{Top: 5, Right: 12, Bottom: 5, Left: 12}, func() { answer(accept) })
				if focused {
					button.AutoFocus()
				}
			}
			// 请求可能在用户打字时弹出，不能被一次回车同意。
			request := dialog.Agree != ""
			if dialog.Confirm {
				option(cmp.Or(dialog.Refuse, "取消"), false, request)
			}
			option(cmp.Or(dialog.Agree, "确定"), true, !request)
		})
	}).OnShortcut(0, ui.KeyEscape, func() { answer(false) })
}
