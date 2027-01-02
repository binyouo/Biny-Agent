package app

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

var projectMainRef = desk.SessionRef{ProjectID: "p1", SessionID: "main"}

func workFixture(id, title, status string, extra params) params {
	at := time.Now().Add(-6 * time.Minute)
	item := params{"workId": "work-" + strings.Repeat(id, 8), "title": title, "mode": "isolated", "status": status, "sessionId": "w" + id,
		"requests": []params{{"text": "把" + title + "做了", "at": at}}, "createdAt": at, "updatedAt": at.Add(5 * time.Minute)}
	for key, value := range extra {
		item[key] = value
	}
	return item
}

func workRow(id, title string) map[string]any {
	return map[string]any{"key": "work-" + id, "kind": "work", "turn": "t1", "work": params{"workId": "work-" + strings.Repeat(id, 8), "title": title}}
}

// projectRig 停在项目对话里：一句话派出的几件事各一张卡片。项目叫「账本改版」，它的目录「示例项目」里还有两条会话。
func projectRig(t *testing.T, width, height float32) *rig {
	t.Helper()
	r := newRig(t, width, height)
	r.ready(sessionOne, sessionTwo)
	r.keepSessions()
	r.backend.set("projectMain", projectMainRef)
	r.setWork(
		workFixture("a", "登录按钮改成深蓝", "running", params{"progress": "正在跑登录页的测试", "branch": "biny/login-blue"}),
		workFixture("b", "导出文件名带上日期", "review", params{"branch": "biny/export-date", "result": "导出的文件名现在带日期，例如 `账本-2026-12-27.csv`。\n\n- 文件名带日期：做到了，中文和空格都试过。\n- 旧的导出链接不变：做到了。\n- 设置里可以关掉：没有做，你没说要不要。"}),
		workFixture("c", "查清楚为什么启动慢", "queued", params{"mode": "read", "sessionId": ""}),
		workFixture("d", "补上导入失败的提示", "waiting", params{"branch": "biny/import-error", "progress": "要推送代码或开 PR，先问你。"}),
		workFixture("e", "去掉没用的依赖", "done", params{"mergedAt": time.Now().Add(-2 * time.Hour), "result": "删掉了 3 个没用到的依赖。"}),
	)
	r.openWork()
	r.timeline("main", 1, 1, params{"reset": true, "rows": []any{
		map[string]any{"key": "u1", "kind": "user", "turn": "t1", "user": params{"text": "登录按钮改成深蓝，导出的文件名带上日期，再查一下为什么启动这么慢", "messageId": "m1"}},
		workRow("a", "登录按钮改成深蓝"), workRow("b", "导出文件名带上日期"), workRow("c", "查清楚为什么启动慢"),
		map[string]any{"key": "a1", "kind": "assistant", "turn": "t1", "text": "三件事分开做，启动慢那件排在后面。", "done": true},
	}})
	r.state("main", func(state *SessionState) { state.Title = "示例项目" })
	r.Advance(time.Second)
	r.settle()
	return r
}

// clickSide 点侧栏里的按钮；首页的项目选择按钮和项目同名。
func (r *rig) clickSide(name string) {
	r.t.Helper()
	for _, info := range r.AccessAll() {
		if info.Name == name && info.Role == ui.RoleButton && info.Bounds.X < r.store.side.layout.width.Peek() {
			r.ClickAt(info.Bounds.Center())
			r.settle()
			return
		}
	}
	r.t.Fatalf("侧栏里没有「%s」", name)
}

// unfoldWork 在侧栏里展开项目，列出没了结的事。
func (r *rig) unfoldWork() {
	r.t.Helper()
	if !r.store.side.openWorks.PeekHas("p1") {
		open := r.store.side.openWork("p1")
		needs := r.store.work.overview.Peek()["p1"].Attention
		label := fmt.Sprintf("展开项目里的事，%d 件", len(open))
		if needs > 0 {
			label += fmt.Sprintf("，%d 件等你", needs)
		}
		r.clickSide(label)
	}
	r.Advance(time.Second)
}

// listed 表示侧栏里看得到这条会话，收起的不算。
func (r *rig) listed(title string) bool {
	info, ok := r.AccessByRole(ui.RoleButton, title)
	return ok && !info.Offscreen
}

// keepSessions 让目录刷新返回启动时的会话。
func (r *rig) keepSessions() {
	r.backend.set("listSessionTreePage", desk.SessionPage{ProjectID: "p1", Revision: "2", Sessions: r.store.catalog.sessions.Peek()})
}

// openWork 读到项目后从侧栏点开它。
func (r *rig) openWork() {
	r.t.Helper()
	r.store.work.refresh()
	r.settle()
	r.clickSide("账本改版")
}

func (r *rig) setWork(items ...params) {
	working, attention, line := 0, 0, ""
	var needs, open []params
	for _, item := range items {
		brief := params{"workId": item["workId"], "title": item["title"], "status": item["status"]}
		switch item["status"] {
		case "queued", "running":
			open = append(open, brief)
			working++
			line = firstOf(line, "在做："+item["title"].(string))
		case "waiting", "review", "failed", "interrupted":
			needs = append(needs, brief)
			attention++
			line = "等你：" + item["title"].(string)
		}
	}
	r.backend.set("projectWork", params{"mainSessionId": "main", "items": items})
	r.backend.set("projectWorkOverview", []params{{"projectId": "p1", "name": "账本改版", "pinned": true, "mainSessionId": "main", "working": working, "attention": attention, "line": line, "open": append(needs, open...)}})
}

// 项目和它的目录是同一个编号：点项目只打开对话，点目录里的会话才展开目录。
func TestOpeningProjectKeepsDirectoryClosed(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.backend.set("projectMain", projectMainRef)
	r.setWork(workFixture("a", "登录按钮改成深蓝", "running", nil))
	r.ready(sessionOne, sessionTwo)
	r.keepSessions()
	side := r.store.side
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s1"})
	r.timeline("s1", 1, 1, params{"reset": true, "rows": []any{}})
	r.store.work.refresh()
	r.settle()
	if !side.openProjects.PeekHas("p1") {
		t.Fatal("看目录里的会话时应当展开目录")
	}
	side.openProjects.Delete("p1")
	r.openWork()
	if side.openProjects.PeekHas("p1") {
		t.Fatal("点项目时不应展开它的目录")
	}
	r.timeline("main", 1, 1, params{"reset": true, "rows": []any{}})
	r.store.work.refresh()
	r.settle()
	if r.store.session.Peek() != "main" || side.openProjects.PeekHas("p1") {
		t.Fatalf("项目对话打开后不应展开目录：会话=%q", r.store.session.Peek())
	}
	r.store.OpenSession(desk.SessionRef{ProjectID: "p1", SessionID: "s2"})
	r.settle()
	if !side.openProjects.PeekHas("p1") {
		t.Fatal("从项目回到目录里的会话时应当展开目录")
	}
}

// 启动时停在项目对话里：读到项目之前它还像一条普通会话，这时也不展开目录。
func TestRestoredProjectKeepsDirectoryClosed(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.ready(sessionOne, desk.Session{ID: "main", Title: "项目对话", Status: "completed"})
	side := r.store.side
	side.openProjects.Delete("p1")
	r.store.work.known.Set(false)
	r.store.work.overview.Set(map[string]projectSummary{})
	r.store.session.Set("main")
	r.Advance(time.Second)
	if side.openProjects.PeekHas("p1") {
		t.Fatal("读到项目之前不应展开目录")
	}
	r.setWork()
	r.store.work.refresh()
	r.settle()
	if side.openProjects.PeekHas("p1") {
		t.Fatal("恢复项目对话时不应展开目录")
	}
}

func TestProjectConversation(t *testing.T) {
	r := projectRig(t, 1480, 920)
	if calls := r.backend.named("session.open"); len(calls) != 1 || calls[0].Params["sessionId"] != "main" || calls[0].Params["paged"] != true {
		t.Fatalf("没有打开项目对话 %+v", calls)
	}
	r.want("登录按钮改成深蓝，在做", "正在跑登录页的测试", "导出文件名带上日期，等你看", "项目里的事：4 件事 · 1 件在做 · 1 件排队 · 2 件等你", "已置顶", "目录")
	// 右侧一栏平时收着，侧栏里的项目也只占一行。
	r.wantNo("关闭项目里的事")
	r.shot("project-main")
	// 目录照常展开、照常新建会话。
	r.store.side.openProjects.Add("p1")
	r.settle()
	r.Advance(time.Second)
	if !r.listed("会话一") || !r.listed("会话二") || !r.listed("新建任务 示例项目") {
		t.Fatal("目录里应当找得到每一条会话和新建按钮")
	}
	r.shot("project-directory")
	r.store.side.openProjects.Delete("p1")
	r.settle()
	r.Advance(time.Second)

	// 点开卡片在右侧看经过和结果，对话还在。
	r.click("导出文件名带上日期，等你看")
	r.unfoldWork()
	r.want("结果", "你说的", "biny/export-date", "合并到项目", "没问题", "打开完整对话", "交给「导出文件名带上日期」", "三件事分开做")
	// 右侧和侧栏里写着正在做什么的文字，隐私截图时一并遮住。
	if marks := len(r.store.capture.marks.titles); marks != 7 {
		t.Fatalf("应当遮住侧栏上面两件、项目下面四件和详情的标题，实际 %d 处", marks)
	}
	r.shot("project-detail")

	// 这时说的话直接交给那件事，不经过项目对话。
	r.typeMessage("把开关也加上")
	r.click("发送消息")
	if sent := r.backend.named("projectWorkMessage"); len(sent) != 1 || sent[0].Args[1] != "work-bbbbbbbb" || sent[0].Args[2] != "把开关也加上" {
		t.Fatalf("没有交给选中的那件事 %+v", sent)
	}
	if len(r.backend.named("send")) != 0 {
		t.Fatal("同一句话又发进了项目对话")
	}
	r.click("合并到项目")
	if calls := r.backend.named("projectWorkAct"); len(calls) != 1 || calls[0].Args[1] != "work-bbbbbbbb" || calls[0].Args[2] != "merge" {
		t.Fatalf("合并的不是这件事 %+v", calls)
	}
	r.click("改由 Biny 安排")
	r.wantNo("交给「")
	r.typeMessage("再加一个深色模式")
	r.click("发送消息")
	if sent := r.backend.named("send"); len(sent) != 1 || sent[0].Params["sessionId"] != "main" {
		t.Fatalf("取消选中后应当回到项目对话 %+v", sent)
	}
}

func TestProjectWorkFailuresKeepWhatWasTyped(t *testing.T) {
	r := projectRig(t, 1480, 920)
	r.click("登录按钮改成深蓝，在做")
	r.backend.set("projectWorkMessage", errors.New("后台没有响应"))
	r.typeMessage("浅一点")
	r.click("发送消息")
	r.want("后台没有响应", "交给「登录按钮改成深蓝」")
	if got := r.store.currentComposer().draft.text.Peek(); got != "浅一点" {
		t.Fatalf("没有送出的话应当放回输入框：%q", got)
	}
	r.click("停下")
	r.setWork(workFixture("a", "登录按钮改成深蓝", "failed", params{"reason": "测试没有通过，改了两次还是不行。"}))
	r.store.OnEvent(DecodeEvent([]byte(`{"type":"sidebar","projectId":"p1"}`)))
	r.Advance(time.Second)
	r.settle()
	r.want("登录按钮改成深蓝，没做完", "测试没有通过，改了两次还是不行。", "接着做", "不用做了")
	r.shot("project-failed")
	r.backend.set("projectWorkMessage", nil)
	r.click("接着做")
	if sent := r.backend.named("projectWorkMessage"); len(sent) != 2 || sent[1].Args[2] != "接着做。" {
		t.Fatalf("没有接着做 %+v", sent)
	}
}

func TestProjectWorkSessionLeadsBackToTheConversation(t *testing.T) {
	r := projectRig(t, 1480, 920)
	r.unfoldWork()
	r.clickSide("补上导入失败的提示，等你定")
	r.click("去看看要同意什么")
	r.timeline("wd", 1, 1, params{"reset": true, "rows": demoRows()})
	r.settle()
	if here := r.store.here(); here.SessionID != "wd" {
		t.Fatalf("没有打开做这件事的对话：%v", here)
	}
	r.Advance(time.Second)
	r.want("由「账本改版」统筹")
	r.shot("project-work-session")
	r.click("由「账本改版」统筹")
	r.timeline("main", 2, 1, params{"reset": true, "rows": []any{workRow("a", "登录按钮改成深蓝")}})
	r.settle()
	if here := r.store.here(); here != projectMainRef {
		t.Fatalf("没有回到项目对话：%v", here)
	}
}

func TestProjectConversationStates(t *testing.T) {
	r := newRig(t, 1480, 920)
	r.ready()
	r.backend.set("projectMain", projectMainRef)
	r.setWork()
	r.openWork()
	r.timeline("main", 1, 1, params{"reset": true, "rows": []any{}})
	r.state("main", func(*SessionState) {})
	r.settle()
	r.want("每件一张卡片")
	r.shot("project-empty")

	narrow := projectRig(t, 900, 700)
	narrow.wantNo("等你 2")
	narrow.shot("project-narrow")
	narrow.click("登录按钮改成深蓝，在做")
	narrow.Advance(time.Second)
	narrow.want("你说的")
	narrow.shot("project-narrow-detail")
}

func TestProjectConversationDark(t *testing.T) {
	r := projectRig(t, 1480, 920)
	r.store.theme.Set("dark")
	r.click("导出文件名带上日期，等你看")
	r.Advance(time.Second)
	r.shot("project-dark")
}

// 说「刚才那个」时不再出一张卡片，只写明交给了哪件事，点它打开那件事。
func TestProjectFollowUpNamesItsWork(t *testing.T) {
	r := projectRig(t, 1480, 920)
	row := workRow("b", "导出文件名带上日期")
	row["key"] = "follow"
	row["work"].(params)["followUp"] = true
	r.timeline("main", 1, 2, map[string]any{"reset": true, "rows": []any{row}})
	r.want("交给「导出文件名带上日期」")
	r.click("交给「导出文件名带上日期」")
	r.Advance(time.Second)
	r.want("结果", "合并到项目")
}

// 没有手动新建过项目时，打开目录、启动和新建任务都不会带出项目对话。
func TestDirectoriesNeverBecomeProjects(t *testing.T) {
	r := newRig(t, 1000, 700)
	r.ready(sessionOne)
	r.keepSessions()
	r.backend.set("projectWorkOverview", []params{{"projectId": "p1"}})
	r.store.work.refresh()
	r.settle()
	r.wantNo("已置顶")
	r.click("新建任务")
	r.store.SelectProject("p1")
	r.settle()
	r.open("s1", 1, demoRows()...)
	r.store.leaveSession()
	r.settle()
	if calls := append(r.backend.named("projectMain"), r.backend.named("projectMainCreate")...); len(calls) != 0 {
		t.Fatalf("目录被当成了项目 %+v", calls)
	}
	if r.store.session.Peek() != "" {
		t.Fatal("应当停在新任务页")
	}
	r.shot("sidebar-no-project")
}

// 从顶部的「项目」新建：默认用目录名，建好就置顶并打开；之后可以改名、取消置顶和移除。
func TestCreateProject(t *testing.T) {
	r := newRig(t, 1000, 700)
	r.ready(sessionOne)
	r.keepSessions()
	r.backend.set("projectMainCreate", errors.New("磁盘写不进去"))
	r.click("新建项目")
	r.Advance(time.Second)
	r.shot("project-create")
	r.click("新建")
	r.want("磁盘写不进去")
	r.backend.set("projectMainCreate", projectMainRef)
	r.backend.set("projectMain", projectMainRef)
	r.setWork()
	r.click("新建")
	if calls := r.backend.named("projectMainCreate"); len(calls) != 2 || calls[1].Args[0] != "p1" || calls[1].Args[1] != "示例项目" {
		t.Fatalf("新建的参数不对 %+v", calls)
	}
	r.timeline("main", 1, 1, params{"reset": true, "rows": []any{}})
	r.settle()
	r.Advance(time.Second)
	if here := r.store.here(); here != projectMainRef {
		t.Fatalf("建好后没有打开：%v", here)
	}
	r.want("已置顶", "账本改版", "每件一张卡片")
	r.wantNo("起个名字")
	r.shot("project-created")

	// 已经有项目的目录不能再选。
	r.click("新建项目")
	r.Advance(time.Second)
	r.click("新建")
	if calls := r.backend.named("projectMainCreate"); len(calls) != 2 {
		t.Fatalf("同一个目录建了两个项目 %+v", calls)
	}
	// 换一个还不在列表里的文件夹：加进目录并选中，不离开现在的对话。
	other := testWorkspace()
	other.Project = desk.Project{ID: "p2", Name: "新文件夹", Path: "/work/新文件夹"}
	r.backend.set("openProject", other)
	r.click("选择文件夹…")
	if r.store.here() != projectMainRef {
		t.Fatalf("选文件夹时离开了现在的对话：%v", r.store.here())
	}
	r.backend.set("projectMainCreate", errors.New("先不建"))
	r.click("新建")
	if calls := r.backend.named("projectMainCreate"); len(calls) != 3 || calls[2].Args[0] != "p2" || calls[2].Args[1] != "新文件夹" {
		t.Fatalf("没有用刚选的文件夹 %+v", calls)
	}
	r.click("取消")
	r.Advance(time.Second)

	r.click("账本改版 项目操作")
	r.click("取消置顶项目")
	r.wantNo("已置顶")
	if r.listed("账本改版") == false {
		t.Fatal("取消置顶后项目应当还在侧栏")
	}
	r.click("账本改版 项目操作")
	r.backend.set("projectWorkOverview", []params{{"projectId": "p1"}})
	r.click("移除项目")
	if calls := r.backend.named("projectMainRemove"); len(calls) != 1 || r.store.here() != (desk.SessionRef{ProjectID: "p1"}) {
		t.Fatalf("移除后应当回到目录的新任务页 %+v %v", calls, r.store.here())
	}
	r.wantNo("账本改版")
}

func pullRequestItem(state string, note params) params {
	pr := params{"url": "https://github.com/acme/app/pull/7", "number": 7, "state": "open", "checks": state}
	if note != nil {
		pr["note"] = note
	}
	return workFixture("b", "导出文件名带上日期", "review", params{"key": exportNeed, "branch": "biny/export-date", "result": "改好了，PR 开好了。", "pr": pr})
}

// 它开的 PR：卡片写明检查到哪了，自己修检查时不用你管，有评论才停下来等你。
func TestProjectWorkFollowsItsPullRequest(t *testing.T) {
	r := projectRig(t, 1480, 920)
	var opened []string
	r.store.platform.OpenURL = func(url string) { opened = append(opened, url) }
	r.updateWork(pullRequestItem("pending", nil))
	r.want("PR #7 检查中", "打开 PR", "没问题")
	r.wantNo("合并到项目")
	r.shot("project-pr")
	r.click("打开 PR")
	if len(opened) != 1 || opened[0] != "https://github.com/acme/app/pull/7" {
		t.Fatalf("没有打开 PR：%q", opened)
	}

	fixing := pullRequestItem("failed", nil)
	fixing["status"], fixing["progress"], fixing["fixing"], fixing["key"] = "running", "看失败的日志", params{"status": "review"}, ""
	r.updateWork(fixing)
	r.want("导出文件名带上日期，在修检查", "看失败的日志")
	r.wantNo("PR #7 检查没过")

	comments := pullRequestItem("passed", params{"kind": "comments", "text": "lin 在 PR 上留了新评论：\nsrc/export.ts:12：文件名里的日期换成本地时区"})
	r.updateWork(comments)
	r.want("导出文件名带上日期，PR 有新评论", "让它处理", "先不管")
	r.shot("project-pr-comments")
	r.click("导出文件名带上日期，PR 有新评论")
	r.Advance(time.Second)
	r.want("打开 PR #7，检查通过")
	r.shot("project-pr-detail")
	r.click("让它处理")
	if calls := r.backend.named("projectWorkAct"); len(calls) != 1 || calls[0].Args[2] != "handle" {
		t.Fatalf("没有交给它处理 %+v", calls)
	}

	merged := pullRequestItem("passed", nil)
	merged["status"], merged["mergedAt"] = "done", time.Now()
	merged["pr"].(params)["state"] = "merged"
	r.updateWork(merged)
	r.want("导出文件名带上日期，已合并")
	r.wantNo("合并到项目")
}

// 接力：做完一件后项目对话自己接着安排，卡片写明做完以后要做什么、交过去了哪些文件。
func TestProjectWorkFollowsThrough(t *testing.T) {
	r := projectRig(t, 1480, 920)
	at := time.Now().Add(-3 * time.Minute)
	check := workFixture("a", "查清楚为什么启动慢", "done", params{"mode": "read", "result": "启动时读了三遍配置。"})
	fix := workFixture("b", "启动时只读一遍配置", "running", params{"progress": "改读取配置的地方", "then": "把启动时间写进说明",
		"requests": []params{{"text": "先查为什么启动慢，查完就修，最后把启动时间写进说明", "at": at, "files": []string{"trace.png", "启动日志.txt"}}}})
	r.setWork(fix, check)
	r.store.OnEvent(DecodeEvent([]byte(`{"type":"sidebar","projectId":"p1"}`)))
	r.timeline("main", 2, 1, params{"reset": true, "rows": []any{
		map[string]any{"key": "u1", "kind": "user", "turn": "t1", "user": params{"text": "先查为什么启动慢，查完就修，最后把启动时间写进说明", "messageId": "m1"}},
		workRow("a", "查清楚为什么启动慢"),
		map[string]any{"key": "a1", "kind": "assistant", "turn": "t1", "text": "先查，查完接着修。", "done": true},
		map[string]any{"key": "l1", "kind": "label", "turn": "t2", "text": "上一步做完了，接着安排", "time": at, "source": "check"},
		workRow("b", "启动时只读一遍配置"),
		map[string]any{"key": "a2", "kind": "assistant", "turn": "t2", "text": "原因是重复读配置，已经在修。", "done": true},
	}})
	r.Advance(time.Second)
	r.settle()
	r.want("上一步做完了，接着安排", "原因是重复读配置，已经在修。")
	r.click("启动时只读一遍配置，在做")
	r.Advance(time.Second)
	r.want("做完以后", "把启动时间写进说明", "附件：trace.png、启动日志.txt")
	r.shot("project-relay")
	r.click("查清楚为什么启动慢，做完了")
	r.Advance(time.Second)
	r.wantNo("做完以后")
}
