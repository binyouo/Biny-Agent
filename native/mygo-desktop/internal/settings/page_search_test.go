package settings

import (
	"github.com/egoist/mygo/ui"
	"testing"
	"time"
)

func TestSearchSettingsSave(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.snapshot["webSearch"] = doc{"provider": "google", "timeoutMs": float64(7500), "maxResults": float64(5), "visibleBrowsing": false}
	r.open("网络搜索")
	r.want("7.5 秒（当前）")
	r.click("小红书")
	r.pick("搜索等待时间", "15 秒")
	r.pick("最多返回结果", "8 条")
	r.click("可视化 Agent 浏览")
	r.shot("search-preferences")
	input := r.saved()
	if !same(input["webSearch"], doc{"provider": "xiaohongshu", "timeoutMs": float64(15000), "maxResults": float64(8), "visibleBrowsing": true}) || len(input) != 3 {
		t.Fatalf("搜索配置不正确 %v", input)
	}
}
func TestMaskingAudit(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("maskingOverview", maskOverview{Records: []maskSummary{
		{ID: "new", Provider: "mock", Model: "new-model", Time: time.Now(), Count: 2, Operation: "agent", SessionID: "session-123456", Kinds: map[string]int{"EMAIL": 2}},
		{ID: "old", Provider: "archive", Model: "old-model", Time: time.Now().AddDate(0, 0, -10), Count: 1, Kinds: map[string]int{"TOKEN": 1}},
	}})
	r.backend.set("maskingDetail", func(args []any) any {
		if args[1] == "old" {
			return doc{"id": "old", "provider": "archive", "model": "old-model", "time": time.Now(), "count": 0, "preview": []any{doc{"role": "user", "path": "messages.0", "original": "PLAIN", "masked": "PLAIN-SENT"}}}
		}
		return doc{"id": "new", "provider": "mock", "model": "new-model", "time": time.Now(), "count": 2, "uniqueValues": 1, "kinds": doc{"EMAIL": 2}, "requestBytes": 2048, "operation": "agent", "sessionId": "session-123456",
			"preview": []any{doc{"role": "user", "path": "messages.0", "original": "PRIVATE-EXAMPLE", "masked": "[EMAIL_1]"}}}
	})
	r.backend.set("privacy.preview", func(args []any) any {
		tokens := []any{doc{"type": "text", "text": "邮箱 "}, doc{"type": "masked", "kind": "EMAIL", "original": "a@b.test", "masked": "{{EMAIL_x}}"}}
		if str(args[0], "text") == "" {
			tokens = []any{}
		}
		return doc{"samples": []any{doc{"id": "context", "label": "手机号与订单", "text": "邮箱 a@b.test"}}, "tokens": tokens}
	})
	r.open("隐私脱敏")
	r.want("命中 1 处", "邮箱 a@b.test", "邮箱 {{EMAIL_x}}")
	r.click("自己输入")
	r.enter("试测文字", "")
	r.want("未命中")
	r.want("new-model")
	r.wantNo("old-model")
	r.click("30 天")
	r.want("old-model")
	today := time.Now().Format(time.DateOnly)
	r.click(today + "，2 处替换")
	r.wantNo("old-model")
	r.click("清除筛选")
	r.want("old-model")
	// 详情里按列表顺序翻看，翻到别的记录后原文重新隐藏。
	r.click("查看记录 new")
	r.want("第 1 条，共 2 条", "发现 1 个值（邮箱 ×2），替换 2 处。")
	r.click("显示原文")
	r.click("下一条")
	r.want("第 2 条，共 2 条", "PLAIN-SENT", "未命中敏感内容，原样发送。")
	r.click("上一条")
	r.want("[EMAIL_1]")
	r.wantNo("PRIVATE-EXAMPLE")
	r.press(ui.KeyEscape)
	r.pick("类型", "邮箱")
	r.wantNo("old-model")
	r.shot("privacy-records")
	r.click("查看记录 new")
	r.want("[EMAIL_1]")
	r.wantNo("PRIVATE-EXAMPLE")
	r.click("显示原文")
	r.want("PRIVATE-EXAMPLE")
	r.press(ui.KeyEscape)
	r.wantNo("PRIVATE-EXAMPLE")
	r.click("启用隐私脱敏")
	if !yes(r.saved(), "redaction", "enabled") {
		t.Fatal("未保存脱敏设置")
	}
	r.click("清除记录")
	r.clickIn("清除全部审计记录？", "取消")
	if len(r.backend.named("maskingClear")) != 0 {
		t.Fatal("取消后不应清除记录")
	}
	r.click("清除记录")
	r.clickIn("清除全部审计记录？", "清除")
	r.want("暂无请求记录")
	if got := r.last("maskingClear"); len(got) != 1 || got[0] != "p1" {
		t.Fatalf("清除范围不正确 %v", got)
	}
}
func TestAboutPage(t *testing.T) {
	r := newRig(t, 800, 600)
	r.open("关于")
	r.click("版本 v0.1.3，点击复制")
	r.want("已复制")
	r.click("GitHub")
	if len(r.opened) != 1 || r.opened[0] != "https://github.com/binyouo/Biny-Agent" {
		t.Fatalf("打开链接 %v", r.opened)
	}
}

func TestWebSearchBrowserAndCookies(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("网络搜索")
	r.click("打开 Google 设置")
	if args := r.last("openBrowser"); len(args) != 2 || args[0] != "https://www.google.com/preferences" || args[1] != "google" {
		t.Fatal(args)
	}
	r.click("打开小红书设置")
	if args := r.last("openBrowser"); len(args) != 2 || args[0] != "https://www.xiaohongshu.com/" || args[1] != "xiaohongshu" {
		t.Fatal(args)
	}
	r.click("导出 Cookie")
	r.last("exportCookies")
	r.want("小红书 Cookie 已复制到剪贴板")
	r.click("导入 Cookie")
	r.last("importCookies")
	r.want("已从剪贴板导入小红书 Cookie")
	r.click("清除 Cookie")
	r.clickIn("清除小红书 Cookie？", "清除")
	r.last("clearCookies")
	r.want("已清除小红书 Cookie")
	r.enter("网站地址", "https://example.com/login")
	r.click("打开浏览器")
	if args := r.last("openBrowser"); len(args) != 2 || args[0] != "https://example.com/login" || args[1] != "webfetch" {
		t.Fatal(args)
	}
}
