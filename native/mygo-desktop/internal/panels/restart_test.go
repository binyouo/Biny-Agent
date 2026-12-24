package panels

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// 后台进程重启后，旧终端、预览服务和共享标签都不存在了。界面要放下它们，并认得新进程重新编号的状态。
func TestRestartDropsWhatTheOldBackendRan(t *testing.T) {
	r := newRig(t, 1240, 820)
	defer r.panels.Dispose()
	started := false
	r.backend.results["listTerminals"] = answer(func([]any) (any, error) {
		if started {
			return []terminalSlot{}, nil
		}
		return []terminalSlot{{SlotID: "default", TerminalID: "old"}}, nil
	})
	r.backend.results["createTerminal"] = answer(func([]any) (any, error) {
		if started {
			return terminalHandle{TerminalID: "new", Replay: "新的终端"}, nil
		}
		return terminalHandle{TerminalID: "old", Replay: "旧的终端"}, nil
	})
	r.backend.results["projectPreviewStatus"] = answer(func([]any) (any, error) {
		if started {
			return previewStatus{Kind: "stopped"}, nil
		}
		return previewStatus{Kind: "script", TerminalID: "web", URL: "http://localhost:5173/"}, nil
	})
	r.open(Browser)
	g := r.panels.browser.group("p1")
	r.emitBrowser(browserSnapshot{ProjectID: "p1", Revision: 57, ActiveID: "m1", Tabs: []environmentPage{{ID: "m1", URL: "https://example.org", Title: "共享"}}})
	r.open(Terminal)
	shells, preview := r.panels.shells(checkout{project: "p1"}), r.panels.browser.preview(checkout{project: "p1"})
	if tab := shells.current.Peek(); tab == nil || tab.TerminalID != "old" || preview.serverID.Peek() != "web" || g.managedTab("m1") == nil {
		t.Fatal("没有接上重启前的内容")
	}

	started = true
	r.panels.Restarted()
	r.settle()
	if len(r.told) != 1 || !strings.Contains(r.told[0], "终端、预览服务、共享网页") {
		t.Fatalf("应说明丢了什么：%q", r.told)
	}
	if tab := shells.current.Peek(); tab == nil || tab.TerminalID != "new" || !strings.Contains(tab.term.Text(), "新的终端") {
		t.Fatal("正在看的终端面板应连上新进程的终端")
	}
	if preview.serverID.Peek() != "" || preview.running() || len(preview.opened) != 0 {
		t.Fatal("预览服务仍显示为运行中")
	}
	if g.managedTab("m1") != nil || slices.ContainsFunc(g.tabs.Peek(), func(tab *webTab) bool { return tab.managed != nil }) {
		t.Fatal("旧的共享标签还在")
	}
	// 新进程从 1 开始编号。
	r.emitBrowser(browserSnapshot{ProjectID: "p1", Revision: 1, ActiveID: "m9", Tabs: []environmentPage{{ID: "m9", URL: "https://example.com", Title: "重新打开"}}})
	if g.managedTab("m9") == nil {
		t.Fatal("新进程的标签没有显示")
	}
	// 没有丢东西时不打扰。
	r.told = nil
	r.panels.Close()
	r.emitBrowser(browserSnapshot{ProjectID: "p1", Revision: 2})
	shells.drop()
	r.panels.Restarted()
	r.settle()
	if len(r.told) != 0 {
		t.Fatalf("没有丢东西却提示了：%q", r.told)
	}
	r.clean()
}

// 共享标签的下载由后台进程执行，进度和本地标签一样提示。
func TestBrowserDownloadNotices(t *testing.T) {
	r := newRig(t, 1240, 820)
	report := func(state string) {
		body, _ := json.Marshal(map[string]string{"path": "/Users/me/Downloads/报告.pdf", "state": state})
		r.client.Emit("browserDownload", body)
		r.settle()
	}
	report("started")
	report("completed")
	report("failed")
	if !slices.Equal(r.told, []string{"正在下载“报告.pdf”…"}) || !slices.Equal(r.saved, []string{"已下载“报告.pdf” /Users/me/Downloads/报告.pdf"}) || len(r.failed) != 1 {
		t.Fatalf("%q %q %q", r.told, r.saved, r.failed)
	}
}

func TestSharedTabToolbar(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.open(Browser)
	state := browserSnapshot{ProjectID: "p1", Revision: 1, ActiveID: "a", Tabs: []environmentPage{{ID: "a", URL: "https://example.org/", Title: "示例", EnvironmentID: "work", EnvironmentName: "工作"}}}
	r.emitBrowser(state)
	r.want("示例 · 工作")
	last := func(kind string) {
		t.Helper()
		calls := r.backend.named("browserAction")
		if len(calls) == 0 || calls[len(calls)-1].Args[1].(map[string]any)["type"] != kind {
			t.Fatalf("没有执行 %s", kind)
		}
	}
	r.click("重新加载网页")
	last("reload")
	r.click("在系统浏览器中打开")
	if !slices.Equal(r.opened, []string{"https://example.org/"}) {
		t.Fatal(r.opened)
	}

	// 输入网址途中网页开始加载，写了一半的内容和焦点都要留着。
	r.focus("浏览器地址")
	r.KeyPress(ui.Cmd, ui.KeyA)
	r.Type("example.com")
	state.Revision, state.Tabs[0].Loading, state.Tabs[0].Title = 2, true, "加载中"
	r.emitBrowser(state)
	if !r.Focused("浏览器地址") || r.panels.browser.group("p1").current.Peek().address.Peek() != "example.com" {
		t.Fatal("网页状态变化打断了地址输入")
	}
	r.want("网页加载中")
	r.click("停止加载")
	last("stop")

	// ⌘L 只在焦点位于浏览器面板时转到地址栏。
	r.focus("检查元素")
	if !r.panels.FocusAddress() || !r.Focused("浏览器地址") {
		t.Fatal("没有转到地址栏")
	}
	r.panels.Show(Files)
	r.settle()
	if r.panels.FocusAddress() {
		t.Fatal("浏览器不在前台时不应处理")
	}
	r.clean()
}

// 设置里可能刚增删过环境，每次展开都要重读；读取失败要说明并能重试。
func TestBrowserEnvironmentsReload(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.backend.results["browserEnvironments"] = errTest
	r.open(Browser)
	r.click("选择浏览器环境")
	r.want("读取浏览器环境失败", "示例错误")
	r.backend.results["browserEnvironments"] = []browserEnvironment{{ID: "work", Name: "Work"}}
	r.click("重试")
	r.want("使用环境 Work")
	r.click("选择浏览器环境")
	r.backend.results["browserEnvironments"] = []browserEnvironment{{ID: "work", Name: "Work"}, {ID: "home", Name: "Home"}}
	r.click("选择浏览器环境")
	r.want("使用环境 Home")
	r.clean()
}

// 提交说明写到一半去看别的会话或项目，回来时说明和勾选都要还在；离开期间到达的结果照常生效。
func TestCommitDraftSurvivesSwitching(t *testing.T) {
	r := newRig(t, 1440, 900)
	files := []gitFile{{Path: "a.go", Status: " M"}, {Path: "b.go", Status: " M"}}
	r.backend.results["projectGitStatus"] = answer(func(args []any) (any, error) {
		if args[0] == "p2" {
			return gitStatus{Branch: "dev"}, nil
		}
		return gitStatus{Branch: "main", Revision: "r", Files: files}, nil
	})
	r.backend.holdOp("commitProjectFiles")
	r.open(Commit)
	r.click("选择 a.go")
	r.focus("提交说明")
	r.Type("写到一半")
	r.settle()
	r.session.Set(desk.SessionRef{ProjectID: "p1", SessionID: "s2"})
	r.settle()
	r.open(Commit)
	r.want("提交 1 个文件")
	if message := r.panels.scope.Peek().commit.message; message.Peek() != "写到一半" || r.panels.gitCount.Peek() != 2 {
		t.Fatalf("说明 %q，变更数 %d", message.Peek(), r.panels.gitCount.Peek())
	}

	r.click("提交 1 个文件")
	r.project.Set(desk.Project{ID: "p2", Name: "other"})
	r.settle()
	r.open(Commit)
	files = files[1:]
	r.count("commitProjectFiles", 1).reply <- response{value: gitStatus{Branch: "main", Revision: "r2", Files: files}}
	r.settle()
	r.want("当前分支 dev")
	if r.panels.gitCount.Peek() != 0 {
		t.Fatal("另一个项目的提交结果改了这个项目的变更数")
	}
	r.project.Set(desk.Project{ID: "p1", Name: "demo"})
	r.settle()
	r.open(Commit)
	r.want("当前分支 main", "变更（1）", "b.go")
	r.wantNo("a.go")
	if message := r.panels.scope.Peek().commit.message.Peek(); message != "" {
		t.Fatalf("已经提交的说明还留着：%q", message)
	}
	r.clean()
}

// 任务刚改过正在看的文件，再点一次就读到新内容；期间一直显示旧内容，不闪回“正在读取”。
func TestSameFileRereads(t *testing.T) {
	r := newRig(t, 1240, 820)
	r.panels.SetWidth(670)
	r.backend.results["listWorkspaceDirectory"] = directory{Entries: []fileEntry{{"src", "src", "directory"}, {"a.txt", "a.txt", "file"}}}
	r.backend.results["readWorkspaceFile"] = preview{Path: "a.txt", Content: "第一版"}
	r.open(Files)
	r.click("a.txt")
	r.want("第一版")
	shown := r.panels.scope.Peek().files.selected.Peek()
	r.click("a.txt")
	r.count("readWorkspaceFile", 2)
	if r.panels.scope.Peek().files.selected.Peek() != shown {
		t.Fatal("内容没变却重建了页面，滚动位置会丢")
	}
	r.backend.holdOp("readWorkspaceFile")
	r.backend.holdOp("listWorkspaceDirectory")
	r.click("刷新文件")
	r.want("第一版", "src")
	r.wantNo("正在读取")
	r.count("readWorkspaceFile", 3).reply <- response{value: preview{Path: "a.txt", Content: "第二版"}}
	r.count("listWorkspaceDirectory", 2).reply <- response{value: directory{Entries: []fileEntry{{"b.txt", "b.txt", "file"}}}}
	r.settle()
	r.want("第二版", "b.txt")
	r.clean()
}
