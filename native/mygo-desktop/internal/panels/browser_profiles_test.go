package panels

import (
	"errors"
	"testing"
)

func TestBrowserProfileImport(t *testing.T) {
	r := newRig(t, 900, 640)
	defer r.clean()
	r.backend.results["listBrowserProfiles"] = []browserProfile{{ID: "chrome-1", AppName: "Chrome", ProfileName: "工作", UserName: "示例用户"}}
	r.backend.results["importBrowserProfile"] = errors.New("无法读取 Chrome 的钥匙串凭据，请在 macOS 提示中授权后重试。")
	r.open(Browser)
	r.emitBrowser(browserSnapshot{ProjectID: "p1", Revision: 1, ActiveID: "m1", Tabs: []environmentPage{{ID: "m1", URL: "https://example.org", Title: "环境页", Floating: true}}})
	r.click("复用浏览器登录态")
	r.want("Chrome · 工作")
	r.shot("browser-profiles")

	// 没有授权时留在列表里说明原因，可以重试。
	r.click("导入 Chrome · 工作")
	r.want("无法读取 Chrome 的钥匙串凭据，请在 macOS 提示中授权后重试。")

	r.backend.results["importBrowserProfile"] = map[string]any{"appName": "Chrome", "imported": 12, "failed": 1}
	before := len(r.backend.named("browserAction"))
	r.click("导入 Chrome · 工作")
	r.want("已从 Chrome 导入 12 个 Cookie，1 个未能导入。")
	reload := r.count("browserAction", before+1)
	if action := reload.Args[1].(map[string]any); action["type"] != "reload" || action["tabId"] != "m1" {
		t.Fatalf("导入后应刷新正在看的环境页：%v", action)
	}
	r.click("关闭提示")
}
