package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/host"
)

// newLiveRig 把界面接到真实适配器和 Runtime Host。BINY_MYGO_LIVE 指向一个已有数据的测试沙箱，未设置时跳过。
func newLiveRig(t *testing.T, width, height float32) *rig {
	t.Helper()
	root := os.Getenv("BINY_MYGO_LIVE")
	if root == "" {
		t.Skip("没有设置 BINY_MYGO_LIVE")
	}
	env := map[string]string{"BINY_MYGO_DATA_DIR": filepath.Join(root, "data"), "BINY_MYGO_RUNTIME": os.Getenv("BINY_MYGO_RUNTIME")}
	layout, err := host.Resolve(func(name string) string { return env[name] }, "", "")
	if err != nil {
		t.Fatal(err)
	}
	// 只给沙箱自己的环境：PATH 里的 security 是记录用的假命令，碰不到真实钥匙串。
	variables := layout.Environment([]string{"HOME=" + filepath.Join(root, "home"), "TMPDIR=" + os.TempDir(), "LANG=zh_CN.UTF-8", "PATH=" + filepath.Join(root, "bin"), "BINY_MYGO_KEYCHAIN_SERVICE=com.biny.isolated.test"})
	r := &rig{t: t, live: true, posts: make(chan func(), 10_000), backend: &fakeBackend{}}
	supervisor := bridge.NewSupervisor(bridge.Command{Node: layout.Node, Entry: layout.Entry, Env: variables, Log: os.Stderr},
		func(phase bridge.Phase, err error) { r.posts <- func() { r.store.OnPhase(phase, err) } },
		func(body json.RawMessage) { event := DecodeEvent(body); r.posts <- func() { r.store.OnEvent(event) } })
	platform := Platform{
		ChooseFiles: func(func([]string)) {}, OpenURL: func(url string) { r.opened = append(r.opened, url) }, RevealPath: func(string) {},
		Window: func(_ string, _ json.RawMessage, done func(any, error)) { done(nil, nil) },
	}
	r.store = NewStore(supervisor, desk.OpenPrefs(""), platform, func(fn func()) { r.posts <- fn })
	r.Tester = ui.NewTester(r.store.View, width, height)
	supervisor.Start()
	t.Cleanup(func() { supervisor.Stop(); r.store.Close(); r.Tester.Close() })
	return r
}

// until 处理真实的异步结果，直到条件成立。
func (r *rig) until(what string, done func() bool) {
	r.t.Helper()
	for deadline := time.Now().Add(30 * time.Second); !done(); {
		if time.Now().After(deadline) {
			r.t.Fatalf("等不到%s：%q", what, r.Texts())
		}
		r.settle()
		r.Advance(20 * time.Millisecond)
	}
}

func TestLiveScenes(t *testing.T) {
	r := newLiveRig(t, 1240, 820)
	r.until("会话列表", func() bool { return r.has("测试：历史会话 7 long 3") })
	r.click("测试：你好，md 请展示一段说明")
	r.until("对话内容", func() bool { return r.has("想一想 [[think]]") })
	for _, dark := range []bool{false, true} {
		r.store.SetSystemDark(dark)
		name := map[bool]string{false: "light", true: "dark"}[dark]
		r.shot("main-chat-" + name + "-new")
	}
}

// TestLiveTour 使用 mygo-mock-model 的 [[tour]] 生成的测试会话，验证真实桥接消息能在主窗口显示。
func TestLiveTour(t *testing.T) {
	id := os.Getenv("BINY_MYGO_TOUR")
	if id == "" {
		t.Skip("未指定演示会话")
	}
	r := newLiveRig(t, 1480, 920)
	r.until("项目", func() bool { return r.store.project.Peek() != "" })
	r.store.OpenSession(desk.SessionRef{ProjectID: r.store.project.Peek(), SessionID: id})
	r.until("聊天记录", func() bool { return len(r.store.rows.Peek()) > 0 })
	r.settle()
	r.want("用了 4 个工具")
	r.click("展开活动")
	r.want("README.md")
	r.shot("tour-chat")
	r.want("先确认 README")
	r.click("执行 检查文档")
	r.until("命令退出码", func() bool { return r.has("退出码 3") && r.has("正在检查") })
	r.shot("tour-command")
	r.Scroll(ui.Point{X: 600, Y: 300}, 0, -3000)
	r.Advance(time.Second)
	r.click("收起活动")
	r.click("变更")
	r.Advance(500 * time.Millisecond)
	if len(r.store.changedFiles()) != 1 {
		t.Fatal("缺少改动文件")
	}
	r.shot("tour-changes")
	r.click("文件")
	r.until("文件列表", func() bool { _, ok := r.AccessByRole(ui.RoleButton, "README.md"); return ok })
	r.click("README.md")
	r.until("文件内容", func() bool { return r.has("这是测试用的说明") })
	r.shot("tour-file")
	r.click("工具")
	r.Advance(400 * time.Millisecond)
	r.click("编辑 README.md")
	r.until("工具差异", func() bool { return r.has("文件变更") })
	r.shot("tour-tools")
	r.settingsWindow()
	r.store.OpenSettings("聊天")
	r.until("聊天偏好", func() bool { return r.has("新对话默认能力") })
	r.shot("tour-settings")
	r.click("网络搜索")
	r.want("选择搜索引擎")
	// 默认大小的窗口放不下整个导航，直接打开靠后的页面，再回到前面。
	r.store.OpenSettings("隐私脱敏")
	r.until("审计页", func() bool { return r.has("暂无请求记录") || r.has("请求次数") })
	r.store.OpenSettings("模型")
	r.until("供应商详情", func() bool { return r.has("服务商配置") && r.has("获取模型") })
	r.shot("tour-models")
	for _, v := range []struct{ tab, label, shot string }{{"技能", "查看内容", "skills"}, {"MCP 服务器", "computer-use", "mcp"}, {"插件", "搜索插件", "plugins"}, {"浏览器", "地址栏搜索引擎", "browser"}} {
		r.click(v.tab)
		r.until(v.tab, func() bool { return r.has(v.label) })
		r.settle()
		r.shot("tour-" + v.shot)
	}
}
