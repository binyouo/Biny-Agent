package desk

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strconv"
)

// Prefs 保存只属于这台机器的界面习惯，例如侧栏排序方式，对应网页端的 localStorage。
type Prefs struct {
	path   string
	values map[string]string
}

// OpenPrefs 读取偏好。文件不存在或损坏时从空白开始，不影响启动。
func OpenPrefs(path string) *Prefs {
	p := &Prefs{path: path, values: map[string]string{}}
	if body, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(body, &p.values)
	}
	return p
}

func (p *Prefs) Get(key string) string { return p.values[key] }

// Set 立即写盘。写入失败只影响下次启动的默认值。
func (p *Prefs) Set(key, value string) {
	if p.values[key] == value {
		return
	}
	p.values[key] = value
	if p.path == "" {
		return
	}
	body, _ := json.Marshal(p.values)
	temporary := p.path + ".tmp"
	err := os.MkdirAll(filepath.Dir(p.path), 0o700)
	if err == nil {
		err = os.WriteFile(temporary, body, 0o600)
	}
	if err == nil {
		err = os.Rename(temporary, p.path)
	}
	if err != nil {
		log.Printf("保存界面偏好失败：%v", err)
	}
}

func (p *Prefs) Bool(key string) bool { return p.Get(key) == "true" }

func (p *Prefs) SetBool(key string, value bool) { p.Set(key, strconv.FormatBool(value)) }

// 系统通知的本地偏好。默认发通知、不带提示音，与改版前一致。
const (
	PrefNotificationsOff  = "notifications.off"
	PrefNotificationSound = "notifications.sound"
)
