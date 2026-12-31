package desk

// Shell 是各页面共用的入口：桌面接口、本机偏好、提示和系统动作。页面不直接接触窗口。
type Shell struct {
	Client *Client
	Prefs  *Prefs
	// Tell 显示一条普通提示，Fail 显示一条失败提示，Saved 提示文件已保存并可以定位到它。
	Tell  func(string)
	Fail  func(error)
	Saved func(text, path string)
	// OpenURL 在系统浏览器打开网址，RevealPath 在访达中显示文件。
	OpenURL    func(string)
	RevealPath func(string)
	// ChooseFiles 打开系统文件面板，取消时不回调。
	ChooseFiles func(func([]string))
	// GrantPermission 引导用户授予屏幕录制（screen-recording）或辅助功能（accessibility）权限，结束后在界面线程回调一次，结果需要重新读取。
	// 只有 macOS 提供。系统把随包组件的权限也记在 Biny 名下，所有入口授权的都是 Biny。
	GrantPermission func(kind string, done func(error))
}
