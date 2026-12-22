package app

import (
	"errors"
	"strings"
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func TestLaunchHandoffWaitsForBootstrap(t *testing.T) {
	r := newRig(t, 1100, 800)
	r.backend.set("session.handoff", params{"project": desk.Project{ID: "p9", Name: "终端项目", Path: "/work/terminal"}})
	r.store.Launch([]string{"--biny-workspace", "terminal", "--biny-session", "s9"}, "/work")
	r.settle()
	if calls := r.backend.named("session.handoff"); len(calls) != 0 {
		t.Fatal("后台就绪前不应打开会话")
	}
	r.ready(sessionOne)
	r.settle()
	calls := r.backend.named("session.handoff")
	if len(calls) != 1 || calls[0].Params["path"] != "/work/terminal" || calls[0].Params["sessionId"] != "s9" {
		t.Fatalf("交接参数不对：%#v", calls)
	}
	opened := r.backend.named("session.open")
	if len(opened) == 0 || opened[len(opened)-1].Params["projectId"] != "p9" || opened[len(opened)-1].Params["sessionId"] != "s9" {
		t.Fatalf("应打开交接的会话：%#v", opened)
	}

	// 应用已经打开时，第二个实例转来的参数立即处理；目录打不开要说明原因。
	r.backend.set("session.handoff", errors.New("目录不存在"))
	r.store.Launch([]string{"--biny-workspace", "/gone", "--biny-session", "s9"}, "/")
	r.settle()
	r.want("无法打开会话：目录不存在")
}

func TestLaunchLinks(t *testing.T) {
	r := newRig(t, 1100, 800)
	r.ready(sessionOne, sessionTwo)
	r.store.OpenURL("biny://session?s=s2")
	r.settle()
	opened := r.backend.named("session.open")
	if len(opened) == 0 || opened[len(opened)-1].Params["sessionId"] != "s2" {
		t.Fatalf("链接应打开对应会话：%#v", opened)
	}
	// 外部链接只能预填文字，不能直接发送。
	r.store.OpenURL("biny://compose?text=帮我看看")
	r.settle()
	if strings.TrimSpace(r.input()) != "帮我看看" || len(r.backend.named("send")) != 0 {
		t.Errorf("预填内容不对：%q", r.input())
	}
	// 缺少项目或项目 ID 不合法时忽略。
	before := len(r.backend.named("referenceResolve"))
	r.store.Launch([]string{"--biny-ref=biny://thread/s1", "--biny-project=../x"}, "/")
	r.settle()
	if len(r.backend.named("referenceResolve")) != before {
		t.Error("不合法的项目不应触发读取")
	}
	r.store.Launch([]string{"--biny-ref=biny://thread/s1", "--biny-project=p1"}, "/")
	r.settle()
	if calls := r.backend.named("referenceResolve"); len(calls) != before+1 || calls[before].Args[0] != "p1" || calls[before].Args[1] != "biny://thread/s1" {
		t.Fatalf("引用读取不对：%#v", calls)
	}
}
