package settings

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// models 取最近一次保存里的模型配置。
func (r *rig) models() doc {
	r.t.Helper()
	return fields(fields(r.last("saveSettings")[1]), "models")
}

func TestModelsPage(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("模型")
	r.want("DeepSeek", "缺少密钥", "127.0.0.1", "服务地址", "API 格式", "2 个 · 已选择 2 个", "DeepSeek V4 Flash")
	r.shot("models-default")
	r.enter("搜索服务商", "openr")
	r.want("OpenRouter")
	r.wantNo("Moonshot")
	r.enter("搜索服务商", "没有这家")
	r.want("没有匹配的服务商")
	r.enter("搜索服务商", "")
	r.enter("搜索模型", "pro")
	r.want("1 个结果", "取消全选搜索结果")
	r.enter("搜索模型", "没有")
	r.want("没有匹配的模型")
}

func TestModelToggle(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("模型")
	r.click("停用 DeepSeek V4 Flash")
	models := r.models()
	if at(models, "modelProfiles", "deepseek", "deepseek-v4-flash", "showInPicker") != false || len(list(models, "upserts")) != 0 {
		t.Errorf("停用模型只应隐藏：%v", models)
	}
	r.click("停用整个服务商")
	if patch := list(r.models(), "customProviders")[0]; str(patch, "alias") != "deepseek" || at(patch, "enabled") != false {
		t.Errorf("没有停用服务商：%v", patch)
	}
	r.backend.set("saveSettings", errors.New("磁盘已满"))
	r.click("停用整个服务商")
	r.want("服务商状态未保存，请重试")
}

func TestProviderKey(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("stageSettingsCredential", doc{"handle": "h1"})
	r.backend.set("fetchModelCatalog", doc{"source": "live", "models": []any{doc{"id": "deepseek-v5", "displayName": "DeepSeek V5", "reasoningEfforts": []any{}, "capabilities": doc{"vision": true}}}})
	r.open("模型")
	r.enter("API Key", "test-key-1")
	if !r.c.draft.pendingEdits.Peek() {
		t.Error("输入后应标记为未写入")
	}
	if len(r.backend.named("stageSettingsCredential")) != 0 {
		t.Error("停止输入前不应写入")
	}
	r.press(ui.KeyEnter)
	if args := r.last("stageSettingsCredential"); args[0] != "test-key-1" || str(args[1], "providerAlias") != "deepseek" || str(args[1], "purpose") != "model" {
		t.Errorf("暂存参数不对：%v", args[1:])
	}
	if patch := list(r.models(), "customProviders")[0]; str(patch, "apiKeyHandle") != "h1" || has(patch, "apiKey") {
		t.Errorf("配置里只能出现凭据句柄：%v", patch)
	}
	if got := r.last("releaseSettingsCredentials")[0]; !same(got, []any{"h1"}) {
		t.Errorf("没有释放暂存凭据：%v", got)
	}
	r.want("密钥已保存", "DeepSeek V5", "3 个 · 已选择 2 个")
	r.click("搜索模型")
	if r.c.draft.pendingEdits.Peek() {
		t.Error("写入后不应再有未保存内容")
	}
	for _, info := range r.AccessAll() {
		if strings.Contains(info.Value, "test-key-1") {
			t.Error("密钥写入后仍留在界面上")
		}
	}
	// 启用新获取的模型会写入完整配置。
	r.click("启用 DeepSeek V5")
	upsert := list(r.models(), "upserts")[0]
	if str(upsert, "alias") != "deepseek-v5" || str(upsert, "model") != "deepseek-v5" || at(upsert, "supportsVision") != true {
		t.Errorf("启用模型的配置不对：%v", upsert)
	}
}

func TestProviderAddress(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("模型")
	r.enter("服务地址", "https://example.com")
	r.want("部分服务商要求地址以版本路径结尾")
	// 切换服务商前先写完正在编辑的地址。
	r.click("127.0.0.1")
	if patch := list(r.models(), "customProviders")[0]; str(patch, "baseUrl") != "https://example.com" {
		t.Errorf("没有写入地址：%v", patch)
	}
	r.enter("服务地址", "")
	r.press(ui.KeyEnter)
	r.want("请填写完整的服务地址。")
	// 写不进去时先问，可以留下继续改，也可以放弃。
	const stuck = "密钥或地址没有保存，确定要离开吗？"
	r.click("DeepSeek")
	r.clickIn(stuck, "取消")
	r.want("请填写完整的服务地址。")
	r.click("通用")
	r.clickIn(stuck, "取消")
	if r.c.tab.Peek() != "模型" {
		t.Error("不应离开")
	}
	r.click("通用")
	r.clickIn(stuck, "离开")
	if r.c.tab.Peek() != "通用" || r.c.draft.pendingEdits.Peek() {
		t.Error("放弃后应能离开")
	}
}

// 任务运行期间不能改模型配置。这时输入的密钥写不进去，仍要能关闭设置和退出应用。
func TestUnsavedKeyDoesNotBlockClosing(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("stageSettingsCredential", doc{"handle": "h1"})
	r.backend.set("saveSettings", errors.New("请先停止当前任务，再更改模型。"))
	r.open("模型")
	r.enter("API Key", "test-key-1")
	const question = "有未保存的更改，确定要关闭吗？"
	r.press(ui.KeyEscape)
	r.want("请先停止当前任务，再更改模型。")
	r.clickIn(question, "取消")
	if !r.c.IsOpen() || !r.c.draft.pendingEdits.Peek() {
		t.Fatal("取消后应留在设置里，密钥仍在编辑")
	}
	closed := []bool{}
	r.c.RequestClose(func(ok bool) { closed = append(closed, ok) })
	r.settle()
	r.clickIn(question, "关闭")
	if r.c.IsOpen() || !slices.Equal(closed, []bool{true}) {
		t.Fatalf("同意放弃后应关闭：%v", closed)
	}
}

func TestProviderFormatAndTest(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("模型")
	r.click("127.0.0.1")
	r.pick("API 格式", "OpenAI Responses")
	if got := at(r.models(), "providerApiFormats", "mock"); got != "responses" {
		t.Errorf("没有写入接口格式：%v", r.models())
	}
	r.backend.holdOp("testModelConfiguration")
	r.click("测试连接")
	if input := r.last("testModelConfiguration")[1]; str(input, "alias") != "mock/mock-model" || str(input, "providerAlias") != "mock" || has(input, "apiKey") {
		t.Errorf("测试参数不对：%v", input)
	}
	r.reply("testModelConfiguration", doc{"ok": true, "latencyMs": 321}, nil)
	r.want("连接成功（321 ms）")
	r.shot("models-tested")
	r.click("测试连接")
	r.reply("testModelConfiguration", doc{"ok": false, "message": "401 Bearer abc.def 无效"}, nil)
	r.want("连接测试失败：401 Bearer [已隐藏] 无效")
	r.wantNo("abc.def")
	r.click("DeepSeek")
	r.click("测试连接")
	r.Advance(300 * time.Millisecond)
	r.want("选择要测试的模型")
	r.enter("搜索要测试的模型", "pro")
	r.shot("models-test-menu")
	r.click("DeepSeek V4 Pro")
	if input := r.last("testModelConfiguration")[1]; str(input, "model") != "deepseek-v4-pro" {
		t.Errorf("没有测试选中的模型：%v", input)
	}
	// 切换后迟到的结果不显示在别的服务商上。
	r.click("127.0.0.1")
	r.reply("testModelConfiguration", doc{"ok": true}, nil)
	r.wantNo("连接成功")
}

func TestProviderLifecycle(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("stageSettingsCredential", doc{"handle": "h2"})
	r.open("模型")
	r.click("添加自定义服务商")
	r.want("OpenAI 兼容中转站、代理或自部署网关")
	r.shot("models-add")
	r.enter("服务地址", "example.com")
	r.want("地址需要以 http:// 或 https:// 开头。")
	r.enter("名称", "我的 Gateway")
	r.enter("服务地址", "https://gateway.example.com/v1")
	r.enter("API Key（可选）", "test-key-2")
	r.click("图标")
	r.Advance(300 * time.Millisecond)
	r.enter("搜索图标", "qwen")
	r.shot("models-icon-picker")
	r.clickIn("选择图标", "Qwen (千问)")
	r.backend.set("saveSettings", errors.New("sk-abcdef 无效"))
	r.click("添加")
	r.want("[已隐藏] 无效")
	r.backend.set("saveSettings", func(args []any) any {
		models := fields(args[1], "models")
		for _, item := range list(models, "customProviders") {
			connection := put(put(fields(item), str(item, "alias"), "providerAlias"), "openai-compatible", "providerType")
			r.snapshot = put(r.snapshot, append(append([]any{}, list(r.snapshot, "models", "connections")...), put(put(connection, true, "hasCredential"), true, "enabled")), "models", "connections")
		}
		return r.save(doc{})
	})
	r.click("添加")
	patch := list(r.models(), "customProviders")[0]
	if str(patch, "alias") != "gateway" || str(patch, "displayName") != "我的 Gateway" || str(patch, "icon") != "Qwen" || str(patch, "apiKeyHandle") != "h2" || str(patch, "apiBackend") != "chat_completions" {
		t.Errorf("自定义服务商的配置不对：%v", patch)
	}
	r.want("已添加自定义服务商 我的 Gateway", "尚未选择模型")
	r.shot("models-custom")
	// 换回默认图标是明确的清空，省略会被当成不改。
	r.click("图标")
	r.Advance(300 * time.Millisecond)
	r.clickIn("选择图标", "默认图标")
	if patch := list(r.models(), "customProviders")[0]; !same(at(patch, "icon"), null) {
		t.Errorf("没有清除图标：%v", patch)
	}
	// 手动添加模型。
	r.enter("手动添加模型 ID", "my-model")
	r.click("添加模型")
	if upsert := list(r.models(), "upserts")[0]; str(upsert, "alias") != "gateway-my-model" || str(upsert, "providerAlias") != "gateway" || str(upsert, "baseUrl") != "https://gateway.example.com/v1" {
		t.Errorf("手动模型的配置不对：%v", upsert)
	}
	// 删除前先确认，取消不写入。
	saves := len(r.backend.named("saveSettings"))
	r.click("删除连接")
	r.want("确定要删除服务商「我的 Gateway」吗？")
	r.click("取消")
	if len(r.backend.named("saveSettings")) != saves {
		t.Error("取消后不应写入")
	}
	r.click("删除连接")
	r.click("删除")
	if got := list(r.models(), "removeProviderAliases"); !same(got, []any{"gateway"}) {
		t.Errorf("没有删除连接：%v", r.models())
	}
}

func TestProviderEnable(t *testing.T) {
	r := newRig(t, 1240, 1200)
	r.open("模型")
	r.click("Moonshot")
	r.want("启用 Moonshot", "获取密钥")
	r.shot("models-enable")
	r.click("获取密钥")
	if len(r.opened) != 1 || !strings.HasPrefix(r.opened[0], "https://") {
		t.Errorf("没有打开获取密钥的页面：%v", r.opened)
	}
	r.click("启用服务商")
	if upsert := list(r.models(), "upserts")[0]; str(upsert, "providerType") != "kimi" || at(upsert, "makeDefault") != false || at(upsert, "requiresApiKey") != true {
		t.Errorf("启用的配置不对：%v", upsert)
	}
}

func TestModelOptions(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("模型")
	r.click("DeepSeek V4 Flash 模型选项")
	r.want("模型能力", "文本容量", "自动：1,000,000", "请求格式")
	r.shot("models-options")
	r.enter("上下文容量", "200000")
	r.enter("自定义请求头（JSON）", "不是 JSON")
	r.click("工具调用")
	save := func() { r.clickIn("模型设置", "保存") }
	save()
	r.want("自定义请求头格式有误")
	r.enter("自定义请求头（JSON）", `{"X-Test": 1}`)
	save()
	upsert := list(r.models(), "upserts")[0]
	if num(upsert, "modelProfile", "contextWindow") != 200000 || at(upsert, "modelProfile", "capabilities", "tools") != false || at(upsert, "supportsTools") != false || str(upsert, "headers", "X-Test") != "1" {
		t.Errorf("模型选项不对：%v", upsert)
	}
	if has(upsert, "apiBackend") {
		t.Error("跟随连接时不应写入接口格式")
	}
	r.wantNo("文本容量")
}

// 配置文件可以声明模型不支持某一档思考强度，切换显示和保存选项都不能丢掉它。
func TestModelProfileKeepsUnsupportedLevels(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.snapshot = put(r.snapshot, doc{"deepseek": doc{"deepseek-v4-flash": doc{"thinkingLevelMap": doc{"max": nil, "high": "high"}}}}, "models", "modelProfiles")
	r.backend.set("settingsSnapshot", r.snapshot)
	r.open("模型")
	level := func(profile any) any { return at(profile, "thinkingLevelMap", "max") }
	r.click("停用 DeepSeek V4 Flash")
	if profile := at(r.models(), "modelProfiles", "deepseek", "deepseek-v4-flash"); !same(level(profile), null) {
		t.Errorf("切换显示后的档案 = %v", profile)
	}
	options := func() any { return at(list(r.models(), "upserts")[0], "modelProfile") }
	r.click("DeepSeek V4 Flash 模型选项")
	r.enter("上下文容量", "200000")
	r.clickIn("模型设置", "保存")
	if profile := options(); !same(level(profile), null) || num(profile, "contextWindow") != 200000 {
		t.Errorf("保存选项后的档案 = %v", profile)
	}
	r.click("DeepSeek V4 Flash 模型选项")
	r.click("恢复推荐配置")
	r.clickIn("模型设置", "保存")
	if profile := options(); has(profile, "thinkingLevelMap") {
		t.Errorf("恢复推荐配置后的档案 = %v", profile)
	}
}

func TestModelLogin(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("startModelLogin", doc{"method": "paste-code", "authRequestId": "a1", "stateHint": "abcd"})
	r.open("模型")
	r.click("Claude Code")
	r.want("Claude 订阅 (Pro / Max)", "未登录")
	r.shot("models-login")
	r.click("登录 Claude Code")
	r.want("等待登录...", "提示：你的 state 以 abcd 开头。")
	r.shot("models-login-code")
	r.backend.set("completeModelLoginForSettings", errors.New("授权码格式不正确"))
	r.enter("授权码", "x")
	r.click("提交授权码")
	r.want("授权码格式不正确", "等待登录...")
	r.backend.set("completeModelLoginForSettings", doc{"handle": "oauth1", "models": []any{doc{"id": "claude-x", "displayName": "Claude X", "supportsThinking": true}}})
	r.enter("授权码", "code#state")
	r.click("提交授权码")
	if args := r.last("completeModelLoginForSettings"); args[2] != "a1" || args[3] != "code#state" {
		t.Errorf("登录参数不对：%v", args)
	}
	models := r.models()
	if !same(list(models, "oauthCredentialHandles"), []any{"oauth1"}) || len(list(models, "upserts")) != 0 {
		t.Errorf("登录只应提交凭据，已配置的模型不能被改写：%v", models)
	}
	// 离开页面时取消等待中的授权。
	r.backend.set("startModelLogin", doc{"method": "paste-code", "authRequestId": "a2", "stateHint": "efgh"})
	r.click("OpenAI Codex")
	r.click("登录 OpenAI Codex")
	r.click("通用")
	if args := r.last("cancelModelLogin"); args[2] != "a2" {
		t.Errorf("没有取消授权：%v", args)
	}
}

// 浏览器自动返回的登录可以取消，也只属于发起它的服务商。
func TestModelLoginBelongsToItsProvider(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("startModelLogin", doc{"method": "browser-callback", "authRequestId": "b1", "stateHint": "abcd"})
	r.backend.holdOp("completeModelLoginForSettings")
	cancelled := func(provider, id string) {
		t.Helper()
		if args := r.last("cancelModelLogin"); args[1] != provider || args[2] != id {
			t.Errorf("取消了错误的授权：%v", args)
		}
	}
	r.open("模型")
	r.click("OpenAI Codex")
	r.click("登录 OpenAI Codex")
	r.want("等待登录...", "请在弹出的浏览器窗口完成登录，浏览器会自动返回此应用。")
	r.wantNo("正在验证...")
	r.click("取消登录")
	cancelled("openai-codex", "b1")
	r.want("未登录", "登录 OpenAI Codex")

	r.backend.set("startModelLogin", doc{"method": "browser-callback", "authRequestId": "b2", "stateHint": "abcd"})
	r.click("登录 OpenAI Codex")
	r.want("等待登录...")
	r.click("Claude Code")
	cancelled("openai-codex", "b2")
	r.want("未登录", "登录 Claude Code")
	r.wantNo("等待登录...")

	r.backend.set("startModelLogin", doc{"method": "browser-callback", "authRequestId": "b3", "stateHint": "abcd"})
	r.click("OpenAI Codex")
	r.click("登录 OpenAI Codex")
	r.reply("completeModelLoginForSettings", nil, errors.New("登录没有完成：授权已被拒绝或取消。"))
	r.want("登录没有完成：授权已被拒绝或取消。", "未登录", "登录 OpenAI Codex")
}

func TestACPProvider(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("模型")
	r.click("Claude Code（ACP）")
	r.want("首次使用：安装与登录", "启动配置")
	r.shot("models-acp")
	r.click("复制安装命令")
	if !strings.HasPrefix(r.Clipboard(), "npm install") {
		t.Errorf("没有复制命令：%q", r.Clipboard())
	}
	r.enter("参数（JSON 数组）", "--stdio")
	r.click("测试连接")
	r.want("启动参数格式有误")
	r.enter("参数（JSON 数组）", `["--stdio"]`)
	r.backend.set("testModelConfiguration", doc{"ok": true, "acp": doc{"models": []any{doc{"id": "opus", "name": "Opus"}}, "modes": []any{}}})
	r.click("测试连接")
	r.want("连接测试成功")
	r.pick("模型", "Opus")
	r.click("连接并保存")
	upsert := list(r.models(), "upserts")[0]
	if str(upsert, "providerType") != "acp" || str(upsert, "model") != "opus" || !same(at(upsert, "acp", "args"), []any{"--stdio"}) || has(upsert, "acp", "modeId") {
		t.Errorf("外部 Agent 的配置不对：%v", upsert)
	}
}

// 预设带好启动参数，没有 npm 包的只显示登录命令。
func TestACPPresets(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open("模型")
	r.click("Gemini CLI（ACP）")
	r.want("gemini", "npm install -g @google/gemini-cli", "连接时会自动下载并启动")
	r.shot("models-acp-gemini")
	r.backend.set("testModelConfiguration", doc{"ok": true, "acp": doc{"models": []any{}, "modes": []any{}}})
	r.click("连接并保存")
	if upsert := list(r.models(), "upserts")[0]; str(upsert, "acp", "command") != "gemini" || !same(at(upsert, "acp", "args"), []any{"--acp"}) {
		t.Errorf("预设的启动命令不对：%v", upsert)
	}
	r.click("Antigravity CLI（ACP）")
	r.want("agy acp --login", "先按安装说明装好")
	r.wantNo("复制安装命令")
}

// 已有连接换模型时改的是原来那个模型，不会多出一个。
func TestACPModelChangeKeepsAlias(t *testing.T) {
	r := newRig(t, 1240, 820)
	models := fields(r.snapshot, "models")
	models["connections"] = append(list(models, "connections"), doc{"providerAlias": "claude-code-acp", "providerType": "acp", "displayName": "Claude Code", "enabled": true, "acp": doc{"command": "claude-code-acp", "args": []any{}, "env": doc{}, "mcpServers": []any{}}})
	models["configured"] = append(list(models, "configured"), doc{"alias": "claude-code-acp/default", "provider": "claude-code-acp", "providerType": "acp", "displayName": "Claude Code · 默认", "model": "default", "available": true})
	r.backend.set("testModelConfiguration", doc{"ok": true, "acp": doc{"models": []any{doc{"id": "opus", "name": "Opus"}}, "modes": []any{}}})
	r.open("模型")
	r.click("Claude Code（ACP）")
	r.click("测试连接")
	r.pick("模型", "Opus")
	r.click("连接并保存")
	upsert := list(r.models(), "upserts")[0]
	if str(upsert, "alias") != "claude-code-acp/default" || str(upsert, "model") != "opus" || str(upsert, "displayName") != "opus" {
		t.Errorf("换模型应沿用原来的标识：%v", upsert)
	}
}

func TestProviderKeyReveal(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("readModelApiKey", "saved-secret")
	r.open("模型")
	r.click("127.0.0.1")
	r.click("显示密钥")
	args := r.last("readModelApiKey")
	if len(args) != 2 || args[0] != "p1" || args[1] != "mock" {
		t.Fatalf("读取密钥参数 %v", args)
	}
	r.want("saved-secret")
}

func TestCustomHeadersKeepWhatWasTyped(t *testing.T) {
	headers, err := parseHeaders(`{"X-Account": 1234567, "X-Ratio": 1.50, "X-Flag": true, "X-Text": "a b"}`)
	if want := (doc{"X-Account": "1234567", "X-Ratio": "1.50", "X-Flag": "true", "X-Text": "a b"}); err != nil || !same(headers, want) {
		t.Errorf("请求头 = %v（%v），应为 %v", headers, err, want)
	}
	for text, want := range map[string]string{`{"X": `: "格式有误", `["X"]`: "JSON 对象", `null`: "JSON 对象", `{"X": null}`: "「X」", `{"X": {"a": 1}}`: "「X」"} {
		if _, err := parseHeaders(text); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s 的提示 = %v，应包含 %q", text, err, want)
		}
	}
}
