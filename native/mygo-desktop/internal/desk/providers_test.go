package desk

import "testing"

func TestProviderOf(t *testing.T) {
	for _, test := range []struct{ provider, kind, baseURL, label, icon, tone, host string }{
		{"deepseek", "deepseek", "", "DeepSeek", "DeepSeek", "deepseek", "api.deepseek.com"},
		// 同一类型有多种接入时按别名区分，地址只差大小写、端口和斜杠仍算同一个。
		{"kimi-coding-plan", "kimi", "", "Kimi Coding Plan", "Kimi", "moonshot", "api.kimi.com"},
		{"relay", "openai-compatible", "HTTPS://API.DeepSeek.com:443/", "DeepSeek", "DeepSeek", "deepseek", "API.DeepSeek.com:443"},
		{"my-magpie", "openai-compatible", "http://127.0.0.1:8080/v1", "my-magpie", "Magpie", "openai-compatible", "127.0.0.1:8080"},
		{"unknown", "kimi", "", "Moonshot", "", "kimi", ""},
	} {
		got := ProviderOf(test.provider, test.kind, test.baseURL)
		if got.Label != test.label || got.IconID != test.icon || got.Tone != test.tone || got.Host != test.host {
			t.Errorf("%s/%s：%+v", test.provider, test.kind, got)
		}
	}
	custom := ProviderOf("relay", "openai-compatible", "https://relay.example.com/v1")
	if custom.IconFor("Aws") != "Aws" || ProviderOf("deepseek", "deepseek", "").IconFor("Aws") != "DeepSeek" {
		t.Error("内置供应商应保留自带图标，自定义连接才采用用户挑选的图标")
	}
	for model, icon := range map[string]string{"anthropic/claude-sonnet-4-5": "Claude", "gpt-5.2": "OpenAI", "o3": "OpenAI", "ogpt": "", "qwq-32b": "Qwen"} {
		if got := ModelIconID(model); got != icon {
			t.Errorf("%s 的图标是 %q", model, got)
		}
	}
}
