package main

import (
	"errors"
	"sync"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/host"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/vault"
	"github.com/egoist/mygo"
)

// keyCache 记住已经取出的数据密钥，后台重启时不再打扰用户。失败不记，用户点重试时重新取。
type keyCache struct {
	sync.Mutex
	key []byte
}

func (c *keyCache) get(layout host.Layout, home string) ([]byte, error) {
	c.Lock()
	defer c.Unlock()
	if c.key != nil {
		return c.key, nil
	}
	key, err := dataKey(layout, home)
	if err == nil {
		c.key = key
	}
	return key, err
}

// dataKey 从系统钥匙串取出数据密钥。第一次运行时生成，并把 Electron 版留下的加密文件转存一份，旧文件保持原样。
func dataKey(layout host.Layout, home string) ([]byte, error) {
	key, err := vault.Prepare(mygo.Secrets.Service(vault.Service), mygo.ErrSecretNotFound, vault.Files(home, layout.Desktop), legacyOpener(layout.Desktop))
	if err != nil {
		return nil, errors.Join(errors.New("无法读取加密的凭据，请允许 Biny 访问钥匙串后重试"), err)
	}
	return key, nil
}

func isServiceFlag(arg string) bool {
	return arg == "--biny-runtime-host" || arg == "--biny-memory-owner"
}
