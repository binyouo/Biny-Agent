package settings

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestSkillOverride(t *testing.T) {
	r := newRig(t, 1440, 900)
	r.backend.set("skillCatalog", doc{"skills": []any{doc{"id": "s", "name": "demo", "ref": "builtin:demo", "description": "Example"}}})
	r.open("技能")
	r.want("demo", "Example")
	r.click("启用 demo")
	if v := r.c.draft.get("skills", "projectOverrides", "builtin:demo"); v != false {
		t.Fatalf("override %v", v)
	}
	r.click("查看内容")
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
	r.click("卸载 sample")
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
	m := newMCPEditor(server, "mock")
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

// 环境变量区分大小写；请求头不区分，只改大小写时要清掉旧的一份。
func TestMCPFieldNames(t *testing.T) {
	m := newMCPEditor(doc{"name": "mock", "transport": "remote", "commandOrUrl": "https://example.com/mcp", "headerNames": []any{"Authorization"}}, "mock")
	add := func(items *ui.Signal[[]*mcpSecret], key string) {
		items.Set(append(items.Peek(), &mcpSecret{ui.NewSignal(key), ui.NewSignal("value"), false, false}))
	}
	add(m.env, "PATH")
	add(m.env, "path")
	add(m.headers, "authorization")
	if _, err := m.payload(); err == nil {
		t.Error("重复的请求头应提示")
	}
	m.headers.Set(m.headers.Peek()[1:])
	body, err := m.payload()
	if err != nil {
		t.Fatal(err)
	}
	if env := body["env"].([]doc); len(env) != 2 {
		t.Errorf("环境变量 = %v", env)
	}
	if headers := body["headers"].([]doc); len(headers) != 2 || headers[0]["action"] != "set" || headers[1]["key"] != "Authorization" || headers[1]["action"] != "clear" {
		t.Errorf("请求头 = %v", headers)
	}
}

// 其他设置的保存会推进配置版本，不影响编辑；这台服务器自己被改过时先提示。
func TestMCPSaveAfterOtherChanges(t *testing.T) {
	r := newRig(t, 1440, 920)
	server := func(target, state string) doc {
		return doc{"name": "mock", "enabled": true, "transport": "stdio", "commandOrUrl": target, "args": []any{"/Users/me/My Folder/server.js"}, "state": state}
	}
	r.backend.set("mcpSnapshot", doc{"configRevision": "v1", "servers": []any{server("node", "connecting")}})
	r.open("MCP 服务器")
	r.click("编辑 mock")
	r.enter("说明", "改过的说明")
	r.click("测试连接")
	if args := r.last("mcpTestServer"); len(args) != 3 || args[2] != "mock" {
		t.Errorf("测试连接没有带上原来的服务器：%v", args)
	}
	r.backend.set("mcpSnapshot", doc{"configRevision": "v2", "servers": []any{server("bun", "connected")}})
	r.click("保存服务器")
	r.want("「mock」刚在别处改动过")
	if calls := r.backend.named("mcpUpsertServer"); len(calls) != 0 {
		t.Fatalf("不应覆盖别处的改动：%v", calls)
	}
	r.backend.set("mcpSnapshot", doc{"configRevision": "v3", "servers": []any{server("node", "connected")}})
	r.click("保存服务器")
	args := r.last("mcpUpsertServer")
	if args[1] != "mock" || args[3] != "v3" || !same(texts(args[2], "args"), []string{"/Users/me/My Folder/server.js"}) {
		t.Errorf("提交内容错误：%v", args)
	}
}

func TestMCPMarketLoadsOnFirstVisit(t *testing.T) {
	r := newRig(t, 1440, 920)
	r.backend.set("mcpSnapshot", doc{"configRevision": "v1", "servers": []any{}, "catalog": doc{"status": "idle", "entries": []any{}}})
	r.backend.holdOp("mcpRefreshCatalog")
	r.open("MCP 服务器")
	r.click("服务目录")
	r.want("正在加载服务目录…")
	r.reply("mcpRefreshCatalog", doc{"status": "ready", "entries": []any{doc{"name": "archive"}}}, nil)
	r.want("archive")
	r.click("已配置")
	r.click("服务目录")
	if calls := r.backend.named("mcpRefreshCatalog"); len(calls) != 1 {
		t.Errorf("再次打开不应重新联网：%d 次", len(calls))
	}
}
func TestBrowserSettings(t *testing.T) {
	r := newRig(t, 1440, 920)
	r.c.hooks.Shared = true
	r.backend.set("browserEnvironments", []doc{{"name": "默认", "id": "default", "proxy": doc{"mode": "system"}}})
	r.backend.set("browserRelayStatus", doc{"running": true})
	r.open("浏览器")
	r.want("等待连接", "默认", "系统代理")
	for state, want := range map[string]string{"not_installed": "未安装", "away": "确认 Biny Browser 扩展已启用", "outdated": "需要重新加载", "off": "你断开了连接"} {
		r.backend.set("browserRelayStatus", doc{"running": true, "state": state})
		r.Advance(4 * time.Second)
		r.settle()
		r.want(want)
	}
	r.shot("browser")
	// 在 Chrome 里装好扩展后，不用手动刷新。
	r.backend.set("browserRelayStatus", doc{"running": true, "connected": true, "browsers": []any{doc{"browserName": "Chrome"}}})
	r.Advance(4 * time.Second)
	r.settle()
	r.want("已连接 Chrome")
	r.click("默认使用无痕标签页")
	if !r.c.Prefs.Bool("browser.private") {
		t.Fatal("无痕设置未保存")
	}
	r.click("新建浏览器环境")
	r.enter("环境名称", "demo")
	r.shot("browser-new")
	r.click("保存环境")
	args := r.last("browserEnvironmentCreate")
	if str(args[0], "name") != "demo" || str(args[0], "proxy", "mode") != "system" {
		t.Fatal(args)
	}
}

// 替换登录状态和清空数据都先确认，完成后说明结果。
func TestBrowserEnvironmentData(t *testing.T) {
	r := newRig(t, 1440, 920)
	r.c.hooks.Shared = true
	r.backend.set("browserRelayStatus", doc{"running": true})
	r.backend.set("browserEnvironments", []doc{{"name": "默认", "id": "default", "proxy": doc{"mode": "system"}}, {"name": "Work", "id": "w1", "proxy": doc{"mode": "direct"}}})
	r.backend.set("browserEnvironmentImportCookies", doc{"imported": 12, "failed": 1})
	r.open("浏览器")
	r.shot("browser-environments")
	r.click("把默认环境的登录状态复制到 Work")
	if len(r.backend.named("browserEnvironmentImportCookies")) != 0 {
		t.Fatal("确认前不应替换登录状态")
	}
	r.clickIn("替换「Work」的登录状态？", "替换")
	if args := r.last("browserEnvironmentImportCookies"); len(args) != 2 || args[0] != "default" || args[1] != "w1" {
		t.Fatalf("复制方向不对：%v", args)
	}
	r.want("已复制 12 个 Cookie 到「Work」，1 个未能写入。")
	r.click("清空环境 Work")
	r.clickIn("清空环境「Work」？", "清空")
	r.want("已清空「Work」的网站数据。")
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
	for text, want := range map[string][]string{
		`--root "/Users/me/My Folder" --name='a b' it's`: {"--root", "/Users/me/My Folder", "--name=a b", "it's"},
		"\"/Users/me/My Folder\"\n--flag":                {"/Users/me/My Folder", "--flag"},
	} {
		if got := parseMcpArguments(text); !slices.Equal(got, want) {
			t.Errorf("%q = %q，应为 %q", text, got, want)
		}
	}
	for _, args := range [][]string{{"/Users/me/My Folder/server.js"}, {`{"a": 1}`}, {"-y", "a b"}, {"plain"}, {}} {
		if got := parseMcpArguments(mcpArgumentsText(args)); !slices.Equal(got, args) {
			t.Errorf("%q 写回后变成 %q", args, got)
		}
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
	r.backend.set("skillImportExisting", []any{doc{"id": "u1", "name": "existing", "installedPath": "/tmp/managed/existing", "alreadyInstalled": false}})
	var scopes []string
	r.c.hooks.CapabilitiesChanged = func(scope, project string) { scopes = append(scopes, scope+":"+project) }
	r.open("技能")
	r.click("导入已有 (1)")
	r.want("导入已有", "选择要导入到 Biny 统一管理的技能", "existing")
	r.want("0 项已选")
	r.click("选择 existing")
	r.want("1 项已选")
	r.backend.set("skillCatalog", doc{"skills": []any{doc{"id": "s1", "name": "existing", "ref": "global:existing", "description": "刚导入的技能"}}, "unmanagedSkills": []any{}})
	r.click("导入已选")
	if ids, ok := r.last("skillImportExisting")[0].([]any); !ok || len(ids) != 1 || ids[0] != "u1" {
		t.Fatalf("import ids: %#v", r.last("skillImportExisting"))
	}
	r.wantNo("选择要导入到 Biny 统一管理的技能")
	r.want("刚导入的技能")
	if !slices.Equal(scopes, []string{"skills:"}) {
		t.Errorf("导入到全局目录后应刷新全部项目：%v", scopes)
	}

	// 只导入了一部分时说明哪些没有导入，列表照样刷新。
	pending := func(ids ...string) (items []any) {
		for _, id := range ids {
			items = append(items, doc{"id": id, "name": id, "path": "/tmp/skills/" + id})
		}
		return items
	}
	r.backend.set("skillCatalog", doc{"skills": []any{}, "unmanagedSkills": pending("unsafe", "later")})
	r.click("刷新技能")
	r.click("导入已有 (2)")
	r.click("选择 unsafe")
	r.click("选择 later")
	r.backend.set("skillImportExisting", errors.New("以下技能没有导入：\nunsafe：资源不能是符号链接"))
	r.backend.set("skillCatalog", doc{"skills": []any{}, "unmanagedSkills": pending("unsafe")})
	r.click("导入已选")
	r.want("以下技能没有导入：\nunsafe：资源不能是符号链接", "导入已有 (1)")
	if len(scopes) != 2 {
		t.Errorf("部分导入后也应刷新全部项目：%v", scopes)
	}
}

func TestSkillVersionUpdate(t *testing.T) {
	r := newRig(t, 1240, 820)
	version := func(id, revision string) doc {
		return doc{"id": id, "name": "demo", "revision": strings.Repeat(revision, 40), "source": doc{"owner": "example", "repository": "skills", "branch": "main", "directory": "demo"}}
	}
	r.backend.set("skillCatalog", doc{"skills": []any{doc{"id": "s", "name": "demo", "ref": "global:demo", "description": "示例", "files": []any{doc{"path": "SKILL.md"}}}}})
	r.backend.set("skillVersion", version("v1", "a"))
	r.backend.set("skillFileRead", doc{"path": "SKILL.md", "content": "旧内容"})
	r.open("技能")
	r.click("查看内容")
	r.want("example/skills · aaaaaaaaaaaa", "旧内容")
	r.backend.set("skillVersionUpdate", doc{"name": "demo", "version": version("v1", "a")})
	r.click("检查并更新")
	r.want("已是最新版本")
	r.backend.set("skillVersion", version("v2", "b"))
	r.backend.set("skillFileRead", doc{"path": "SKILL.md", "content": "新内容"})
	r.backend.set("skillVersionUpdate", doc{"name": "demo", "version": version("v2", "b")})
	r.click("检查并更新")
	r.want("技能已更新", "example/skills · bbbbbbbbbbbb", "新内容")
	if args := r.last("skillVersionUpdate"); args[0] != "s" || args[1] != "v1" {
		t.Errorf("更新应带上看到的版本：%v", args)
	}
}

// 全局和项目各装一份，市场只按选中的安装位置显示已安装和更新。
func TestPluginMarketScopeAndLinks(t *testing.T) {
	r := newRig(t, 1440, 920)
	r.backend.set("pluginCatalog", doc{"plugins": []any{doc{"name": "sample", "pluginId": "demo", "scope": "global", "managed": true, "enabled": true, "version": "2.0.0", "author": "示例作者", "entry": "index.js",
		"installedAt": "2026-12-01T02:03:04.000Z", "homepage": "file:///etc/hosts", "source": doc{"repository": "https://github.com/example/plugins", "path": "demo", "branch": "release"}}}})
	r.backend.set("pluginRegistry", doc{"plugins": []any{doc{"id": "demo", "name": "sample", "version": "1.0.0", "author": doc{"name": "市场作者"}, "tags": []any{"工具", "示例"},
		"repository": "https://github.com/example/plugins", "path": "demo", "homepage": "https://example.com/demo"}}})
	r.open("插件")
	r.want("作者 示例作者 · ID demo · 入口 index.js · 安装于 " + time.Date(2026, 12, 1, 2, 3, 4, 0, time.UTC).Local().Format("2006-01-02 15:04"))
	r.wantNo("主页")
	r.click("查看源码")
	r.click("插件市场")
	r.want("已安装", "重新安装", "作者 市场作者 · #工具 · #示例")
	r.click("主页")
	r.click("查看源码")
	if want := []string{"https://github.com/example/plugins/tree/release/demo", "https://example.com/demo", "https://github.com/example/plugins/tree/main/demo"}; !slices.Equal(r.opened, want) {
		t.Errorf("打开的地址 %q", r.opened)
	}
	r.click("当前项目")
	r.want("安装")
	r.wantNo("重新安装")
}

func TestSkillLongDescriptionLayout(t *testing.T) {
	r := newRig(t, 800, 600)
	var skills []doc
	for i := range 12 {
		name := fmt.Sprintf("skill-%d", i)
		skills = append(skills, doc{"id": name, "name": name, "ref": "builtin:" + name, "description": strings.Repeat("这是一段较长的说明文字。", 42) + "…"})
	}
	r.backend.set("skillCatalog", doc{"skills": skills})
	r.open("技能")
	r.want("skill-0")
	r.shot("skills-long")
	title, toggle := r.bounds("skill-0"), r.bounds("启用 skill-0")
	if !near(title.Y, toggle.Y) || r.bounds("skill-1").Y-title.Y > 150 {
		t.Fatalf("技能摘要过高或开关未对齐：%+v %+v (dy=%v)", title, toggle, r.bounds("skill-1").Y-title.Y)
	}
	r.click("查看内容")
	if r.bounds("skill-1").Y-title.Y < 160 || !near(r.bounds("启用 skill-0").Y, title.Y) {
		t.Fatal("展开后应显示详情区，开关仍与标题对齐")
	}
	r.click("收起内容")
	r.Scroll(ui.Point{X: 500, Y: 410}, 0, 390)
	r.Advance(300 * time.Millisecond)
	r.enter("搜索技能", "skill-")
	r.Advance(300 * time.Millisecond)
	if top := r.bounds("skill-0").Y; top < r.bounds("搜索技能").Y+30 || top >= title.Y {
		t.Fatalf("筛选后首项未从列表顶部完整显示：%v", top)
	}
}

func TestMCPEditAcrossPages(t *testing.T) {
	r := newRig(t, 960, 720)
	var servers []doc
	for _, state := range []string{"connected", "connecting", "disconnected", "not-started", "disabled"} {
		servers = append(servers, doc{"name": "mock-" + state, "state": state, "enabled": state != "disabled", "transport": "stdio", "commandOrUrl": "node"})
	}
	servers = append(servers, doc{"name": "mock-auth", "state": "disconnected", "enabled": true, "authRequired": true, "transport": "remote", "commandOrUrl": "https://example.com/mcp"})
	r.backend.set("mcpSnapshot", doc{"configRevision": "v2", "servers": servers})
	r.backend.holdOp("mcpUpsertServer")
	r.open("MCP 服务器")
	r.want("已连接", "连接中", "连接失败", "待连接", "已停用", "需要登录")
	if _, ok := r.AccessByRole(ui.RoleButton, "保存"); ok {
		t.Fatal("设置随改随存，不应显示全局保存")
	}
	r.shot("mcp-status")
	r.click("添加服务器")
	r.enter("服务器名称", "sample")
	r.enter("命令", "node")
	r.shot("mcp-edit")
	r.click("保存服务器")
	args := r.last("mcpUpsertServer")
	if args[0] != "p1" || str(args[2], "name") != "sample" || str(args[2], "command") != "node" || args[3] != "v2" {
		t.Fatalf("提交内容错误：%v", args)
	}
	r.reply("mcpUpsertServer", doc{"configRevision": "v3", "servers": []doc{{"name": "sample", "state": "connected", "enabled": true}}}, nil)
	r.want("sample", "添加服务器")
	r.wantNo("保存服务器")
	if len(r.backend.named("saveSettings")) != 0 {
		t.Fatal("保存服务器不应提交其他设置")
	}
}

func TestMCPDraftDiscard(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("mcpSnapshot", doc{"configRevision": "v2"})
	r.open("MCP 服务器")
	r.click("添加服务器")
	r.enter("服务器名称", "draft-server")
	r.click("取消")
	r.clickIn("放弃未保存的服务器配置？", "取消")
	r.want("draft-server")
	r.click("取消")
	r.clickIn("放弃未保存的服务器配置？", "放弃")
	r.wantNo("draft-server")
	r.want("添加服务器")
}

func TestMCPProjectSwitchIsolatesDraft(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("mcpSnapshot", func(args []any) any {
		return doc{"configRevision": args[0], "servers": []doc{{"name": "mock-" + args[0].(string), "state": "connected"}}}
	})
	r.open("MCP 服务器")
	r.click("添加服务器")
	r.enter("服务器名称", "project-one-draft")
	second := r.workspace.Peek()
	second.Project.ID = "p2"
	r.workspace.Set(second)
	r.settle()
	r.want("改为设置当前项目", "服务器名称")
	r.c.switchProject()
	r.settle()
	r.clickIn("有未保存的更改，确定要切换吗？", "切换")
	r.want("mock-p2", "添加服务器")
	r.wantNo("project-one-draft")
	r.wantNo("mock-p1")
}

func TestImportsLastErrorUpdatesReactively(t *testing.T) {
	r := newRig(t, 1240, 820)
	snap := applicationImportSnapshot{
		Sync: applicationImportSync{HasSelection: true, Enabled: true},
	}
	r.backend.set("applicationImports", func([]any) any { return snap })
	r.backend.set("syncApplicationImports", func([]any) any {
		snap.Sync.LastError = "同步失败：权限不足"
		return snap
	})
	r.open("导入")
	r.want("保持导入同步")
	r.wantNo("同步失败：权限不足")
	r.click("立即检查")
	r.want("同步失败：权限不足")
}

func TestExtensionsLiveSearchAndLogin(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.set("pluginCatalog", doc{"plugins": []doc{
		{"name": "first plugin", "description": "searchable"}, {"name": "second plugin"},
	}})
	r.open("插件")
	r.want("first plugin", "second plugin")
	r.enter("搜索插件", "searchable")
	r.want("first plugin")
	r.wantNo("second plugin")
	r.enter("搜索插件", "")
	r.want("second plugin")

	r.backend.set("mcpSnapshot", doc{"configRevision": "v1", "servers": []doc{
		{"name": "files", "toolNames": []string{"read_local"}, "hasResources": true},
		{"name": "cloud", "enabled": true, "authRequired": true, "transport": "remote"},
	}})
	r.backend.set("mcpRefreshCatalog", doc{"entries": []doc{
		{"name": "archive", "author": "demo"}, {"name": "calendar"},
	}})
	r.backend.set("mcpLoginStart", doc{"id": "flow", "url": "https://example.com/mock"})
	r.backend.holdOp("mcpLoginFinish")
	r.backend.holdOp("mcpDetails")
	r.open("MCP 服务器")
	r.want("files", "cloud")
	r.enter("搜索 MCP", "read_local")
	r.want("files")
	r.wantNo("cloud")
	r.click("1 个工具")
	r.want("正在读取资源")
	r.reply("mcpDetails", doc{"resources": []doc{}}, nil)
	r.want("暂无可用资源")
	r.wantNo("正在读取资源")
	r.clickIn("files 详情", "关闭")
	r.enter("搜索 MCP", "")
	r.click("登录授权")
	r.want("取消登录")
	r.click("取消登录")
	r.want("登录授权")
	if calls := r.backend.named("mcpLoginCancel"); len(calls) != 1 || r.last("mcpLoginCancel")[0] != "flow" {
		t.Fatalf("取消登录没有定位到当前请求：%v", calls)
	}
	r.reply("mcpLoginFinish", doc{}, nil)
	r.want("files", "cloud")
	r.click("服务目录")
	r.want("archive", "calendar")
	r.enter("搜索 MCP", "demo")
	r.want("archive")
	r.wantNo("calendar")
}

func TestMCPClipboardImport(t *testing.T) {
	r := newRig(t, 1440, 920)
	r.backend.set("mcpSnapshot", doc{"configRevision": "v2", "servers": []any{}})
	r.open("MCP 服务器")
	r.click("添加服务器")
	r.SetClipboard("不是配置")
	r.click("从剪贴板导入")
	r.want("剪贴板里没有可识别的 MCP 配置")
	r.SetClipboard(`{"mcpServers":{"zeta":{"command":"npx","args":["-y","pkg a"],"env":{"TOKEN":"secret"},"startupTimeoutMs":30000},"alpha":{"url":"https://example.com/sse","type":"sse"}}}`)
	r.click("从剪贴板导入")
	r.want("已填入第一个")
	r.click("保存服务器")
	args := r.last("mcpUpsertServer")
	body := args[2]
	if str(body, "name") != "zeta" || str(body, "command") != "npx" || texts(body, "args")[1] != "pkg a" || args[3] != "v2" || num(body, "startupTimeoutMs") != 30000 {
		t.Fatal(args)
	}
	if env := list(body, "env"); len(env) != 1 || str(env[0], "key") != "TOKEN" || str(env[0], "value") != "secret" {
		t.Fatal(env)
	}
	m, more, err := mcpFromClipboard(`{"alpha":{"url":"https://example.com/sse","type":"sse"}}`)
	if err != nil || more {
		t.Fatal(more, err)
	}
	if got, err := m.payload(); err != nil || got["url"] != "https://example.com/sse" || got["remoteProtocol"] != "sse" {
		t.Fatal(got, err)
	}
}

func TestMarketCategories(t *testing.T) {
	r := newRig(t, 1440, 920)
	r.backend.set("mcpSnapshot", doc{"configRevision": "v2", "servers": []any{}})
	r.backend.set("mcpRefreshCatalog", doc{"categories": []any{"数据", "开发"}, "entries": []any{
		doc{"name": "db", "category": "数据", "featured": true, "repositoryUrl": "https://example.com/db"}, doc{"name": "dev", "category": "开发"},
	}})
	r.open("MCP 服务器")
	r.click("服务目录")
	r.want("db", "dev", "精选")
	r.pick("筛选分类", "数据")
	r.want("db", "打开 db 的项目页面")
	r.wantNo("dev")
}

func TestPluginUpdateAll(t *testing.T) {
	r := newRig(t, 1440, 920)
	r.backend.set("pluginCatalog", doc{"plugins": []any{
		doc{"name": "old", "pluginId": "a", "scope": "global", "managed": true, "version": "1.9.0", "category": "工具"},
		doc{"name": "old2", "pluginId": "b", "scope": "project", "managed": true, "version": "2.0.0-beta.2", "category": "主题"},
		doc{"name": "ahead", "pluginId": "c", "scope": "global", "managed": true, "version": "3.0.0", "category": "工具"},
	}})
	r.backend.set("pluginRegistry", doc{"plugins": []any{
		doc{"id": "a", "name": "old", "version": "1.10.0"}, doc{"id": "b", "name": "old2", "version": "2.0.0"}, doc{"id": "c", "name": "ahead", "version": "2.9.0"},
	}})
	r.open("插件")
	r.wantNo("全部更新")
	r.click("插件市场")
	r.click("已安装")
	r.pick("筛选分类", "主题")
	r.want("old2")
	r.wantNo("ahead")
	// 第一个更新失败时，第二个照常更新。
	r.backend.set("pluginInstall", func(args []any) any {
		if args[1] == "a" {
			return errors.New("插件目录不可写")
		}
		return doc{}
	})
	r.click("全部更新（2）")
	if calls := r.backend.named("pluginInstall"); len(calls) != 2 {
		t.Fatal(calls)
	}
	r.want("以下插件没有更新：\nold：插件目录不可写")
	for _, pair := range [][2]string{{"1.0.0", "1.0.0"}, {"1.0.0-rc.1", "1.0.0"}, {"", "1.0.0"}, {"abc", "1.0.0"}, {"1.0.0-beta.2", "1.0.0-beta.10"}} {
		if newerVersion(pair[0], pair[1]) {
			t.Errorf("%s 不应比 %s 新", pair[0], pair[1])
		}
	}
}
