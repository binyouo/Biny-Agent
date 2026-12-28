//go:build !windows

package main

import (
	"fmt"
	"os"
	"sync"
	"syscall"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/host"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/vault"
	"github.com/egoist/mygo"
)

// legacyOpener 解开 Electron 版的加密内容，口令在钥匙串里，用到时才读，只问用户一次。
func legacyOpener(string) func([]byte) ([]byte, error) {
	password := sync.OnceValues(func() ([]byte, error) {
		return mygo.Secrets.Service(vault.LegacyService).Get(vault.LegacyAccount)
	})
	return func(payload []byte) ([]byte, error) {
		secret, err := password()
		if err != nil {
			return nil, fmt.Errorf("读取旧版密钥失败：%w", err)
		}
		return vault.OpenLegacyMac(string(secret), payload)
	}
}

// runService 把当前进程换成后台进程，进程号、标准错误和与调用方的通道都保持不变。成功时不返回。
func runService(layout host.Layout, home string, args []string) error {
	key, err := dataKey(layout, home)
	if err != nil {
		return err
	}
	pipe, err := bridge.KeyPipe(key)
	if err != nil {
		return err
	}
	// 复制出来的描述符不带 CLOEXEC，换成新程序后仍然有效。
	fd, err := syscall.Dup(int(pipe.Fd()))
	if err != nil {
		return err
	}
	return syscall.Exec(layout.Node, append([]string{layout.Node, layout.Entry}, args...), append(host.ServiceEnvironment(os.Environ()), fmt.Sprintf("BINY_KEY_FD=%d", fd)))
}
