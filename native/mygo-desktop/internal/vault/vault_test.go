package vault

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/pbkdf2"
	"crypto/sha1"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

var errMissing = errors.New("missing")

type memory map[string][]byte

func (m memory) Get(key string) ([]byte, error) {
	if value, ok := m[key]; ok {
		return value, nil
	}
	return nil, errMissing
}
func (m memory) Set(key string, value []byte) error { m[key] = bytes.Clone(value); return nil }

func legacySeal(t *testing.T, password, plain string) []byte {
	t.Helper()
	key, err := pbkdf2.Key(sha1.New, password, []byte("saltysalt"), 1003, 16)
	if err != nil {
		t.Fatal(err)
	}
	block, _ := aes.NewCipher(key)
	pad := aes.BlockSize - len(plain)%aes.BlockSize
	data := append([]byte(plain), bytes.Repeat([]byte{byte(pad)}, pad)...)
	cipher.NewCBCEncrypter(block, bytes.Repeat([]byte{' '}, 16)).CryptBlocks(data, data)
	return append([]byte("v10"), data...)
}

func TestKeyIsCreatedOnceAndNeverReplacesALostOne(t *testing.T) {
	dir, secrets := t.TempDir(), memory{}
	sealed := filepath.Join(dir, "credentials.sealed")
	if _, err := Key(secrets, errMissing, false, sealed); err == nil {
		t.Fatal("后台进程不应自己新建密钥")
	}
	first, err := Key(secrets, errMissing, true, sealed)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := Key(secrets, errMissing, true, sealed); err != nil || !bytes.Equal(first, again) {
		t.Fatalf("再次读取得到不同的密钥：%v", err)
	}
	if err := os.WriteFile(sealed, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Key(memory{}, errMissing, true, sealed); !errors.Is(err, ErrLocked) {
		t.Fatalf("已有加密数据时应拒绝新建密钥：%v", err)
	}
}

func TestSealDetectsTamperingAndWrongKey(t *testing.T) {
	key := bytes.Repeat([]byte{7}, keySize)
	sealed, err := Seal(key, []byte("secret"))
	if err != nil {
		t.Fatal(err)
	}
	if plain, err := Open(key, sealed+"\n"); err != nil || string(plain) != "secret" {
		t.Fatalf("%q %v", plain, err)
	}
	raw, _ := base64.StdEncoding.DecodeString(sealed)
	raw[len(raw)-1] ^= 1
	if _, err := Open(key, base64.StdEncoding.EncodeToString(raw)); err == nil {
		t.Fatal("改动过的内容不应解开")
	}
	if _, err := Open(bytes.Repeat([]byte{8}, keySize), sealed); err == nil {
		t.Fatal("别的密钥不应解开")
	}
}

func TestMigrateKeepsTheOldFile(t *testing.T) {
	dir, key := t.TempDir(), bytes.Repeat([]byte{7}, keySize)
	old, target := filepath.Join(dir, "credentials.enc"), filepath.Join(dir, "credentials.sealed")
	legacy := func(password string) func([]byte) ([]byte, error) {
		return func(payload []byte) ([]byte, error) { return OpenLegacyMac(password, payload) }
	}
	if moved, err := Migrate(key, old, target, legacy("pw")); moved || err != nil {
		t.Fatalf("没有旧文件时不应迁移：%v %v", moved, err)
	}
	const plain = `{"provider:主力:apiKey":"密钥-1"}`
	before := []byte(base64.StdEncoding.EncodeToString(legacySeal(t, "pw", plain)))
	if err := os.WriteFile(old, before, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Migrate(key, old, target, legacy("wrong")); err == nil {
		t.Fatal("口令不对时应报错")
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatalf("失败后不应留下文件：%v", entries)
	}
	if moved, err := Migrate(key, old, target, legacy("pw")); !moved || err != nil {
		t.Fatalf("%v %v", moved, err)
	}
	sealed, _ := os.ReadFile(target)
	if got, err := Open(key, string(sealed)); err != nil || string(got) != plain {
		t.Fatalf("%q %v", got, err)
	}
	if after, _ := os.ReadFile(old); !bytes.Equal(before, after) {
		t.Fatal("旧文件被改动")
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 2 {
		t.Fatalf("留下了临时文件：%v", entries)
	}
	if moved, err := Migrate(key, old, target, legacy("wrong")); moved || err != nil {
		t.Fatalf("已迁移后不应再读旧文件：%v %v", moved, err)
	}
}
