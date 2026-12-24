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
}
