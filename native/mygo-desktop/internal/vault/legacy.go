package vault

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/pbkdf2"
	"crypto/sha1"
	"errors"
)

// Electron 在 macOS 上用钥匙串里「Biny Safe Storage」的口令加密。只在迁移旧凭据时读取。
const (
	LegacyService = "Biny Safe Storage"
	LegacyAccount = "Biny Key"
)

var errLegacy = errors.New("旧凭据的加密格式或口令不对")

// OpenLegacyMac 解开 Chromium os_crypt 的 v10 格式：PBKDF2-SHA1 派生 AES-128-CBC 密钥，PKCS#7 填充。
func OpenLegacyMac(password string, payload []byte) ([]byte, error) {
	body, ok := bytes.CutPrefix(payload, []byte("v10"))
	if !ok || len(body) == 0 || len(body)%aes.BlockSize != 0 {
		return nil, errLegacy
	}
	key, err := pbkdf2.Key(sha1.New, password, []byte("saltysalt"), 1003, 16)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	plain := make([]byte, len(body))
	cipher.NewCBCDecrypter(block, bytes.Repeat([]byte{' '}, aes.BlockSize)).CryptBlocks(plain, body)
	pad := int(plain[len(plain)-1])
	if pad == 0 || pad > aes.BlockSize || !bytes.Equal(plain[len(plain)-pad:], bytes.Repeat([]byte{byte(pad)}, pad)) {
		return nil, errLegacy
	}
	return plain[:len(plain)-pad], nil
}

// OpenLegacyWindows 解开 Chromium 在 Windows 上的 v10 格式：12 字节随机数加 AES-256-GCM。key 来自 Local State，由 DPAPI 解出。
func OpenLegacyWindows(key, payload []byte) ([]byte, error) {
	body, ok := bytes.CutPrefix(payload, []byte("v10"))
	if !ok || len(key) != keySize || len(body) < 12 {
		return nil, errLegacy
	}
	aead, err := gcm(key)
	if err != nil {
		return nil, err
	}
	return aead.Open(nil, body[:12], body[12:], nil)
}
