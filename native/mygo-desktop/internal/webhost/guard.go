package webhost

import (
	"encoding/json"
	"net"
	"regexp"
	"strings"
	"sync"

	"github.com/egoist/mygo"
)

// 受限分区的每个请求都要经过本机代理检查，但 macOS 的网络库访问本机（包括自己的网卡地址）、链路本地地址和
// 部分 IPv6 地址时会绕过代理，只能在网页引擎里直接挡掉。直接写内网地址的一并挡住，不依赖网络库是否走代理。
// 域名不受影响，总是经过代理。地址在匹配前已由引擎规范化，127.1、0x7f000001 这类写法都会变成 127.0.0.1。
// 规则语法不支持“或”，每段地址单独一条。
var blockedHosts = []string{
	`([^/:@]*\.)?localhost\.?`,
	`0\.[0-9.]+`,
	`10\.[0-9.]+`,
	`100\.6[4-9]\.[0-9.]+`,
	`100\.[7-9][0-9]\.[0-9.]+`,
	`100\.1[01][0-9]\.[0-9.]+`,
	`100\.12[0-7]\.[0-9.]+`,
	`127\.[0-9.]+`,
	`169\.254\.[0-9.]+`,
	`172\.1[6-9]\.[0-9.]+`,
	`172\.2[0-9]\.[0-9.]+`,
	`172\.3[01]\.[0-9.]+`,
	`192\.168\.[0-9.]+`,
	`\[[0-9a-f:.]*\]`,
}

var guard struct {
	sync.Mutex
	source   string
	compiled *mygo.ContentRules
}

// guardSource 生成规则。own 是本机当前的地址，可能是公网地址，同样会绕过代理。
func guardSource(own []net.Addr) (string, error) {
	hosts := append([]string(nil), blockedHosts...)
	for _, addr := range own {
		if ip, ok := addr.(*net.IPNet); ok && ip.IP.To4() != nil {
			hosts = append(hosts, regexp.QuoteMeta(ip.IP.String()))
		}
	}
	rules := make([]map[string]any, 0, len(hosts))
	for _, host := range hosts {
		rules = append(rules, map[string]any{
			"trigger": map[string]any{"url-filter": `^[a-z]+://([^/@]*@)?` + host + `[:/]`},
			"action":  map[string]any{"type": "block"},
		})
	}
	var source strings.Builder
	err := json.NewEncoder(&source).Encode(rules)
	return source.String(), err
}

// blockPrivate 返回挡住本机和内网地址的规则，不能在界面线程调用。换了网络后重新编译。
func blockPrivate() (*mygo.ContentRules, error) {
	guard.Lock()
	defer guard.Unlock()
	own, err := net.InterfaceAddrs()
	if err != nil {
		return nil, err
	}
	source, err := guardSource(own)
	if err != nil {
		return nil, err
	}
	if guard.compiled != nil && guard.source == source {
		return guard.compiled, nil
	}
	compiled, err := mygo.CompileContentRules("biny-private", source)
	if err != nil {
		return nil, err
	}
	guard.source, guard.compiled = source, compiled
	return compiled, nil
}
