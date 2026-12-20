package host

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func layoutAt(t *testing.T, env map[string]string) (Layout, error) {
	t.Helper()
	return Resolve(func(name string) string { return env[name] }, "/Applications/示例/Contents/MacOS/app", "/Users/someone")
}

func TestDefaultsStayInsideTheBundleAndBetaDirectory(t *testing.T) {
	layout, err := layoutAt(t, nil)
	if err == nil || !strings.Contains(err.Error(), "应用内缺少运行文件") {
		t.Fatalf("缺少运行文件时应明确报错，得到 %v", err)
	}
	if layout.AgentDir != "/Users/someone/Library/Application Support/Biny MyGo Beta/agent" {
		t.Errorf("数据目录 %q", layout.AgentDir)
	}
	if layout.Node != "/Applications/示例/Contents/Resources/runtime/bin/node" {
		t.Errorf("Node 路径 %q", layout.Node)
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
	layout, err := layoutAt(t, map[string]string{"BINY_MYGO_RUNTIME": root, "BINY_MYGO_DATA_DIR": "/tmp/beta"})
	if err != nil {
		t.Fatal(err)
	}
	env := layout.Environment([]string{
		"PATH=/usr/bin:/custom", "HOME=/Users/someone", "BINY_AGENT_DIR=/Users/someone/.biny/agent", "BINY_KEYCHAIN_SERVICE=com.biny.agent",
		"NODE_OPTIONS=--require evil", "ELECTRON_RUN_AS_NODE=1", "NODE_PATH=/dev", "MYGO_FRAME_STATS=1",
	})
	for _, want := range []string{"BINY_AGENT_DIR=/tmp/beta/agent", "BINY_KEYCHAIN_SERVICE=" + KeychainService, "HOME=/Users/someone"} {
		if !slices.Contains(env, want) {
			t.Errorf("缺少 %s：%v", want, env)
		}
	}
	for _, entry := range env {
		for _, banned := range []string{"NODE_", "ELECTRON_", "MYGO_", "com.biny.agent", ".biny/agent"} {
			if strings.Contains(entry, banned) && !strings.HasPrefix(entry, "BINY_KEYCHAIN_SERVICE=com.biny.mygo") {
				t.Errorf("不应继承 %s", entry)
			}
		}
		if path, ok := strings.CutPrefix(entry, "PATH="); ok && !strings.HasPrefix(path, "/usr/bin:/custom:/opt/homebrew/bin") {
			t.Errorf("PATH 顺序不对：%s", path)
		}
	}
}

func TestSharedProfileAndIsolation(t *testing.T) {
	home := t.TempDir()
	runtime := filepath.Join(home, "runtime")
	electron := filepath.Join(home, "electron/Electron.app/Contents/MacOS/Electron")
	for name, contents := range map[string]string{
		"runtime/bin/node": "", "runtime/dist/desktop/bridge/main.js": "", "runtime/shared/main.mjs": "",
		"Library/Application Support/Biny/workspaces/default/desktop-state.json": "{}",
		"electron/Electron.app/Contents/MacOS/Electron":                          "",
		".config/biny/desktop-host.json":                                         `{"executable":"/old/uninstalled/Electron.app/Contents/MacOS/Electron"}`,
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
	resolve := func() Layout {
		l, err := Resolve(func(k string) string { return vars[k] }, "/app", home)
		if err != nil {
			t.Fatal(err)
		}
		return l
	}
	l := resolve()
	if !l.Shared || l.Node != electron || l.Entry != filepath.Join(runtime, "shared") || l.AgentDir != filepath.Join(home, ".biny", "agent") {
		t.Fatal(l)
	}
	env := l.Environment([]string{"HOME=" + home, "BINY_KEYCHAIN_SERVICE=test", "BINY_AGENT_DIR=test", "ELECTRON_RUN_AS_NODE=1"})
	if !slices.Contains(env, "BINY_MYGO_SHARED=1") || strings.Contains(strings.Join(env, " "), "=test") || slices.Contains(env, "ELECTRON_RUN_AS_NODE=1") {
		t.Fatal(env)
	}
	vars["BINY_MYGO_MODE"] = "isolated"
	if resolve().Shared {
		t.Fatal("未优先采用隔离模式")
	}
	delete(vars, "BINY_MYGO_MODE")
	vars["BINY_MYGO_DATA_DIR"] = filepath.Join(home, "test")
	if resolve().Shared {
		t.Fatal("自定义测试目录应默认隔离")
	}
	vars["BINY_MYGO_MODE"] = "shared"
	if !resolve().Shared {
		t.Fatal("显式共享未生效")
	}
	vars["BINY_MYGO_MODE"] = "share"
	if _, err := Resolve(func(k string) string { return vars[k] }, "/app", home); err == nil || !strings.Contains(err.Error(), "无效的 BINY_MYGO_MODE") {
		t.Fatalf("未知模式值应报错，得到 %v", err)
	}
}
