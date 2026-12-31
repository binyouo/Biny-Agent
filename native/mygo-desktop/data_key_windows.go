package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"unsafe"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/host"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/vault"
	"golang.org/x/sys/windows"
)

// legacyOpener 解开 Electron 版的加密内容。密钥由系统按当前用户加密后存在 Local State 里。
func legacyOpener(desktop string) func([]byte) ([]byte, error) {
	key := sync.OnceValues(func() ([]byte, error) {
		raw, err := os.ReadFile(filepath.Join(desktop, "Local State"))
		if err != nil {
			return nil, err
		}
		var state struct {
			Crypt struct {
				Key string `json:"encrypted_key"`
			} `json:"os_crypt"`
		}
		if err := json.Unmarshal(raw, &state); err != nil {
			return nil, err
		}
		sealed, err := base64.StdEncoding.DecodeString(state.Crypt.Key)
		if err != nil {
			return nil, err
		}
		body, ok := strings.CutPrefix(string(sealed), "DPAPI")
		if !ok || body == "" {
			return nil, errors.New("旧版密钥的格式不对")
		}
		data := []byte(body)
		in, out := windows.DataBlob{Size: uint32(len(data)), Data: &data[0]}, windows.DataBlob{}
		if err := windows.CryptUnprotectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
			return nil, err
		}
		defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
		return append([]byte(nil), unsafe.Slice(out.Data, out.Size)...), nil
	})
	return func(payload []byte) ([]byte, error) {
		secret, err := key()
		if err != nil {
			return nil, fmt.Errorf("读取旧版密钥失败：%w", err)
		}
		return vault.OpenLegacyWindows(secret, payload)
	}
}

// runService 启动后台进程并等它结束。Windows 不能替换当前进程，退出码原样带回。
func runService(layout host.Layout, home string, args []string) error {
	key, err := dataKey(layout, home)
	if err != nil {
		return err
	}
	cmd := exec.Command(layout.Node, append([]string{layout.Entry}, args...)...)
	cmd.Env = append(host.ServiceEnvironment(os.Environ()), "BINY_KEY="+base64.StdEncoding.EncodeToString(key))
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	err = cmd.Run()
	if cmd.ProcessState != nil {
		os.Exit(cmd.ProcessState.ExitCode())
	}
	return err
}
