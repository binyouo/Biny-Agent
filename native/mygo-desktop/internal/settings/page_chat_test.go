package settings

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// edits 取最近一次保存的内容。
func (r *rig) saved() doc {
	r.t.Helper()
	r.click("保存")
	return fields(r.last("saveSettings")[1])
}

func TestChatPage(t *testing.T) {
	r := newRig(t, 1240, 820)
	params := fields(r.snapshot, "chatParams")
	params["temperature"], params["maxOutputTokens"] = 0.3, 4096.0
	r.open("聊天")
	r.want("工具审批", "回复显示", "显示令牌使用情况")
	for _, label := range []string{"聊天参数", "温度", "恢复模型默认"} {
		r.wantNo(label)
	}
	r.shot("chat-default")
	r.click("全部工具")
	r.click("禁用技能")
	r.click("拟人陪伴")
	r.click("自动批准所有工具请求")
	r.click("启用 Markdown 渲染")
	r.click("渲染单美元符号数学公式")
	r.click("在内置浏览器打开链接")
	r.slide("压缩阈值", 2)
	r.want("52%")
	r.want("清空可恢复自动")
	r.enter("最大令牌数", "8192")
	r.enter("保留最近消息数", "12.9")
	r.click("压缩模型")
	r.shot("chat-summary-model")
	r.click("mock-model")
	r.click("Hashline 编辑模式（实验）")
	r.shot("chat-bottom")
	input := r.saved()
	params = fields(input, "chatParams")
	if str(params, "defaultToolSelection") != "all" || str(params, "defaultSkillSelection") != "none" || num(params, "temperature") != 0.3 || num(params, "maxOutputTokens") != 8192 || at(params, "companionEnabled") != false || at(params, "hashlineEdit") != true {
		t.Errorf("聊天参数不对：%v", params)
	}
	// 关闭 Markdown 后，单美元公式不能再切换。
	if response := fields(params, "response"); !same(response, doc{"markdown": false, "openLinksInBrowser": true}) {
		t.Errorf("回复显示不对：%v", response)
	}
	if str(input, "permission", "mode") != "ask" {
		t.Errorf("工具审批不对：%v", input["permission"])
	}
	if c := fields(input, "compaction"); num(c, "triggerPercent") != 0.52 || num(c, "keepRecentMessages") != 12 || str(c, "summaryModel") != "mock/mock-model" {
		t.Errorf("压缩设置不对：%v", c)
	}
	// 恢复默认会去掉字段，而不是写入空值。
	r.enter("保留最近消息数", "")
	r.press(ui.KeyEnter)
	r.enter("最大令牌数", "")
	r.press(ui.KeyEnter)
	r.want("留空时自动跟随当前模型")
	input = r.saved()
	if has(input, "chatParams", "maxOutputTokens") || num(input, "chatParams", "temperature") != 0.3 || has(input, "compaction", "keepRecentMessages") {
		t.Errorf("没有恢复默认：%v", input)
	}
	r.click("启用自动压缩")
	if info, ok := r.control("压缩模型", fieldRoles...); !ok || !info.Disabled {
		t.Errorf("关闭自动压缩后摘要模型应不可用：%v", info)
	}
}
