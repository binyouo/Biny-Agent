package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/bridge"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
	"github.com/egoist/mygo/ui"
)

type chatFixture struct {
	Task                                              json.RawMessage
	Name                                              string
	Activity                                          bool
	DateDetail                                        json.RawMessage
	Reference                                         *panels.Reference
	Rows                                              []json.RawMessage
	Detail                                            json.RawMessage
	Width, Height, Font, SidebarWidth, FilePanelWidth float32
	Theme, Family, User, Assistant                    string
	Project                                           desk.Project
	Session                                           desk.Session
	Model                                             desk.Model
}

func loadFixture(t *testing.T) chatFixture {
	t.Helper()
	path := os.Getenv("BINY_MYGO_FIXTURE")
	if path == "" {
		path = "../../../../tests/fixtures/mygo-ui/chat.json"
	}
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var f chatFixture
	if err = json.Unmarshal(body, &f); err != nil {
		t.Fatal(err)
	}
	if f.Session.ProjectID != f.Project.ID || f.Session.ID == "" || f.Project.ID == "" || f.Width <= 0 || f.Height <= 0 {
		t.Fatal("invalid chat fixture")
	}
	return f
}

func (f chatFixture) mount(t *testing.T) *rig {
	t.Helper()
	size, family := kit.FontSize.Peek(), kit.FontFamily.Peek()
	t.Cleanup(func() { kit.FontSize.Set(size); kit.FontFamily.Set(family) })
	r := newRig(t, f.Width, f.Height)
	if len(f.Task) > 0 {
		r.backend.set("task.read", params{"revision": "1", "view": f.Task})
	}
	r.store.platform.Speak = func(string, func()) func() { return func() {} }
	w := desk.Workspace{Project: f.Project, Sessions: []desk.Session{f.Session}, PermissionMode: "ask", PickerModels: []desk.Model{f.Model}, SelectedModel: &desk.ModelSelection{Alias: f.Model.Alias, Provider: f.Model.Provider, Label: f.Model.DisplayName, Thinking: "high"}}
	r.backend.set("bootstrap", Bootstrap{Bootstrap: desk.Bootstrap{Appearance: desk.Appearance{Theme: f.Theme, Font: desk.FontPreference{Size: f.Font, Family: f.Family}}, Projects: []desk.Project{f.Project}, SidebarSessions: w.Sessions, ActiveProjectID: f.Project.ID, SelectedSessionID: f.Session.ID, Workspace: &w, SidebarWidth: f.SidebarWidth, FilePanelWidth: f.FilePanelWidth}})
	if f.Name == "math" {
		r.backend.holdOp("render.diagram")
	}
	r.store.OnPhase(bridge.Ready, nil)
	r.settle()
	r.until("聊天夹具加载", func() bool { return r.store.project.Peek() == f.Project.ID })
	var rows any = f.Rows
	if len(f.Rows) == 0 {
		rows = []RowData{
			{Key: "m1/user", Kind: "user", Turn: "m1", MessageID: "m1", Text: f.User},
			{Key: "m1/t0", Kind: "assistant", Turn: "m1", MessageID: "m2", Text: f.Assistant, Done: true},
			{Key: "m1/footer", Kind: "actions", Turn: "m1", MessageID: "m2", Time: f.Session.UpdatedAt},
		}
	}
	r.event(params{"type": "timeline", "projectId": f.Project.ID, "sessionId": f.Session.ID, "view": 1, "seq": 1, "reset": true, "rows": rows})
	r.event(params{"type": "session", "projectId": f.Project.ID, "sessionId": f.Session.ID, "view": 1, "title": f.Session.Title, "permissionMode": "ask"})
	r.settle()
	r.Advance(time.Second)
	if len(r.store.rows.Peek()) != max(3, len(f.Rows)) || kit.FontSize.Peek() != f.Font || r.store.theme.Peek() != f.Theme {
		t.Fatalf("fixture did not reach the requested view: rows=%d font=%v theme=%s", len(r.store.rows.Peek()), kit.FontSize.Peek(), r.store.theme.Peek())
	}
	return r
}

func (f chatFixture) bounds(t *testing.T, r *rig, label string) ui.Rect {
	t.Helper()
	a, ok := r.AccessNamed(label)
	if group, found := r.AccessByRole(ui.RoleGroup, label); found {
		a, ok = group, true
	}
	b := a.Bounds
	if !ok || a.Offscreen || b.W < 1 || b.H < 1 || b.X < -0.5 || b.Y < -0.5 || b.X+b.W > f.Width+0.5 || b.Y+b.H > f.Height+0.5 {
		t.Fatalf("%s invalid bounds %+v, present=%t, offscreen=%t", label, b, ok, a.Offscreen)
	}
	return b
}

func TestChatFixture(t *testing.T) {
	f := loadFixture(t)
	r := f.mount(t)
	if f.Name == "math" {
		r.until("公式排版请求", func() bool { return len(r.backend.named("render.diagram")) > 0 })
		req := r.backend.named("render.diagram")[0].Params
		if req["language"] != "math" || len(req["formulas"].([]any)) != 2 {
			t.Fatalf("公式缺失 %+v", req)
		}
		body, err := json.Marshal(req)
		if err != nil {
			t.Fatal(err)
		}
		runtime := os.Getenv("BINY_MYGO_TEST_RUNTIME")
		cmd := exec.Command(filepath.Join(runtime, "bin/node"), "--input-type=module", "-e", `
			import {renderDiagram} from "./dist/desktop/bridge/diagram.js";
			import {readFileSync} from "node:fs";
			process.stdout.write(JSON.stringify(await renderDiagram(JSON.parse(readFileSync(0,"utf8")))));
		`)
		cmd.Dir = runtime
		cmd.Stdin = bytes.NewReader(body)
		cmd.Stderr = os.Stderr
		raw, err := cmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		var result mathResult
		if err = json.Unmarshal(raw, &result); err != nil || len(result.Formulas) != 2 {
			t.Fatalf("公式数据错误 %v", err)
		}
		for _, v := range result.Formulas {
			if v == nil || v.Width < 10 || v.Height < 5 || dataImage(v.Image) == nil {
				t.Fatal("无效公式图像")
			}
		}
		r.answer("render.diagram", 0, result, nil)
		r.Advance(time.Second)
		r.settle()
		if len(r.backend.named("render.diagram")) != 1 {
			t.Fatal("重复请求排版")
		}
	}
	bubble, ok := r.Find(f.User)
	if !ok {
		t.Fatal("missing user bubble")
	}
	boxes := map[string]any{"user": bubble, "answer": f.bounds(t, r, "回复正文")}
	if f.Name == "chat" {
		boxes["table"] = f.bounds(t, r, "消息表格")
	}
	if f.Name == "math" {
		// 行内公式排在「行内公式 」之后，块级公式独占一行，分别给出范围供截图核对笔画。
		answer := boxes["answer"].(ui.Rect)
		for _, node := range r.AccessAll() {
			if block := node.Bounds; strings.HasPrefix(node.Name, "公式 ") {
				lead := 4.5 * kit.ProseSize(f.Font)
				boxes["formulas"] = []ui.Rect{{X: answer.X + lead, Y: answer.Y, W: answer.W - lead, H: block.Y - answer.Y}, block}
			}
		}
	}
	if f.Name == "agent" || f.Name == "agentFailure" {
		r.until("子代理执行记录", func() bool { return r.has("demo-1") })
		status := "已完成"
		if f.Name == "agentFailure" {
			status = "失败"
			r.want("未能读取请求记录。")
			r.wantNo("本地记录")
		}
		for _, label := range []string{"检查请求记录", "文档助手", status, "请求编号"} {
			r.want(label)
		}
		r.wantNo("执行时间线")
		boxes["card"] = f.bounds(t, r, "子代理执行记录")
		boxes["header"] = f.bounds(t, r, "检查请求记录 · "+status)
		boxes["scroll"] = f.bounds(t, r, "子代理执行正文")
	}
	if f.Activity {
		boxes["activity"] = f.bounds(t, r, "思考与工具调用")
		row := r.store.rows.Peek()[1].data.Peek()
		title := row.Title
		boxes["title"] = title
		if detail := row.Header.Detail; detail != "" {
			if row.Header.Live || row.Header.Waiting || isThinkingOnly(row) {
				r.want(detail)
				boxes["title"] = title + " " + detail
			} else {
				r.wantNo(detail)
			}
		}
		text, ok := r.Find(title)
		if !ok {
			t.Fatal("missing activity title")
		}
		boxes["titleStart"] = map[string]float32{"X": text.X}
		r.wantNo("执行时间线")
	}
	for _, label := range []string{"主导航", "任务输入", "发送消息", "设置", "添加附件"} {
		boxes[label] = f.bounds(t, r, label)
	}
	if dir := os.Getenv("BINY_MYGO_SHOTS"); dir != "" {
		r.shot("mygo")
		if f.Name == "agentFailure" {
			r.click("父子代理消息 · 1")
			r.want("本地记录")
			r.wantNo("**本地记录**")
			r.Advance(time.Second)
			boxes["expandedCard"] = f.bounds(t, r, "子代理执行记录")
			boxes["expandedAnswer"] = f.bounds(t, r, "回复正文")
			r.shot("mygo-expanded")
		}
		if f.Name == "reply" {
			label := "回复自「" + f.User + "」"
			action, found := r.AccessByRole(ui.RoleButton, label)
			if !found || action.Offscreen || action.Disabled || action.Bounds.W <= 0 || action.Bounds.X+action.Bounds.W > f.Width {
				t.Fatal("缺少回复原文按钮")
			}
			button := action.Bounds
			boxes["reply"] = map[string]float32{"X": button.X, "Y": button.Y, "H": button.H}
			boxes["notice"] = f.bounds(t, r, "消息来源")
			conclusion, ok := r.Find("后台核对完毕。")
			if !ok {
				t.Fatal("结论缺失")
			}
			boxes["conclusion"] = conclusion
			r.click(label)
			r.Advance(time.Second)
			if r.store.referenceTarget.Peek().message != "m1" {
				t.Fatal("未定位原问题")
			}
		}
		if ref := f.Reference; ref != nil {
			r.wantNo(ref.URI)
			// 引用显示出来时核对一次是否还在，点击时再读一次最新内容。
			wantResolves := 2
			r.backend.set("referenceResolve", *ref)
			if f.Name == "date" {
				r.backend.set("referenceDateDetail", f.DateDetail)
			}
			link, ok := r.Find(ref.Label)
			if !ok {
				if f.Name != "date" {
					t.Fatalf("缺少引用链接 %q", ref.Label)
				}
				r.want("查看 今天 的对话。")
				link = boxes["answer"].(ui.Rect)
				link.X += 2.25 * f.Font
			}
			r.ClickAt(ui.Point{X: link.X + f.Font, Y: link.Y + link.H/2})
			r.settle()
			if f.Name == "date" {
				r.Advance(time.Second)
				r.settle()
				for _, label := range []string{"日期详情", "Asia/Shanghai", "工作事实", "索引会话 s1 的原文", "一次性任务", "运行记录", "读取本机日历"} {
					r.want(label)
				}
				if len(r.backend.named("referenceDateCalendar")) != 0 {
					t.Fatal("日期弹窗不应自动读取日历")
				}
				dialog, ok := r.AccessByRole(ui.RoleDialog, "日期详情")
				if !ok {
					t.Fatal("没有日期弹窗")
				}
				boxes["date"] = dialog.Bounds
				r.shot("mygo-expanded")
			} else if f.Name == "source" {
				wantResolves++
				r.Advance(time.Second)
				if r.store.referenceTarget.Peek().message != ref.MessageID {
					t.Fatal("未定位原文")
				}
				r.ClickAt(ui.Point{X: link.X + f.Font, Y: link.Y + link.H/2})
				r.settle()
				r.Advance(1600 * time.Millisecond)
				if r.store.referenceTarget.Peek().message != ref.MessageID {
					t.Fatal("重复定位未刷新高亮")
				}
			} else {
				r.want(ref.Content)
			}
			if _, raw := r.Find(ref.Kind); raw {
				t.Fatalf("引用类型未翻译 %q", ref.Kind)
			}
			if calls := r.backend.named("referenceResolve"); len(calls) != wantResolves || calls[0].Args[0] != ref.ProjectID || calls[0].Args[1] != ref.URI {
				t.Fatalf("引用解析错误 %v", calls)
			}
			r.shot("mygo-reference")
		}
		if f.Name == "thinking" {
			activity := boxes["activity"].(ui.Rect)
			r.MoveTo(ui.Point{X: activity.X + activity.W/2, Y: activity.Y + activity.H/2})
			r.settle()
			r.shot("mygo-hover")
			buttons := f.bounds(t, r, "回复工具栏")
			// 操作栏末尾还有发送时间，宽度随文字变化，只量五个按钮。
			const pitch = msgToolSize + 3
			boxes["toolbar"] = ui.Rect{X: buttons.X, Y: buttons.Y, W: 4*pitch + msgToolSize, H: msgToolSize}
			// 对话列宽按字数算，位置带小数，累加后允许半个像素以内的误差。
			left := buttons.X
			for _, label := range []string{"添加回应", "复制回复", "朗读回复", "重新生成", "回复操作"} {
				found := false
				for _, node := range r.AccessAll() {
					b := node.Bounds
					if node.Name == label && !node.Offscreen && math.Abs(float64(b.X-left)) < 0.5 && b.Y == buttons.Y && math.Abs(float64(b.W-msgToolSize)) < 0.5 && b.H == msgToolSize {
						found = true
						break
					}
				}
				if !found {
					t.Fatalf("回复工具栏第 %.0f px 处缺少 %s", left, label)
				}
				left += pitch
			}
		}
		if len(f.Detail) > 0 {
			r.backend.set("item.detail", f.Detail)
			if f.Name == "script" || f.Name == "agent" {
				r.click("展开活动")
				items := r.store.rows.Peek()[1].data.Peek().Items
				if f.Name == "agent" {
					var view TaskView
					if err := json.Unmarshal(f.Task, &view); err != nil {
						t.Fatal(err)
					}
					items = view.Rows[0].Items
				}
				if len(items) != 1 || items[0].ID != "script" {
					t.Fatalf("子调用未收进脚本 %+v", items)
				}
				r.click(itemLabel(items[0]))
				r.wantNo("内部调用 Read")
				r.click("1 次工具调用")
				r.want("300ms")
				r.wantNo("package demo")
				r.click("内部调用 Read")
				for _, text := range []string{"demo.go", "package demo", "读取完成", "42", "ARGS", "RESULT"} {
					r.want(text)
				}
				r.Advance(time.Second)
				boxes["script"] = f.bounds(t, r, "脚本结果")
				boxes["calls"] = f.bounds(t, r, "内部工具调用")
			} else if f.Name == "thinking" {
				r.click("展开活动")
				r.want("先核对请求编号")
				r.wantNo("**检查会话记录**")
			} else {
				r.click("展开活动")
				r.want("检查会话记录")
				if f.Name == "mixed" {
					r.want("复查执行结果")
					r.want("echo attempt-2")
					if items := r.store.rows.Peek()[1].data.Peek().Items; len(items) != 4 || items[0].Type != "reasoning" || items[1].ID != "call-1" || items[2].Type != "reasoning" || items[3].ID != "call-2" {
						t.Fatal("缺少执行阶段")
					}
				}
				r.click("执行 echo attempt-1")
				r.want("命令输出")
				if _, ok := r.Find("attempt-1"); !ok {
					t.Fatal("命令正文缺失", r.Texts())
				}
			}
			wantCalls := 1
			if f.Name == "thinking" {
				wantCalls = 0
			}
			if calls := r.backend.named("item.detail"); len(calls) != wantCalls {
				t.Fatalf("详情请求次数 %d", len(calls))
			}
			// 展开和收起有过渡，等版面停稳再测量和截图。
			r.Advance(time.Second)
			outer, rail := f.bounds(t, r, "思考与工具调用"), f.bounds(t, r, "执行时间线")
			if rail.X < outer.X || rail.X+rail.W > outer.X+outer.W+0.5 {
				t.Fatal("执行时间线越界", outer, rail)
			}
			if f.Name == "agent" {
				calls := r.backend.named("item.detail")
				if calls[0].Params["task"] != "agent-task:s1:task-1" {
					t.Fatal("未定位子代理会话", calls[0].Params)
				}
			}
			boxes["rail"] = rail
			boxes["expandedAnswer"] = f.bounds(t, r, "回复正文")
			name := "思考正文"
			if f.Name == "tools" || f.Name == "mixed" {
				name = "命令正文"
			}
			if f.Name != "script" && f.Name != "agent" {
				boxes["detail"] = f.bounds(t, r, name)
			}
			r.shot("mygo-expanded")
		}
		if f.Name == "agent" || f.Name == "agentFailure" {
			status := "已完成"
			if f.Name == "agentFailure" {
				status = "失败"
			}
			r.click("检查请求记录 · " + status)
			r.Advance(time.Second)
			if _, found := r.AccessByRole(ui.RoleGroup, "子代理执行正文"); found {
				t.Fatal("收起后执行正文仍在")
			}
			r.wantNo("未能读取请求记录。")
			r.wantNo("package demo")
			boxes["collapsedCard"] = f.bounds(t, r, "子代理执行记录")
			boxes["collapsedAnswer"] = f.bounds(t, r, "回复正文")
			r.shot("mygo-collapsed")
		}
		data, err := json.Marshal(boxes)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, "mygo.json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestChatGeometry(t *testing.T) {
	for _, width := range []float32{800, 1180} {
		for _, theme := range []string{"light", "dark"} {
			for _, font := range []float32{10, 13, 32} {
				t.Run(fmt.Sprintf("%.0f/%s/%.0f", width, theme, font), func(t *testing.T) {
					f := loadFixture(t)
					f.Width, f.Height, f.Theme, f.Font = width, 600, theme, font
					r := f.mount(t)
					check := func(right float32) {
						side := f.bounds(t, r, "主导航")
						input, send, add := f.bounds(t, r, "任务输入"), f.bounds(t, r, "发送消息"), f.bounds(t, r, "添加附件")
						if input.X < side.X+side.W-0.5 || input.X+input.W > right+0.5 || send.X+send.W > right+0.5 || add.X+add.W > send.X || input.Y+input.H > send.Y+1 {
							t.Fatalf("overlap: sidebar=%v input=%v send=%v add=%v right=%v", side, input, send, add, right)
						}
						for _, label := range []string{"收起侧栏", "设置", "调整侧栏宽度"} {
							f.bounds(t, r, label)
						}
					}
					check(width)
					for _, view := range []panels.View{panels.Files, panels.Changes, panels.Commit, panels.Tools, panels.References, panels.Browser, panels.Terminal} {
						r.store.panels.Show(view)
						r.settle()
						r.Advance(time.Second)
						panel, ok := r.AccessByRole(ui.RoleComplementary, "工作区工具")
						if !ok || panel.Bounds.X+panel.Bounds.W > width+0.5 {
							t.Fatalf("%s: %v", view, panel.Bounds)
						}
						check(panel.Bounds.X)
						tabs := f.bounds(t, r, "工具切换")
						close := f.bounds(t, r, "收起工作区工具")
						if tabs.X < panel.Bounds.X || tabs.X+tabs.W > close.X {
							t.Fatal(tabs, close)
						}
						var seen []ui.Rect
						for _, a := range r.AccessAll() {
							if a.Role != ui.RoleTab || a.Bounds.Y > tabs.Y+tabs.H {
								continue
							}
							b := a.Bounds
							if b.W < 18 || b.H < 18 || b.X < tabs.X-0.5 || b.X+b.W > tabs.X+tabs.W+0.5 || b.Y < tabs.Y-0.5 || b.Y+b.H > tabs.Y+tabs.H+0.5 {
								t.Fatalf("%s tab %s clipped %v in %v", view, a.Name, b, tabs)
							}
							for _, p := range seen {
								if min(p.X+p.W, b.X+b.W) > max(p.X, b.X)+0.5 {
									t.Fatalf("overlapping tabs %v %v", b, p)
								}
							}
							seen = append(seen, b)
						}
						if len(seen) < 7 {
							t.Fatalf("%s missing tabs %v", view, seen)
						}
					}
				})
			}
		}
	}
}

func TestQueueIMEAndFailedUpdate(t *testing.T) {
	r := chatting(t, func(s *SessionState) {
		s.Busy, s.RunID = true, "run"
		s.Queued = []QueuedMessage{{MessageID: "q", Text: "queued"}}
	})
	r.backend.set("mutateQueuedMessage", errors.New("offline"))
	r.click("queued")
	r.Compose("ni", 2)
	r.Key(0, ui.KeyEnter)
	r.settle()
	if len(r.backend.named("mutateQueuedMessage")) != 0 {
		t.Fatal("IME submitted the edit")
	}
	r.Type("你好")
	r.Key(0, ui.KeyEnter)
	r.settle()
	a, ok := r.AccessNamed("编辑待发送消息")
	if !ok || len(r.backend.named("mutateQueuedMessage")) != 1 || a.Value == "" {
		t.Fatalf("lost failed edit %+v", a)
	}
}
