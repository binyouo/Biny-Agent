package panels

import (
	"errors"
	"strings"
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func TestPreviewStaticAndStop(t *testing.T) {
	r := newRig(t, 1440, 900)
	r.backend.results["projectPreviewAvailability"] = previewAvailability{Available: true, Kind: "static", Entry: "index.html", Entries: []string{"index.html"}}
	r.backend.results["projectPreviewStatus"] = previewStatus{Kind: "stopped"}
	r.backend.results["startProjectPreview"] = previewStart{Kind: "static", URL: "http://127.0.0.1:4173/"}
	r.backend.results["stopProjectPreview"] = struct{}{}
	r.open(Browser)
	r.want("运行预览")
	r.click("运行预览")
	r.want("停止预览", "静态预览已启动。")
	if args := r.count("startProjectPreview", 1).Args; len(args) != 2 || args[0] != "p1" {
		t.Fatal(args)
	}
	v := r.panels.browser.preview(checkout{project: "p1"})
	if v.staticURL.Peek() != "http://127.0.0.1:4173/" || !v.opened["http://127.0.0.1:4173/"] {
		t.Fatalf("预览状态不正确：%q %v", v.staticURL.Peek(), v.opened)
	}
	if tabs := r.panels.browser.group("p1").tabs.Peek(); len(tabs) != 2 {
		t.Fatalf("应在浏览器中打开预览标签，实际 %d 个标签", len(tabs))
	}
	r.click("停止预览")
	r.want("运行预览", "预览服务已停止。")
	r.count("stopProjectPreview", 1)
	r.clean()
}

func TestPreviewScriptAndHtmlEntry(t *testing.T) {
	r := newRig(t, 1440, 900)
	r.backend.results["projectPreviewAvailability"] = previewAvailability{Available: true, Command: "npm run dev"}
	started := false
	r.backend.results["startProjectPreview"] = answer(func(args []any) (any, error) {
		started = true
		return previewStart{Kind: "script", TerminalID: "t1", Command: "npm run dev"}, nil
	})
	r.backend.results["projectPreviewStatus"] = answer(func([]any) (any, error) {
		if !started {
			return previewStatus{Kind: "stopped"}, nil
		}
		return previewStatus{Kind: "script", TerminalID: "t1", URL: "http://localhost:5173/"}, nil
	})
	r.backend.results["stopProjectPreview"] = struct{}{}
	r.open(Browser)
	r.want("运行预览")
	r.click("运行预览")
	r.want("停止预览", "预览服务已启动。")
	v := r.panels.browser.preview(checkout{project: "p1"})
	if v.serverID.Peek() != "t1" || !v.opened["http://localhost:5173/"] {
		t.Fatalf("脚本预览状态不正确：%q %v", v.serverID.Peek(), v.opened)
	}
	r.click("停止预览")
	r.want("运行预览")

	other := newRig(t, 1440, 900)
	other.backend.results["projectPreviewAvailability"] = previewAvailability{Available: true, Kind: "static", Entry: "a.html", Entries: []string{"a.html", "b.html"}}
	other.backend.results["projectPreviewStatus"] = previewStatus{Kind: "stopped"}
	other.backend.results["startProjectPreview"] = previewStart{Kind: "static", URL: "http://127.0.0.1:4173/b.html"}
	other.open(Browser)
	other.click("运行预览")
	other.want("选择要预览的 HTML 页面")
	other.click("b.html")
	if args := other.count("startProjectPreview", 1).Args; len(args) != 2 || args[1] != "b.html" {
		t.Fatal(args)
	}
	other.want("停止预览")
	other.click("停止预览")
	other.want("运行预览")
	other.click("运行预览")
	if args := other.count("startProjectPreview", 2).Args; len(args) != 2 || args[1] != "b.html" {
		t.Fatal(args)
	}
	other.wantNo("选择要预览的 HTML 页面")
	other.clean()
}

func TestPreviewSwitchProjectsDuringRequests(t *testing.T) {
	r := newRig(t, 1440, 900)
	home := r.project.Peek()
	away := desk.Project{ID: "p2", Name: "other"}
	r.backend.hold["projectPreviewAvailability"] = true
	r.backend.hold["startProjectPreview"] = true
	r.backend.results["projectPreviewStatus"] = previewStatus{Kind: "stopped"}
	r.open(Browser)
	v := r.panels.browser.preview(checkout{project: "p1"})
	r.project.Set(away)
	r.settle()
	r.count("projectPreviewAvailability", 1).reply <- response{value: previewAvailability{Available: true, Command: "npm run dev"}}
	r.settle()
	r.project.Set(home)
	r.settle()
	r.open(Browser)
	if v.checking.Peek() || v.available.Peek() == nil {
		t.Fatal("切回项目后预览入口仍在检查")
	}
	r.click("运行预览")
	r.project.Set(away)
	r.settle()
	r.count("startProjectPreview", 1).reply <- response{value: previewStart{Kind: "static", URL: "http://localhost:4000/"}}
	r.settle()
	if v.busy.Peek() || len(v.opened) != 0 {
		t.Fatal("后台项目应结束等待，且不能抢占浏览器")
	}
	r.project.Set(home)
	r.settle()
	r.open(Browser)
	r.click("运行预览")
	r.count("startProjectPreview", 2)
}

func TestPreviewWaitsForEntryCheck(t *testing.T) {
	r := newRig(t, 1440, 900)
	r.backend.hold["projectPreviewAvailability"] = true
	r.backend.results["projectPreviewStatus"] = previewStatus{Kind: "stopped"}
	r.open(Browser)
	v := r.panels.browser.preview(checkout{project: "p1"})
	v.toggle("")
	r.settle()
	r.count("startProjectPreview", 0)
	r.count("projectPreviewAvailability", 1).reply <- response{value: previewAvailability{Available: true, Kind: "static", Entries: []string{"a.html", "b.html"}}}
	r.settle()
	r.click("运行预览")
	r.want("选择要预览的 HTML 页面")
}

func TestPreviewFailureCanBeHandedToTheAgent(t *testing.T) {
	r := newRig(t, 1440, 900)
	r.backend.results["projectPreviewAvailability"] = previewAvailability{Available: true, Command: "npm run dev"}
	r.backend.results["projectPreviewStatus"] = previewStatus{Kind: "stopped"}
	r.backend.results["startProjectPreview"] = errors.New("端口 5173 已被占用")
	draft := ""
	r.panels.Draft = func(text string) { draft = text }
	r.open(Browser)
	r.click("运行预览")
	r.click("让 Biny 修复")
	if !strings.Contains(draft, "端口 5173 已被占用") {
		t.Errorf("交给对话的内容是 %q", draft)
	}
}
