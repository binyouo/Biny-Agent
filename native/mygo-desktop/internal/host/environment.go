// Package host 决定适配器用哪些文件启动，以及数据放在哪里。
package host

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// KeychainService 是隔离模式专用的钥匙串服务名，与日常数据的 com.biny.agent 完全分开。
const KeychainService = "com.biny.isolated"

// Layout 是启动所需的绝对路径。
type Layout struct {
	windows                                 bool
	Shared                                  bool
	DataDir, AgentDir, LogFile, Node, Entry string
	// CaptureBackgrounds 是截图背景图的目录，只用于界面，缺少时不影响启动。
	CaptureBackgrounds string
	// TextReader 是随包的本机文字识别程序，截图时用来找出邮箱。
	TextReader string
	// PermissionHelper 查询和登记 macOS 的屏幕录制、辅助功能权限。
	PermissionHelper string
	// App 是安装好的界面程序，只在共享模式使用随包运行时的时候填写，后台据此登记启动位置，供命令行版唤起。
	App string
}

// Resolve 选择桌面档案与运行时。隔离模式使用包内 Node，共享模式使用随包的辅助程序。
func Resolve(getenv func(string) string, executable, home string) (Layout, error) {
	return resolve(runtime.GOOS == "windows", getenv, executable, home)
}

func resolve(windows bool, getenv func(string) string, executable, home string) (Layout, error) {
	appData, resources := filepath.Join(home, "Library", "Application Support"), filepath.Join(filepath.Dir(executable), "..", "Resources")
	nodeName, electron := "node", filepath.Join("Electron.app", "Contents", "MacOS", "Electron")
	if windows {
		appData, resources = getenv("APPDATA"), filepath.Dir(executable)
		if appData == "" {
			appData = filepath.Join(home, "AppData", "Roaming")
		}
		nodeName, electron = "node.exe", "electron.exe"
	}
	mode := strings.TrimSpace(getenv("BINY_MYGO_MODE"))
	dataDir := getenv("BINY_MYGO_DATA_DIR")
	// 默认使用 Biny 的日常数据。显式测试目录始终默认隔离。
	shared := mode == "shared" || mode == "" && dataDir == ""
	if dataDir == "" {
		dataDir = filepath.Join(appData, "Biny Isolated")
		if shared {
			// 与 Electron 辅助程序的 userData 同在一处，界面自己的文件单独放一层。
			dataDir = filepath.Join(appData, "Biny", "native")
		}
	}
	runtime := getenv("BINY_MYGO_RUNTIME")
	bundled := runtime == ""
	if bundled {
		runtime = filepath.Join(resources, "runtime")
	}
	node := getenv("BINY_MYGO_NODE")
	if node == "" {
		node = filepath.Join(runtime, "bin", nodeName)
	}
	layout := Layout{
		windows: windows,
		DataDir: filepath.Clean(dataDir), AgentDir: filepath.Join(dataDir, "agent"), LogFile: filepath.Join(dataDir, "logs", "adapter.log"),
		Node: filepath.Clean(node), Entry: filepath.Join(runtime, "dist", "desktop", "bridge", "main.js"),
		CaptureBackgrounds: filepath.Join(runtime, "shared", "out", "renderer", "capture-backgrounds"),
		TextReader:         filepath.Join(runtime, "out", "native", "activity-ocr"),
		PermissionHelper:   filepath.Join(runtime, "out", "native", "activity-input-monitor"),
	}
	if mode != "" && mode != "isolated" && mode != "shared" {
		return layout, fmt.Errorf("无效的 BINY_MYGO_MODE：%q（仅支持 isolated 或 shared）", mode)
	}
	if shared {
		layout.Shared = true
		if bundled {
			layout.App = executable
		}
		layout.AgentDir = filepath.Join(home, ".biny", "agent")
		layout.Entry = filepath.Join(runtime, "shared")
		if _, err := os.Stat(filepath.Join(layout.Entry, "main.mjs")); err != nil {
			return layout, fmt.Errorf("缺少共享模式入口：%w", err)
		}
		layout.Node = filepath.Join(filepath.Dir(runtime), "electron", electron)
	}
	for _, path := range []string{layout.DataDir, layout.Node, layout.Entry} {
		if !filepath.IsAbs(path) {
			return layout, fmt.Errorf("需要绝对路径：%s", path)
		}
	}
	for _, path := range []string{layout.Node, layout.Entry} {
		if _, err := os.Stat(path); err != nil {
			return layout, fmt.Errorf("应用内缺少运行文件：%s", path)
		}
	}
	return layout, nil
}

// Environment 生成子进程环境。丢弃所有 BINY_*、Electron 和 Node 注入项（保留证书相关变量），根据当前模式写入共享标记或隔离设置。
func (l Layout) Environment(current []string) []string {
	service := KeychainService
	path, home, locale := "", "", false
	env := slices.DeleteFunc(slices.Clone(current), func(entry string) bool {
		name, value, _ := strings.Cut(entry, "=")
		// Windows 的变量名不区分大小写。
		switch name = strings.ToUpper(name); name {
		case "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED":
			return false
		case "BINY_MYGO_KEYCHAIN_SERVICE":
			// 测试用独立的服务名，正式包内不设置这个变量。
			if value != "" {
				service = value
			}
		case "HOME":
			home = value
		case "PATH":
			path = value
			return !l.windows
		case "LC_ALL", "LC_CTYPE", "LANG":
			locale = locale || value != ""
		}
		return slices.ContainsFunc([]string{"BINY_", "ELECTRON_", "NODE_", "NPM_", "MYGO_"}, func(prefix string) bool { return strings.HasPrefix(name, prefix) })
	})
	// 从开始菜单启动的 Windows 程序已有完整的 PATH。
	if !l.windows {
		env = append(env, "PATH="+searchPath(path, home))
		// 从 Finder 启动时没有语言设置，终端会按 ASCII 处理中文，显示成乱码或转义字符。
		if !locale {
			env = append(env, "LANG=en_US.UTF-8")
		}
	}
	if l.Shared {
		if l.App != "" {
			env = append(env, "BINY_MYGO_APP="+l.App)
		}
		return append(env, "BINY_MYGO_SHARED=1")
	}
	return append(env, "BINY_AGENT_DIR="+l.AgentDir, "BINY_KEYCHAIN_SERVICE="+service)
}

// searchPath 补上 Finder 启动时缺少的常用工具目录，终端里已有的顺序保持不变。
func searchPath(path, home string) string {
	parts := strings.Split(path, ":")
	extras := []string{"/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"}
	if home != "" {
		extras = append(extras,
			filepath.Join(home, ".local", "bin"),
			filepath.Join(home, ".cargo", "bin"),
			filepath.Join(home, ".volta", "bin"),
			filepath.Join(home, ".mise", "shims"),
		)
	}
	for _, dir := range extras {
		if !slices.Contains(parts, dir) {
			parts = append(parts, dir)
		}
	}
	return strings.Trim(strings.Join(parts, ":"), ":")
}
