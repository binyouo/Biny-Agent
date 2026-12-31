package permission

import (
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Mac 通过随包的 activity-input-monitor 查询和登记。它由 Biny 启动，系统把权限记在 Biny 名下；
// 每次查询都用新进程，不会读到进程内缓存的旧结果。
type Mac struct {
	Helper, Executable, BundleID string
	OpenURL                      func(string) error
	RevealPath                   func(string)
}

func command(name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, name, args...).Output()
	if err != nil {
		return nil, fmt.Errorf("%s: %w", filepath.Base(name), err)
	}
	return out, nil
}

func (m Mac) Status() (Status, error) {
	var status Status
	out, err := command(m.Helper, "--permission-guide")
	if err != nil {
		return status, err
	}
	return status, json.Unmarshal(out, &status)
}

func (m Mac) Request(kind Kind) error {
	_, err := command(m.Helper, "--request-permission", string(kind))
	return err
}

func (m Mac) Reset(kind Kind) error {
	service := "Accessibility"
	if kind == ScreenRecording {
		service = "ScreenCapture"
	}
	_, err := command("/usr/bin/tccutil", "reset", service, m.BundleID)
	return err
}

func (m Mac) OpenSettings(kind Kind) error { return m.OpenURL(SettingsURL(kind)) }

func (m Mac) Bundle() string {
	app := filepath.Dir(filepath.Dir(filepath.Dir(m.Executable)))
	if !strings.HasSuffix(app, ".app") {
		return ""
	}
	return app
}

func (m Mac) Reveal(path string) { m.RevealPath(path) }

// SettingsURL 打开系统设置里对应的隐私页面。
func SettingsURL(kind Kind) string {
	pane := "Privacy_Accessibility"
	if kind == ScreenRecording {
		pane = "Privacy_ScreenCapture"
	}
	return "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?" + pane
}
