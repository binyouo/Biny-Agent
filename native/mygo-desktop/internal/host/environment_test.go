package host

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func layoutAt(t *testing.T, env map[string]string) (Layout, error) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("这里用的是 macOS 绝对路径，Windows 的规则由 TestWindowsLayout 检查")
	}
	return resolve(false, func(name string) string { return env[name] }, "/Applications/示例/Contents/MacOS/app", "/Users/someone")
}

func TestDefaultsUseTheBundleAndDailyData(t *testing.T) {
	layout, err := layoutAt(t, nil)
	if err == nil || !strings.Contains(err.Error(), "缺少共享模式入口") {
		t.Fatalf("缺少运行文件时应明确报错，得到 %v", err)
	}
	if !layout.Shared || layout.AgentDir != "/Users/someone/.biny/agent" || layout.DataDir != "/Users/someone/Library/Application Support/Biny/native" {
		t.Errorf("没有旧数据的新用户也应使用日常数据目录：%+v", layout)
	}
	layout, _ = layoutAt(t, map[string]string{"BINY_MYGO_MODE": "isolated"})
	if layout.Shared || layout.AgentDir != "/Users/someone/Library/Application Support/Biny Isolated/agent" {
		t.Errorf("隔离模式的数据目录 %q", layout.AgentDir)
	}
	if layout.Node != "/Applications/示例/Contents/Resources/runtime/bin/node" {
		t.Errorf("Node 路径 %q", layout.Node)
	}
}

// 日常数据的密钥会交给后台，安装好的应用不能被环境变量指到别的程序上。
func TestInstalledAppRunsOnlyItsOwnRuntime(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("这里用的是 macOS 的应用目录")
	}
	contents := t.TempDir()
	own := filepath.Join(contents, "Resources", "runtime")
	for _, file := range []string{"bin/node", "shared/main.mjs"} {
		path := filepath.Join(own, file)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, nil, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	env := map[string]string{"BINY_MYGO_RUNTIME": "/tmp/other", "BINY_MYGO_NODE": "/tmp/other/node"}
	layout, err := resolve(false, func(name string) string { return env[name] }, filepath.Join(contents, "MacOS", "app"), "/Users/someone")
	if err != nil || layout.Node != filepath.Join(own, "bin", "node") || layout.Entry != filepath.Join(own, "shared") {
		t.Fatalf("应用使用了外部指定的程序：%+v %v", layout, err)
	}
	got := ServiceEnvironment([]string{"NODE_OPTIONS=--require evil", "DYLD_INSERT_LIBRARIES=/tmp/x", "BINY_KEY_FD=9", "BINY_AGENT_DIR=/a", "NODE_EXTRA_CA_CERTS=/ca"})
	if !slices.Equal(got, []string{"BINY_AGENT_DIR=/a", "NODE_EXTRA_CA_CERTS=/ca"}) {
		t.Fatalf("后台环境 %v", got)
	}
}

func TestEnvironmentDropsFormalSettings(t *testing.T) {
	root := t.TempDir()
	for _, file := range []string{"bin/node", "dist/desktop/bridge/main.js"} {
		path := filepath.Join(root, file)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, nil, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	layout, err := layoutAt(t, map[string]string{"BINY_MYGO_RUNTIME": root, "BINY_MYGO_DATA_DIR": "/tmp/isolated"})
	if err != nil {
		t.Fatal(err)
	}
	env := layout.Environment([]string{
		"PATH=/usr/bin:/custom", "HOME=/Users/someone", "BINY_AGENT_DIR=/Users/someone/.biny/agent", "BINY_KEYCHAIN_SERVICE=com.biny.agent",
		"NODE_OPTIONS=--require evil", "ELECTRON_RUN_AS_NODE=1", "NODE_PATH=/dev", "MYGO_FRAME_STATS=1",
	})
	for _, want := range []string{"BINY_AGENT_DIR=/tmp/isolated/agent", "BINY_KEYCHAIN_SERVICE=" + KeychainService, "HOME=/Users/someone"} {
		if !slices.Contains(env, want) {
			t.Errorf("缺少 %s：%v", want, env)
		}
	}
	for _, entry := range env {
		for _, banned := range []string{"NODE_", "ELECTRON_", "MYGO_", "com.biny.agent", ".biny/agent"} {
			if strings.Contains(entry, banned) && !strings.HasPrefix(entry, "BINY_KEYCHAIN_SERVICE=com.biny.isolated") {
				t.Errorf("不应继承 %s", entry)
			}
		}
		if path, ok := strings.CutPrefix(entry, "PATH="); ok && !strings.HasPrefix(path, "/usr/bin:/custom:/opt/homebrew/bin") {
			t.Errorf("PATH 顺序不对：%s", path)
		}
	}
}

// 从 Finder 启动时没有语言设置，终端里的中文要靠 UTF-8 才能正常显示；用户自己设过的不改。
func TestEnvironmentLocale(t *testing.T) {
	for _, tc := range []struct {
		current []string
		want    string
	}{
		{nil, "LANG=en_US.UTF-8"},
		{[]string{"LANG="}, "LANG=en_US.UTF-8"},
		{[]string{"LANG=zh_CN.UTF-8"}, "LANG=zh_CN.UTF-8"},
		{[]string{"LC_ALL=ja_JP.UTF-8"}, ""},
		{[]string{"LC_CTYPE=UTF-8"}, ""},
	} {
		got := ""
		for _, entry := range (Layout{}).Environment(tc.current) {
			if strings.HasPrefix(entry, "LANG=") {
				got = entry
			}
		}
		if got != tc.want {
			t.Errorf("%q 得到 %q，想要 %q", tc.current, got, tc.want)
		}
	}
}

func TestSharedProfileAndIsolation(t *testing.T) {
	home := t.TempDir()
	runtime := filepath.Join(home, "runtime")
	for name, contents := range map[string]string{
		"runtime/bin/node": "", "runtime/dist/desktop/bridge/main.js": "", "runtime/shared/main.mjs": "",
		".config/biny/desktop-host.json": `{"executable":"/old/uninstalled/Electron.app/Contents/MacOS/Electron"}`,
	} {
		file := filepath.Join(home, name)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	vars := map[string]string{"BINY_MYGO_RUNTIME": runtime}
	at := func() Layout {
		l, err := resolve(false, func(k string) string { return vars[k] }, "/app", home)
		if err != nil {
			t.Fatal(err)
		}
		return l
	}
	l := at()
	if !l.Shared || l.Node != filepath.Join(runtime, "bin", "node") || l.Entry != filepath.Join(runtime, "shared") || l.AgentDir != filepath.Join(home, ".biny", "agent") {
		t.Fatal(l)
	}
	env := l.Environment([]string{"HOME=" + home, "BINY_KEYCHAIN_SERVICE=test", "BINY_AGENT_DIR=test", "ELECTRON_RUN_AS_NODE=1"})
	if !slices.Contains(env, "BINY_MYGO_SHARED=1") || strings.Contains(strings.Join(env, " "), "=test") || slices.Contains(env, "ELECTRON_RUN_AS_NODE=1") {
		t.Fatal(env)
	}
	if l.App != "" || strings.Contains(strings.Join(env, " "), "BINY_MYGO_APP=") {
		t.Fatal("开发运行时不应登记启动位置")
	}
	vars["BINY_MYGO_MODE"] = "isolated"
	if at().Shared {
		t.Fatal("未优先采用隔离模式")
	}
	delete(vars, "BINY_MYGO_MODE")
	vars["BINY_MYGO_DATA_DIR"] = filepath.Join(home, "test")
	if at().Shared {
		t.Fatal("自定义测试目录应默认隔离")
	}
	vars["BINY_MYGO_MODE"] = "shared"
	if !at().Shared {
		t.Fatal("显式共享未生效")
	}
	vars["BINY_MYGO_MODE"] = "share"
	if _, err := resolve(false, func(k string) string { return vars[k] }, "/app", home); err == nil || !strings.Contains(err.Error(), "无效的 BINY_MYGO_MODE") {
		t.Fatalf("未知模式值应报错，得到 %v", err)
	}
}

// Windows 的规则在每个平台上都检查：数据目录、程序名、默认模式和环境变量。
func TestWindowsLayout(t *testing.T) {
	home := t.TempDir()
	appData, install := filepath.Join(home, "AppData", "Roaming"), filepath.Join(home, "Programs", "Biny")
	for _, name := range []string{"runtime/bin/node.exe", "runtime/dist/desktop/bridge/main.js", "runtime/shared/main.mjs"} {
		file := filepath.Join(install, name)
		if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	vars := map[string]string{}
	at := func() Layout {
		l, err := resolve(true, func(name string) string { return vars[name] }, filepath.Join(install, "Biny.exe"), home)
		if err != nil {
			t.Fatal(err)
		}
		return l
	}
	l := at()
	if !l.Shared || l.Node != filepath.Join(install, "runtime", "bin", "node.exe") || l.Entry != filepath.Join(install, "runtime", "shared") {
		t.Fatalf("新用户也应使用共享模式：%+v", l)
	}
	if l.DataDir != filepath.Join(appData, "Biny", "native") {
		t.Fatalf("数据目录 %q", l.DataDir)
	}
	env := l.Environment([]string{`Path=C:\Windows;C:\Tools`, "Biny_Agent_Dir=x", "Node_Options=--require evil", "npm_config_x=1", "NODE_EXTRA_CA_CERTS=ca.pem", `=C:=C:\work`})
	if want := []string{`Path=C:\Windows;C:\Tools`, "NODE_EXTRA_CA_CERTS=ca.pem", `=C:=C:\work`, "BINY_MYGO_APP=" + filepath.Join(install, "Biny.exe"), "BINY_MYGO_SHARED=1"}; !slices.Equal(env, want) {
		t.Fatalf("环境变量 %q", env)
	}
	vars["APPDATA"], vars["BINY_MYGO_MODE"] = filepath.Join(home, "漫游"), "isolated"
	l = at()
	if l.Shared || l.DataDir != filepath.Join(home, "漫游", "Biny Isolated") || l.Node != filepath.Join(install, "runtime", "bin", "node.exe") {
		t.Fatalf("隔离模式 %+v", l)
	}
}
