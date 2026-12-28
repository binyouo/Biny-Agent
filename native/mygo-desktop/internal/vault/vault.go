// Package vault 保管加密凭据文件用的密钥，并把 Electron 版留下的凭据转成新格式。
package vault

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

const (
	// Service 与 Account 是数据密钥在系统钥匙串里的位置。
	Service = "com.biny.vault"
	Account = "data-key"
	keySize = 32
	// magic 标明格式版本，与 src/config/sealedFile.ts 一致。
	magic = "BNY1"
)

// ErrLocked 表示已有加密数据，但钥匙串里没有对应的密钥。此时不能新建密钥，否则旧数据再也解不开。
var ErrLocked = errors.New("已有加密的凭据，但钥匙串里找不到对应的密钥")

// Secrets 是系统钥匙串。没有保存过时 Get 返回 missing 指定的错误。
type Secrets interface {
	Get(key string) ([]byte, error)
	Set(key string, value []byte) error
}

// Key 读取数据密钥。create 为真且 sealed 都不存在时新建一把。
func Key(secrets Secrets, missing error, create bool, sealed ...string) ([]byte, error) {
	key, err := secrets.Get(Account)
	if err == nil {
		if len(key) != keySize {
			return nil, fmt.Errorf("钥匙串里的数据密钥长度不对（%d 字节）", len(key))
		}
		return key, nil
	}
	if !errors.Is(err, missing) {
		return nil, fmt.Errorf("读取钥匙串失败：%w", err)
	}
	for _, path := range sealed {
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			return nil, ErrLocked
		}
	}
	if !create {
		return nil, errors.New("还没有数据密钥，请先打开一次 Biny")
	}
	key = make([]byte, keySize)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	if err := secrets.Set(Account, key); err != nil {
		return nil, fmt.Errorf("保存数据密钥失败：%w", err)
	}
	// 重新读一遍，确认真的存进去了，再用它加密数据。
	stored, err := secrets.Get(Account)
	if err != nil || !bytes.Equal(stored, key) {
		return nil, fmt.Errorf("数据密钥保存后读不回来：%v", err)
	}
	return key, nil
}

func gcm(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Seal 用 AES-256-GCM 加密，返回可以直接写进文件的文本。
func Seal(key, plain []byte) (string, error) {
	aead, err := gcm(key)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(aead.Seal(append([]byte(magic), nonce...), nonce, plain, []byte(magic))), nil
}

// Open 解开 Seal 的结果。
func Open(key []byte, sealed string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(string(bytes.TrimSpace([]byte(sealed))))
	if err != nil {
		return nil, err
	}
	aead, err := gcm(key)
	if err != nil {
		return nil, err
	}
	if len(raw) < len(magic)+aead.NonceSize() || string(raw[:len(magic)]) != magic {
		return nil, errors.New("不是 Biny 的加密文件")
	}
	raw = raw[len(magic):]
	return aead.Open(nil, raw[:aead.NonceSize()], raw[aead.NonceSize():], []byte(magic))
}

// Migrate 把 Electron 加密的 old 转成 target。旧文件始终保留；target 已存在或没有旧文件时什么也不做。
// 写好后重新读出来，与旧内容完全相同才放到正式位置。
func Migrate(key []byte, old, target string, legacy func([]byte) ([]byte, error)) (bool, error) {
	if _, err := os.Stat(target); !errors.Is(err, os.ErrNotExist) {
		return false, err
	}
	raw, err := os.ReadFile(old)
	if errors.Is(err, os.ErrNotExist) || err == nil && len(bytes.TrimSpace(raw)) == 0 {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	payload, err := base64.StdEncoding.DecodeString(string(bytes.TrimSpace(raw)))
	if err != nil {
		return false, fmt.Errorf("旧凭据文件已损坏：%w", err)
	}
	plain, err := legacy(payload)
	if err != nil {
		return false, fmt.Errorf("解不开旧凭据：%w", err)
	}
	if !json.Valid(plain) {
		return false, errors.New("旧凭据解密后的内容无效")
	}
	sealed, err := Seal(key, plain)
	if err != nil {
		return false, err
	}
	file, err := os.CreateTemp(filepath.Dir(target), filepath.Base(target)+".*.tmp")
	if err != nil {
		return false, err
	}
	defer os.Remove(file.Name())
	_, err = file.WriteString(sealed)
	err = errors.Join(err, file.Sync(), file.Close())
	if err != nil {
		return false, err
	}
	written, err := os.ReadFile(file.Name())
	if err != nil {
		return false, err
	}
	if back, err := Open(key, string(written)); err != nil || !bytes.Equal(back, plain) {
		return false, fmt.Errorf("新凭据文件核对不一致：%v", err)
	}
	// 用硬链接放到正式位置：目标已存在时失败，不会盖掉另一个进程刚写好的内容。
	if err := os.Link(file.Name(), target); err != nil && !errors.Is(err, os.ErrExist) {
		return false, err
	}
	return true, nil
}
