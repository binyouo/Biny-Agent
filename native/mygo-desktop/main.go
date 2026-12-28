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
	"path/filepath"
	"slices"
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
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/webhost"
)

const appName = "Biny"

type desktop struct {
	store      *app.Store
	supervisor *bridge.Supervisor
	// web 是后台进程打开的网页和小窗口，webEvents 按顺序把它们的事件送回后台。
	web       *webhost.Host
	webEvents chan webEvent
	queue     *mainqueue.Queue
	// quickKey 是已经登记的快速对话全局快捷键。
	quickKey       string
	window         *mygo.Window
	quick          *app.QuickChat
	quickWindow    *mygo.Window
	settingsWindow *mygo.Window
	remotes        *app.RemoteClients
	remoteWindows  []*mygo.Window
	tray           *mygo.Tray
	quitting       bool
	confirming     bool
	// captureHidden 表示为了截图暂时收起了窗口，settingsHidden 表示其中包括设置窗口。
	captureHidden, settingsHidden bool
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
	// 从链接启动时也按应用本身的位置找运行时。
	if resolved, err := filepath.EvalSymlinks(executable); err == nil {
		executable = resolved
	}
	layout, layoutErr := host.Resolve(os.Getenv, executable, home)
	if service := slices.ContainsFunc(os.Args[1:], isServiceFlag); service {
		// 命令行版读不到数据密钥，请主程序取出后换成后台进程。不建窗口，也不占用界面的实例锁。
		if layoutErr == nil {
			layoutErr = runService(layout, home, os.Args[1:])
		}
		log.Fatal(layoutErr)
	}
	// MyGo 自己的窗口位置等状态也放进自己的数据目录。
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
		command := bridge.Command{Node: layout.Node, Entry: layout.Entry, Env: layout.Environment(os.Environ()), Log: logFile}
		if layout.Shared {
			var cache keyCache
			command.Key = func() ([]byte, error) { return cache.get(layout, home) }
		}
		d.supervisor = bridge.NewSupervisor(command,
			func(phase bridge.Phase, err error) {
				d.queue.PostEvent(func() {
					if d.captureHidden && (phase == bridge.Restarting || phase == bridge.Failed) {
						d.show()
					}
					if phase != bridge.Ready {
						d.web.Reset()
					}
					d.store.OnPhase(phase, err)
					d.quick.OnPhase(phase)
					d.remotes.OnPhase(phase)
				})
			},
			func(body json.RawMessage) {
				event := app.DecodeEvent(body)
				d.queue.PostEvent(func() {
					d.store.OnEvent(event)
					d.quick.OnEvent(event)
					d.remotes.OnEvent(event)
				})
			})
		backend = d.supervisor
	}
	prefs := desk.OpenPrefs(filepath.Join(layout.DataDir, "ui", "preferences.json"))
	// 界面密度、聊天宽度、代码字体和快捷键只属于这台电脑，各窗口共用，在建立界面和菜单前读入一次。
	kit.LoadAppearance(prefs.Get)
	kit.LoadKeys(prefs.Get(kit.PrefShortcuts))
	d.web, d.webEvents = webhost.New(d.emitWeb), make(chan webEvent, 4096)
	go d.sendWebEvents(backend)
	d.store = app.NewStore(backend, prefs, d.platform(layout), func(fn func()) { d.queue.Post(fn) })
	d.quick = app.NewQuickChat(d.store, backend, d.quickActions())
	d.remotes = app.NewRemoteClients(d.store, backend, d.showRemote)
	d.lifecycle()
	mygo.App.WhenReady(func() {
		mygo.App.SetMenu(d.menu())
		// 在设置里改键后，菜单上的组合键和系统级快捷键跟着换。
		kit.OnKeysChanged(func() {
			mygo.App.SetMenu(d.menu())
			d.registerQuickChat(layout.Shared)
		})
		d.store.SetSystemDark(mygo.Theme.IsDark())
		mygo.Theme.OnUpdated(func() { d.store.SetSystemDark(mygo.Theme.IsDark()) })
		d.show()
		d.registerQuickChat(layout.Shared)
		d.startTray(layout.Shared)
		dir, _ := os.Getwd()
		d.store.Launch(os.Args[1:], dir)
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
		// 各窗口共用状态：更新只执行一次，之后每个窗口各自重画。
		ran := false
		for _, window := range append([]*mygo.Window{d.window, d.quickWindow, d.settingsWindow}, d.remoteWindows...) {
			if window != nil && !window.IsDestroyed() {
				window.Update(run)
				run, ran = func() {}, true
			}
		}
		if !ran {
			run()
		}
	})
}

func (d *desktop) show() {
	d.captureHidden = false
	if d.settingsHidden {
		d.settingsHidden = false
		if d.settingsOpen() {
			d.settingsWindow.ShowInactive()
		}
	}
	if d.window != nil && !d.window.IsDestroyed() {
		d.window.Show()
		d.window.Focus()
		return
	}
	window := mygo.NewWindow(mygo.WindowOptions{
		Title: appName, Width: 1480, Height: 920, MinWidth: 800, MinHeight: 600, StateKey: "main",
		TitleBarStyle: mygo.TitleBarHiddenInset, TrafficLightPosition: &mygo.Point{X: 24, Y: 25}, TitleBarHeight: 40, Content: ui.View(d.store.View),
	})
	d.window = window
	preventFrameStall()
	if !kit.Mac {
		// Windows 上关闭主窗口就是退出。先走退出确认，取消时窗口还在。
		window.OnClose(func(e *mygo.CloseEvent) {
			if !d.quitting {
				e.PreventDefault()
				mygo.App.Quit()
			}
		})
	}
	window.OnClosed(func() {
		d.store.WindowClosed()
		if d.window == window {
			d.window = nil
		}
	})
}

func (d *desktop) lifecycle() {
	// 在 macOS 上关闭窗口只收起界面：任务、草稿和选中会话都保留，从 Dock 重新打开即可接上。
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.OnActivate(func(bool) {
		// 设置窗口在前面时，点 Dock 图标不应换成主窗口。
		if !d.settingsOpen() || !d.settingsWindow.IsVisible() || d.window == nil || d.window.IsDestroyed() || !d.window.IsVisible() {
			d.show()
		}
	})
	mygo.App.OnSecondInstance(func(args []string, dir string) {
		d.show()
		d.window.Update(func() { d.store.Launch(args, dir) })
	})
	mygo.App.OnOpenURL(func(url string) {
		// 由链接启动时，macOS 15 及更早版本会在启动完成前就送来网址，那时还不能建窗口。
		mygo.App.WhenReady(func() {
			d.show()
			d.window.Update(func() { d.store.OpenURL(url) })
		})
	})
	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		if !d.quitting && !e.SessionEnding && d.store.SettingsOpen() {
			// 设置里可能有未保存的更改，先在设置窗口里问清楚；确认后设置关闭，再走一遍退出。
			e.PreventDefault()
			d.queue.Post(func() {
				d.store.CloseSettings(func(closed bool) {
					if closed {
						mygo.App.Quit()
					}
				})
			})
			return
		}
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
				Parent: parent, Title: appName, Message: "退出 Biny？",
				Detail:  "任务可以由后台 Runtime Host 继续运行，需要人工授权的步骤会等你重新打开应用。也可以先暂停，下次打开后从已保存的进度继续。",
				Buttons: []string{"在后台继续并退出", "暂停并退出", "取消"}, CancelButton: 2,
			})
			mygo.RunOnMain(func() {
				quit := func() {
					d.confirming, d.quitting = false, true
					mygo.App.Quit()
				}
				switch {
				case err == nil && result.Button == 0:
					quit()
				case err == nil && result.Button == 1:
					d.store.PauseTasks(func(paused bool) {
						if paused {
							quit()
							return
						}
						d.confirming = false
					})
				default:
					d.confirming = false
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
		d.remotes.Close()
		d.quick.Close()
		d.store.Close()
	})
}

// chooseFiles 在 parent 上打开系统文件面板。取消时 done 收到空列表。
func (d *desktop) chooseFiles(parent *mygo.Window, done func([]string)) {
	// 系统面板会阻塞到用户选择，不能占用界面线程。
	go func() {
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: parent, Title: "添加附件", ButtonLabel: "添加", Multiple: true})
		if err != nil && !errors.Is(err, io.EOF) {
			log.Printf("选择文件失败：%v", err)
		}
		d.queue.Post(func() { done(paths) })
	}()
}

func (d *desktop) platform(layout host.Layout) app.Platform {
	return app.Platform{
		Shared: layout.Shared, CaptureBackgrounds: layout.CaptureBackgrounds, TextReader: layout.TextReader,
		CaptureWindow: func(done func([]byte, error)) {
			window := d.window
			if window == nil || window.IsDestroyed() {
				done(nil, fmt.Errorf("当前窗口已关闭"))
				return
			}
			// 画面在界面线程上重绘，编码放到后台，窗口不会卡住。
			go func() { done(window.CapturePage()) }()
		},
		CaptureSettings: d.captureSettings,
		Settings: app.SettingsWindow{ShowMain: d.show, Show: d.showSettings, Hide: d.hideSettings, Edited: func(edited bool) {
			if d.settingsOpen() {
				d.settingsWindow.SetDocumentEdited(edited)
			}
		}},
		NewPage: func(options mygo.WebViewOptions) (*mygo.WebView, error) {
			if d.window == nil || d.window.IsDestroyed() {
				return nil, fmt.Errorf("当前窗口已关闭")
			}
			return d.window.NewWebView(options)
		},
		EmbedPage: d.web.Show,
		ChooseFiles: func(done func([]string)) {
			d.chooseFiles(d.dialogParent(), func(paths []string) {
				if len(paths) > 0 {
					done(paths)
				}
			})
		},
		OpenURL: func(url string) {
			if err := mygo.Shell.OpenExternal(url); err != nil {
				log.Printf("打开链接失败：%v", err)
			}
		},
		// 项目内的相对路径用斜杠拼接，Windows 的文件资源管理器只认反斜杠。
		RevealPath: func(path string) { _ = mygo.Shell.RevealItem(filepath.FromSlash(path)) },
		Quit:       func() { mygo.App.Quit() },
		// 隔离档案常与正式版同时运行，登录项只属于共享模式。
		OpenAtLogin: func() bool { return layout.Shared && mygo.App.OpenAtLogin() },
		SetOpenAtLogin: func(on bool) error {
			if !layout.Shared {
				return fmt.Errorf("隔离档案不能设置登录时打开")
			}
			return mygo.App.SetOpenAtLogin(on)
		},
		Notify: func(title, body string, sound bool, open func()) {
			if d.window != nil && !d.window.IsDestroyed() && d.window.IsFocused() {
				return
			}
			note := mygo.NewNotification(mygo.NotificationOptions{Title: title, Body: body, Silent: !sound})
			note.OnClick(func() {
				d.show()
				d.window.Update(open)
			})
			// 首次发送会等用户决定是否允许通知，不能占用界面线程。
			go func() {
				if err := note.Show(); err != nil && !errors.Is(err, mygo.ErrNotificationsDenied) {
					log.Printf("发送通知失败：%v", err)
				}
			}()
		},
		ActivityState: d.setTrayState,
		Speak: func(text string, done func()) func() {
			ctx, cancel := context.WithCancel(context.Background())
			cmd := speechCommand(ctx)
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
	// anywhere 的菜单项不需要主窗口，在哪个窗口都直接生效。item 的在主窗口里进行，有弹窗时避让。
	anywhere := func(label, accelerator string, run func()) *mygo.MenuItem {
		if !kit.Mac {
			// Windows 的菜单快捷键先于内容处理，会抢走终端里的 Ctrl+K、Ctrl+L 等。界面自己登记了同样的组合键，焦点在终端时让给终端。
			accelerator = ""
		}
		return &mygo.MenuItem{Label: label, Accelerator: accelerator, Click: func(*mygo.MenuItem, *mygo.Window) { d.queue.Post(run) }}
	}
	item := func(label, accelerator string, run func()) *mygo.MenuItem {
		entry := anywhere(label, accelerator, nil)
		entry.Click = func(*mygo.MenuItem, *mygo.Window) {
			d.show()
			d.window.Update(func() {
				if !d.store.ModalOpen() {
					run()
				}
			})
		}
		return entry
	}
	role := func(role mygo.MenuRole, label string) *mygo.MenuItem { return &mygo.MenuItem{Role: role, Label: label} }
	return mygo.NewMenu([]*mygo.MenuItem{
		{Label: appName, Submenu: []*mygo.MenuItem{
			role(mygo.RoleAbout, "关于 "+appName),
			mygo.Separator(),
			anywhere("设置…", kit.Accelerator("settings"), func() { d.store.OpenSettings("") }),
			mygo.Separator(),
			role(mygo.RoleServices, "服务"),
			mygo.Separator(),
			role(mygo.RoleHide, "隐藏 "+appName), role(mygo.RoleHideOthers, "隐藏其他应用"), role(mygo.RoleUnhide, "显示全部"),
			mygo.Separator(),
			role(mygo.RoleQuit, "退出 "+appName),
		}},
		{Label: "文件", Submenu: []*mygo.MenuItem{
			item("新建任务", kit.Accelerator("new-task"), d.store.NewTopLevelTask),
			item("打开项目…", kit.Accelerator("open-project"), d.store.OpenProject),
			{Label: "快速对话", Click: func(*mygo.MenuItem, *mygo.Window) { d.toggleQuickChat() }},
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
			item("快速搜索", kit.Accelerator("search"), d.store.OpenSearch),
			item("显示或隐藏侧边栏", kit.Accelerator("toggle-sidebar"), d.store.ToggleSidebar),
			item("聚焦任务输入", kit.Accelerator("focus-input"), d.store.FocusInput),
			item("后台运行…", "", d.store.OpenRuntime),
			// 从设置窗口按下时截取设置，编辑界面都在主窗口里。
			{Label: "截取窗口…", Accelerator: kit.Accelerator("capture"), Click: func(_ *mygo.MenuItem, from *mygo.Window) {
				settings := d.settingsOpen() && from == d.settingsWindow
				d.show()
				d.window.Update(func() { d.store.CaptureWindow(settings) })
			}},
			mygo.Separator(),
			anywhere("实际大小", kit.Accelerator("zoom-reset"), func() { d.store.ChangeFontSize(0) }),
			anywhere("放大", zoomIn(), func() { d.store.ChangeFontSize(1) }),
			anywhere("缩小", kit.Accelerator("zoom-out"), func() { d.store.ChangeFontSize(-1) }),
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

// zoomIn 是「放大」的菜单组合键。没改过时菜单上写 ⌘+，与系统应用一致；按键由主窗口登记的 ⌘= 处理。
func zoomIn() string {
	if ui.Untrack(func() bool { return kit.Customized("zoom-in") }) {
		return kit.Accelerator("zoom-in")
	}
	return "CmdOrCtrl+Plus"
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
