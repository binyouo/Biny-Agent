package vault

import (
	"errors"
	"fmt"
	"path/filepath"
)

// Files 是需要数据密钥的文件：旧文件由 Electron 加密，新文件由本包加密。
type File struct{ Old, New string }

// Files 列出 home 与桌面数据目录 desktop 下的加密文件。
func Files(home, desktop string) []File {
	config, workspace := filepath.Join(home, ".config", "biny"), filepath.Join(desktop, "workspaces", "default")
	return []File{
		{filepath.Join(config, "credentials.enc"), filepath.Join(config, "credentials.sealed")},
		{filepath.Join(workspace, "remote-access.enc"), filepath.Join(workspace, "remote-access.sealed")},
	}
}

// Prepare 取出数据密钥，并把还没转存的旧文件转成新格式。legacy 只在确有旧文件要转时调用，避免多弹一次钥匙串授权。
// 旧文件转存失败时返回错误，不能当成没有凭据继续启动，否则之后保存的新文件会让旧凭据再也没有机会转过来。
func Prepare(secrets Secrets, missing error, files []File, legacy func([]byte) ([]byte, error)) ([]byte, error) {
	sealed := make([]string, 0, len(files))
	for _, file := range files {
		sealed = append(sealed, file.New)
	}
	key, err := Key(secrets, missing, true, sealed...)
	if err != nil {
		return nil, err
	}
	var failures []error
	for _, file := range files {
		if _, err := Migrate(key, file.Old, file.New, legacy); err != nil {
			failures = append(failures, fmt.Errorf("%s：%w", filepath.Base(file.Old), err))
		}
	}
	return key, errors.Join(failures...)
}
