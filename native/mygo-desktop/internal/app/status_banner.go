package app

import (
	"fmt"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// status 是妨碍继续对话的一项状态。
type status struct {
	kind                statusKind
	title, text, detail string
	// ready 表示可以直接继续、重试或创建分支。
	ready bool
}

type statusKind int

const (
	statusNone statusKind = iota
	statusMissing
	statusNoModel
	statusConflict
	statusSession
	statusRuntime
	statusPaused
)

func (s *Store) status() status {
	workspace, state := s.workspace.Get(), s.state.Get()
	failure := state.RuntimeError
	if failure == nil {
		failure = workspace.RuntimeError
	}
	switch {
	case workspace.Project.Missing:
		return status{kind: statusMissing, title: "项目文件夹不可用", text: "历史仍可阅读。文件夹恢复后重新打开项目即可继续。"}
	case workspace.Project.ID != "" && workspace.RequiresModel:
		return status{kind: statusNoModel, title: "还没有可用的模型", text: "填写服务商端点、模型和密钥后就能开始对话。"}
	case state.Conflict != nil:
		return conflictStatus(*state.Conflict)
	case failure != nil:
		return failureStatus(*failure)
	case state.Recovery != nil && !state.Busy && !state.Recovery.Paused:
		// 出错或中断的原因和继续入口在对应那一轮下面，这里只说明无法继续的情况。
		if !state.Recovery.CanContinue {
			return status{kind: statusPaused, title: "上次任务没有完成", text: firstOf(state.Recovery.Message, "可以直接发送新的要求。")}
		}
	case state.Recovery != nil && !state.Busy:
		return status{kind: statusPaused, title: "任务已暂停", text: firstOf(state.Recovery.Message, "可以继续，也可以直接发送新的要求。"), ready: state.Recovery.CanContinue}
	}
	return status{}
}

func conflictStatus(conflict WriterConflict) status {
	owner := map[string]string{"tui": "终端里的 Biny", "cli": "命令行里的 Biny", "desktop": "另一个桌面应用"}[conflict.OwnerSurface]
	if owner == "" {
		owner = "另一个 Biny 进程"
	}
	detail := "会话：" + conflict.SessionID
	if conflict.RunID != "" {
		detail += "\n运行：" + conflict.RunID
	}
	if conflict.OwnerPID > 0 {
		detail += fmt.Sprintf("\n进程：%d", conflict.OwnerPID)
	}
	if conflict.ConflictKind == "execution" {
		return status{kind: statusConflict, title: "这个会话正在执行", text: owner + "正在执行它。可以等本轮结束后刷新状态，或创建聊天分支继续；其他会话不受影响。", detail: detail}
	}
	return status{kind: statusConflict, title: "会话正在别处使用", text: owner + "正在写入它。等它完成，或在那里关闭会话后刷新状态；其他会话不受影响。", detail: detail}
}

func failureStatus(failure desk.RuntimeError) status {
	current := status{kind: statusRuntime, title: "后台暂时无法启动", text: "历史和没发出的内容都会保留。重试只重新连接后台，不会自动发送消息。", detail: failure.Message, ready: failure.Retryable}
	switch failure.Kind {
	case "startup_timeout":
		current.title = "后台启动超时"
	case "protocol_mismatch":
		current.title, current.text = "后台版本不一致", "旧版本的后台还在运行。等它的任务结束并退出后再重试；不会中断旧任务，也不会自动发送消息。"
	case "host_unavailable":
		current.title, current.text = "后台连接不上", "已找到后台进程，但暂时连接不上。可以先看技术详情里的进程状态再重试；历史和没发出的内容都会保留。"
	case "session_failed":
		current.kind, current.title, current.text = statusSession, "这个会话暂时打不开", "项目里的其他会话不受影响，已有历史仍可阅读。可以重试，或创建聊天分支继续。"
	}
	return current
}

type bannerButton struct {
	label string
	run   func()
}

// statusBanner 显示妨碍继续对话的状态，以及对应的处理入口。
func (s *Store) statusBanner() {
	ui.DynamicOn(s.status, func(current status) {
		branch := bannerButton{"创建聊天分支", func() { s.BranchSession(s.here()) }}
		other := bannerButton{"打开其他项目", s.OpenProject}
		hasSession := s.here().SessionID != ""
		var actions []bannerButton
		add := func(when bool, action bannerButton) {
			if when {
				actions = append(actions, action)
			}
		}
		color, svg := kit.Amber, "warning"
		switch current.kind {
		case statusNone:
			return
		case statusMissing:
			add(true, other)
		case statusNoModel:
			color, svg = kit.Accent, "info"
			add(true, bannerButton{"配置模型供应商…", func() { s.OpenSettings("模型") }})
		case statusConflict:
			svg = "lock"
			add(true, bannerButton{"刷新状态", s.RetryRuntime})
			add(hasSession, branch)
		case statusSession:
			color, svg = kit.Red, "circle-alert"
			add(current.ready, bannerButton{"重试", s.RetryRuntime})
			add(hasSession, branch)
		case statusRuntime:
			color, svg = kit.Red, "circle-alert"
			add(current.ready, bannerButton{"重试", s.RetryRuntime})
			add(true, other)
		case statusPaused:
			svg = "play"
			add(current.ready, bannerButton{"继续", s.Resume})
			add(true, other)
		}
		banner(color, svg, current, actions)
	})
}

func banner(color st.Color, svg string, current status, actions []bannerButton) {
	open := ui.NewSignal(false)
	ui.Row().Role(ui.RoleStatus).Label(current.title).Style(
		st.Align(st.Center), st.Gap(10), st.Wrap(true), st.Padding(9, 12), st.Radius(11),
		st.BorderWidth(1), st.BorderColor(kit.BorderSubtle), st.Background(kit.Soft), st.Width(st.Fill),
		kit.FadeRise(kit.Base, 4),
	).Children(func() {
		kit.Icon(svg, 16).Style(st.TextColor(color))
		ui.Column().Style(st.Grow(1), st.MinWidth(0), st.Gap(1)).Children(func() {
			ui.Text(current.title).Style(st.FontWeight(st.Medium))
			ui.Text(current.text).Selectable().Style(kit.Font(12), st.TextColor(kit.Secondary), st.MaxLines(4))
			if current.detail == "" {
				return
			}
			ui.ButtonBase().Label("技术详情").Expanded(open).FocusRing(false).OnClick(func() { open.Set(!open.Peek()) }).Style(
				st.AlignSelf(st.Start), st.Height(20), st.Align(st.Center), st.Gap(3), st.Radius(5), kit.Font(11), st.TextColor(kit.Tertiary), st.Hover(st.TextColor(kit.Secondary)), kit.FocusRing,
			).Children(func() {
				ui.Text("技术详情")
				kit.Turn(open, 11, 150*time.Millisecond)
			})
			ui.Show(open, func() {
				ui.Text(current.detail).Selectable().Style(kit.Font(11), st.TextColor(kit.Tertiary), st.MaxLines(12))
			})
		})
		if len(actions) > 0 {
			ui.Row().Style(st.NoShrink(true), st.Align(st.Center), st.Gap(6), st.Wrap(true)).Children(func() {
				for _, action := range actions {
					kit.Button(action.label, action.run)
				}
			})
		}
	})
}
