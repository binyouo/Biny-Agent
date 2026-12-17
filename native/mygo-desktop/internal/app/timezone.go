package app

import (
	"os"
	"strings"
	"time"
)

// localTimeZone 返回可传给 Intl/Node 的 IANA 时区名。Go 的 Local 在部分环境不是合法时区名。
func localTimeZone() string {
	name := time.Now().Location().String()
	if name != "" && name != "Local" {
		return name
	}
	if tz := strings.TrimSpace(os.Getenv("TZ")); tz != "" {
		tz = strings.TrimPrefix(tz, ":")
		if tz != "" {
			return tz
		}
	}
	if target, err := os.Readlink("/etc/localtime"); err == nil {
		if index := strings.Index(target, "zoneinfo/"); index >= 0 {
			if zone := strings.TrimSpace(target[index+len("zoneinfo/"):]); zone != "" {
				return zone
			}
		}
	}
	if data, err := os.ReadFile("/etc/timezone"); err == nil {
		if zone := strings.TrimSpace(string(data)); zone != "" {
			return zone
		}
	}
	return "UTC"
}
