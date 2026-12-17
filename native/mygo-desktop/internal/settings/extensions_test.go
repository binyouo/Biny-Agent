package settings

import "testing"

func TestSkillOverride(t *testing.T) {
	r := newRig(t, 1440, 900)
	r.backend.set("skillCatalog", doc{"skills": []any{doc{"id": "s", "name": "demo", "ref": "builtin:demo", "description": "Example"}}})
	r.open("技能")
	r.want("demo", "Example")
	r.click("启用 demo")
	if v := r.c.draft.get("skills", "projectOverrides", "builtin:demo"); v != false {
		t.Fatalf("override %v", v)
	}
	r.click("详情")
	r.click("恢复继承")
	if v := r.c.draft.get("skills", "projectOverrides", "builtin:demo"); v != nil {
		t.Fatalf("override %v", v)
	}
}
func TestPluginScope(t *testing.T) {
	r := newRig(t, 1440, 900)
	r.backend.set("pluginCatalog", doc{"plugins": []any{doc{"name": "sample", "pluginId": "demo", "scope": "global", "managed": true, "enabled": true}}})
	r.open("插件")
	r.click("启用 sample")
	args := r.last("pluginSetEnabled")
	if len(args) != 4 || args[1] != "demo" || args[2] != false || args[3] != "global" {
		t.Fatal(args)
	}
	r.click("卸载")
	r.want("卸载 sample？")
	r.click("取消")
	if len(r.backend.named("pluginUninstall")) != 0 {
		t.Fatal("未确认时不应卸载")
	}
}
func TestMCPEditPreservesSecrets(t *testing.T) {
	r := newRig(t, 1440, 920)
	server := doc{"name": "mock", "transport": "stdio", "commandOrUrl": "node", "args": []any{"mcp.js", "a b"}, "state": "disabled", "environmentKeys": []any{"TOKEN", "OLD"}}
	r.backend.set("mcpSnapshot", doc{"configRevision": "v2", "servers": []any{server}})
	r.open("MCP 服务器")
	r.want("mock", "已停用")
	r.click("启用 mock")
	args := r.last("mcpSetEnabled")
	if len(args) != 4 || args[1] != "mock" || args[2] != true || args[3] != "v2" {
		t.Fatal(args)
	}
	m := newMCPEditor(server, "mock", "v2")
	m.env.Set(m.env.Peek()[:1])
	body, err := m.payload()
	if err != nil {
		t.Fatal(err)
	}
	mutations := body["env"].([]doc)
	if len(mutations) != 2 || mutations[0]["action"] != "keep" || mutations[1]["action"] != "clear" || body["args"].([]string)[1] != "a b" {
		t.Fatal(body)
	}
}
func TestBrowserSettings(t *testing.T) {
	r := newRig(t, 1440, 920)
	r.c.hooks.Shared = true
	r.backend.set("browserEnvironments", []doc{{"name": "默认", "id": "default", "proxy": doc{"mode": "system"}}})
	r.backend.set("browserRelayStatus", doc{"running": true})
	r.open("浏览器")
	r.want("等待连接", "默认", "系统代理")
	r.click("默认使用无痕标签页")
	if !r.c.Prefs.Bool("browser.private") {
		t.Fatal("无痕设置未保存")
	}
	r.click("新建浏览器环境")
	r.enter("环境名称", "demo")
	r.click("保存环境")
	args := r.last("browserEnvironmentCreate")
	if str(args[0], "name") != "demo" || str(args[0], "proxy", "mode") != "system" {
		t.Fatal(args)
	}
}

func TestPluginGlobalCapabilities(t *testing.T) {
	r := newRig(t, 1440, 900)
	var scopes []string
	r.c.hooks.CapabilitiesChanged = func(_, project string) { scopes = append(scopes, project) }
	r.backend.set("pluginCatalog", doc{"plugins": []any{
		doc{"name": "globalp", "pluginId": "g", "scope": "global", "managed": true, "enabled": true},
		doc{"name": "projp", "pluginId": "p", "scope": "project", "managed": true, "enabled": true},
	}})
	r.open("插件")
	r.click("启用 globalp")
	if len(scopes) == 0 || scopes[len(scopes)-1] != "" {
		t.Fatalf("全局插件应刷新全部项目能力：%v", scopes)
	}
	r.click("启用 projp")
	if len(scopes) == 0 || scopes[len(scopes)-1] != "p1" {
		t.Fatalf("项目插件应只刷新当前项目：%v", scopes)
	}
}

func TestMCPArguments(t *testing.T) {
	if got := parseMcpArguments("npx -y pkg"); len(got) != 3 || got[0] != "npx" || got[1] != "-y" || got[2] != "pkg" {
		t.Fatalf("单行参数 %v", got)
	}
	if got := parseMcpArguments("first arg\n\n  second arg  \r\n"); len(got) != 2 || got[0] != "first arg" || got[1] != "second arg" {
		t.Fatalf("多行参数 %v", got)
	}
	if got := parseMcpArguments("   \n  "); len(got) != 0 {
		t.Fatalf("空参数 %v", got)
	}
}

func TestBrowserRelayActions(t *testing.T) {
	r := newRig(t, 1440, 920)
	r.c.hooks.Shared = true
	r.backend.set("browserEnvironments", []doc{})
	r.backend.set("browserRelayStatus", doc{"running": true, "connected": false, "browsers": []any{}})
	r.backend.set("browserRelayInstall", doc{"extensionPath": "/tmp/biny-extension"})
	r.backend.set("browserRelaySetup", doc{"extensionPath": "/tmp/biny-extension"})
	r.open("浏览器")
	r.click("打开扩展目录")
	r.want("/tmp/biny-extension", "扩展目录已打开")
	r.click("重新配对")
	r.clickIn("重新生成配对地址？", "确认并复制新地址")
	if args := r.last("browserRelaySetup"); len(args) != 1 || args[0] != true {
		t.Fatal(args)
	}
	r.want("新配对地址已复制")
	r.click("断开连接")
	if len(r.backend.named("browserRelayDisconnect")) != 0 {
		t.Fatal("未确认时不应断开")
	}
	r.clickIn("撤销全部连接？", "确认撤销")
	r.last("browserRelayDisconnect")
	r.want("连接已撤销")
}

func TestSkillImportDialog(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("skillCatalog", doc{"skills": []any{}, "unmanagedSkills": []any{
		doc{"id": "u1", "name": "existing", "description": "已有技能", "path": "/tmp/skills/existing"},
	}})
	r.backend.set("skillImportExisting", doc{"skills": []any{doc{"id": "s1", "name": "existing", "ref": "global:existing", "description": "已有技能"}}})
	r.open("技能")
	r.click("导入已有 (1)")
	r.want("导入已有", "选择要导入到 Biny 统一管理的技能", "existing")
	r.want("0 项已选")
	r.click("选择 existing")
	r.want("1 项已选")
	r.click("导入已选")
	if ids, ok := r.last("skillImportExisting")[0].([]any); !ok || len(ids) != 1 || ids[0] != "u1" {
		t.Fatalf("import ids: %#v", r.last("skillImportExisting"))
	}
}
