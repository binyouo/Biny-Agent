// Biny 的 MyGo 原生界面。界面进程只负责显示与输入，运行由随应用启动的适配器转交给现有 Runtime Host。
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/locales/zh-Hans"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/app"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/host"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/mainqueue"
)

const appName = "Biny MyGo Beta"

type desktop struct {
	store         *app.Store
	supervisor    *bridge.Supervisor
	queue         *mainqueue.Queue
	window        *mygo.Window
	quitting      bool
	confirming    bool
	captureHidden bool
}

func main() {
	log.SetFlags(log.LstdFlags | log.Lmicroseconds)
	home, err := os.UserHomeDir()
	if err != nil {
		log.Fatal(err)
	}
	executable, err := os.Executable()
	if err != nil {
		log.Fatal(err)
	}
	layout, layoutErr := host.Resolve(os.Getenv, executable, home)
	// MyGo 自己的窗口位置等状态也放进 Beta 数据目录。
	mygo.App.SetPath(mygo.PathUserData, filepath.Join(layout.DataDir, "ui"))
	if os.Getenv("BINY_MYGO_DATA_DIR") == "" && !mygo.App.RequestSingleInstanceLock() {
		return
	}
	mygo.App.SetLanguages("zh-Hans")
	kit.RegisterFonts()
	d := &desktop{}
	d.queue = mainqueue.New(d.dispatch)
	logFile := openLog(layout.LogFile)
	backend := desk.Backend(failedBackend{layoutErr})
	if layoutErr == nil {
		d.supervisor = bridge.NewSupervisor(bridge.Command{Node: layout.Node, Entry: layout.Entry, Env: layout.Environment(os.Environ()), Log: logFile},
			func(phase bridge.Phase, err error) {
				d.queue.PostEvent(func() {
					if d.captureHidden && (phase == bridge.Restarting || phase == bridge.Failed) {
						d.show()
					}
					d.store.OnPhase(phase, err)
				})
			},
			func(event json.RawMessage) { d.queue.PostEvent(func() { d.store.OnEvent(event) }) })
		backend = d.supervisor
	}
	d.store = app.NewStore(backend, desk.OpenPrefs(filepath.Join(layout.DataDir, "ui", "preferences.json")), d.platform(layout.Shared), func(fn func()) { d.queue.Post(fn) })
	d.lifecycle()
	mygo.App.WhenReady(func() {
		mygo.App.SetMenu(d.menu())
		d.store.SetSystemDark(mygo.Theme.IsDark())
		mygo.Theme.OnUpdated(func() { d.store.SetSystemDark(mygo.Theme.IsDark()) })
		d.show()
		if d.supervisor != nil {
			d.supervisor.Start()
		} else {
			d.store.OnPhase(bridge.Failed, layoutErr)
		}
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

// dispatch 让一批更新在界面线程执行。有窗口时经由窗口刷新，没有窗口时只更新状态。
func (d *desktop) dispatch(run func()) {
	mygo.RunOnMain(func() {
		if d.window != nil && !d.window.IsDestroyed() {
			d.window.Update(run)
			return
		}
		run()
	})
}

func (d *desktop) show() {
	d.captureHidden = false
	if d.window != nil && !d.window.IsDestroyed() {
		d.window.Show()
		d.window.Focus()
		return
	}
	window := mygo.NewWindow(mygo.WindowOptions{
		Title: appName, Width: 1480, Height: 920, MinWidth: 800, MinHeight: 600, StateKey: "main",
		TitleBarStyle: mygo.TitleBarHiddenInset, TrafficLightPosition: &mygo.Point{X: 24, Y: 25}, Content: ui.View(d.store.View),
	})
	d.window = window
	window.OnClosed(func() {
		d.store.FlushDrafts()
		if d.window == window {
			d.window = nil
		}
	})
}

func (d *desktop) lifecycle() {
	// 关闭窗口只收起界面：任务、草稿和选中会话都保留，从 Dock 重新打开即可接上。
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.OnActivate(func(bool) { d.show() })
	mygo.App.OnSecondInstance(func([]string, string) { d.show() })
	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		if d.quitting || e.SessionEnding || !d.store.HasRunningTasks() {
			d.quitting = true
			return
		}
		e.PreventDefault()
		if d.confirming {
			return
		}
		d.confirming = true
		parent := d.window
		go func() {
			result, err := mygo.Dialog.Message(mygo.MessageOptions{
				Parent: parent, Title: appName, Message: "退出 Biny MyGo Beta？",
				Detail:  "退出后任务会由后台 Runtime Host 继续运行。需要人工授权的步骤会等你重新打开应用。",
				Buttons: []string{"在后台继续并退出", "取消"}, CancelButton: 1,
			})
			mygo.RunOnMain(func() {
				d.confirming = false
				if err == nil && result.Button == 0 {
					d.quitting = true
					mygo.App.Quit()
				}
			})
		}()
	})
	stopped := false
	mygo.App.OnWillQuit(func(*mygo.QuitEvent) {
		if stopped {
			return
		}
		stopped = true
		// 先关队列：界面线程此后不再取事件，读取方不能等在队列上，否则适配器无法写完退出。
		d.queue.Close()
		d.store.SaveDrafts(2 * time.Second)
		if d.supervisor != nil {
			d.supervisor.Stop()
		}
		d.store.Close()
	})
}

func (d *desktop) platform(shared bool) app.Platform {
	open := func(options mygo.OpenDialogOptions, done func([]string)) {
		options.Parent = d.window
		// 系统面板会阻塞到用户选择，不能占用界面线程。
		go func() {
			paths, err := mygo.Dialog.Open(options)
			if err != nil && !errors.Is(err, io.EOF) {
				log.Printf("选择文件失败：%v", err)
			}
			if len(paths) > 0 {
				d.queue.Post(func() { done(paths) })
			}
		}()
	}
	return app.Platform{
		Shared: shared,
		NewPage: func(options mygo.WebViewOptions) (*mygo.WebView, error) {
			if d.window == nil || d.window.IsDestroyed() {
				return nil, fmt.Errorf("当前窗口已关闭")
			}
			return d.window.NewWebView(options)
		},
		ChooseFiles: func(done func([]string)) {
			open(mygo.OpenDialogOptions{Title: "添加附件", ButtonLabel: "添加", Multiple: true}, done)
		},
		OpenURL: func(url string) {
			if err := mygo.Shell.OpenExternal(url); err != nil {
				log.Printf("打开链接失败：%v", err)
			}
		},
		RevealPath: func(path string) { _ = mygo.Shell.RevealItem(path) },
		Speak: func(text string, done func()) func() {
			ctx, cancel := context.WithCancel(context.Background())
			cmd := exec.CommandContext(ctx, "/usr/bin/say")
			cmd.Stdin = strings.NewReader(text)
			if err := cmd.Start(); err != nil {
				cancel()
				log.Printf("朗读失败：%v", err)
				done()
				return func() {}
			}
			go func() {
				_ = cmd.Wait()
				cancel()
				done()
			}()
			return cancel
		},
		Window: d.windowRequest,
	}
}

func (d *desktop) menu() *mygo.Menu {
	item := func(label, accelerator string, run func()) *mygo.MenuItem {
		return &mygo.MenuItem{Label: label, Accelerator: accelerator, Click: func(*mygo.MenuItem, *mygo.Window) {
			d.show()
			d.window.Update(func() {
				if d.store.ModalOpen() {
					return
				}
				run()
			})
		}}
	}
	role := func(role mygo.MenuRole, label string) *mygo.MenuItem { return &mygo.MenuItem{Role: role, Label: label} }
	return mygo.NewMenu([]*mygo.MenuItem{
		{Label: appName, Submenu: []*mygo.MenuItem{
			role(mygo.RoleAbout, "关于 "+appName),
			mygo.Separator(),
			item("设置…", "CmdOrCtrl+,", func() { d.store.OpenSettings("") }),
			mygo.Separator(),
			role(mygo.RoleServices, "服务"),
			mygo.Separator(),
			role(mygo.RoleHide, "隐藏 "+appName), role(mygo.RoleHideOthers, "隐藏其他应用"), role(mygo.RoleUnhide, "显示全部"),
			mygo.Separator(),
			role(mygo.RoleQuit, "退出 "+appName),
		}},
		{Label: "文件", Submenu: []*mygo.MenuItem{
			item("新建任务", "CmdOrCtrl+N", d.store.NewTopLevelTask),
			item("打开项目…", "CmdOrCtrl+O", d.store.OpenProject),
			mygo.Separator(),
			role(mygo.RoleClose, "关闭窗口"),
		}},
		{Label: "编辑", Submenu: []*mygo.MenuItem{
			role(mygo.RoleUndo, "撤销"), role(mygo.RoleRedo, "重做"),
			mygo.Separator(),
			role(mygo.RoleCut, "剪切"), role(mygo.RoleCopy, "复制"), role(mygo.RolePaste, "粘贴"), role(mygo.RolePasteAndMatchStyle, "粘贴并匹配样式"), role(mygo.RoleDelete, "删除"), role(mygo.RoleSelectAll, "全选"),
			mygo.Separator(),
			{Label: "语音", Submenu: []*mygo.MenuItem{role(mygo.RoleStartSpeaking, "开始朗读"), role(mygo.RoleStopSpeaking, "停止朗读")}},
		}},
		{Label: "视图", Submenu: []*mygo.MenuItem{
			item("快速搜索", "CmdOrCtrl+K", d.store.OpenSearch),
			item("显示或隐藏侧边栏", "CmdOrCtrl+B", d.store.ToggleSidebar),
			item("聚焦任务输入", "CmdOrCtrl+L", d.store.FocusInput),
			mygo.Separator(),
			item("实际大小", "CmdOrCtrl+0", func() { d.store.ChangeFontSize(0) }),
			item("放大", "CmdOrCtrl+Plus", func() { d.store.ChangeFontSize(1) }),
			item("缩小", "CmdOrCtrl+-", func() { d.store.ChangeFontSize(-1) }),
			mygo.Separator(),
			role(mygo.RoleToggleFullScreen, "切换全屏"),
		}},
		{Label: "窗口", Role: mygo.RoleWindow, Submenu: []*mygo.MenuItem{
			role(mygo.RoleMinimize, "最小化"), role(mygo.RoleZoom, "缩放"),
			mygo.Separator(),
			role(mygo.RoleFront, "前置全部窗口"),
		}},
		{Label: "帮助", Role: mygo.RoleHelp, Submenu: []*mygo.MenuItem{
			{Label: "Biny 版本", Subtitle: mygo.App.Version(), Disabled: true},
		}},
	})
}

// openLog 打开适配器日志。超过 2 MB 时只保留上一份，日志不可写时不影响使用。
func openLog(path string) io.Writer {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return io.Discard
	}
	if info, err := os.Stat(path); err == nil && info.Size() > 2<<20 {
		_ = os.Rename(path, path+".old")
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return io.Discard
	}
	fmt.Fprintf(file, "--- %s 启动 %s\n", appName, time.Now().Format(time.RFC3339))
	return file
}
