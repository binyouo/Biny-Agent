package main

import (
	"log"

	"github.com/egoist/mygo"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/app"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// startTray 在菜单栏放一个图标，关掉窗口后也能看到并控制 Computer History。
// 只有共享模式创建：隔离档案常与正式版同时运行，两个相同图标分不清。
func (d *desktop) startTray(shared bool) {
	if !shared {
		return
	}
	tray, err := mygo.NewTray(mygo.TrayOptions{ID: "biny", ToolTip: appName, Menu: d.trayMenu("")})
	if err == nil {
		err = tray.SetIconSize(kit.AppIconPNG(), false, 18, 18)
	}
	if err != nil {
		log.Printf("菜单栏图标不可用：%v", err)
		return
	}
	d.tray = tray
}

func (d *desktop) setTrayState(state string) {
	if d.tray != nil {
		d.tray.SetMenu(d.trayMenu(state))
	}
}

func (d *desktop) trayMenu(state string) *mygo.Menu {
	status, toggle := app.TrayLabels(state)
	item := func(label string, run func()) *mygo.MenuItem {
		return &mygo.MenuItem{Label: label, Click: func(*mygo.MenuItem, *mygo.Window) { run() }}
	}
	// 需要看结果的操作先显示窗口；开关只更新状态，出错时界面里会提示。
	shown := func(run func()) func() {
		return func() {
			d.show()
			d.window.Update(run)
		}
	}
	return mygo.NewMenu([]*mygo.MenuItem{
		item("打开 Biny", d.show),
		item("快速对话", d.toggleQuickChat),
		mygo.Separator(),
		{Label: status, Disabled: true},
		item(toggle, func() { d.queue.Post(d.store.ToggleActivity) }),
		item("生成今日摘要", shown(d.store.ShowTodayActivity)),
		item("Computer History 设置…", func() { d.queue.Post(func() { d.store.OpenSettings("Computer History") }) }),
		mygo.Separator(),
		item("退出 Biny", mygo.App.Quit),
	})
}
