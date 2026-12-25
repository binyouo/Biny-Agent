package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

const diagramFixture = "flowchart LR\n A[输入] --> B[输出]"
const diagramMarkdown = "```mermaid\n"+diagramFixture+"\n```"

func TestChatDiagramStreamingAndRetry(t *testing.T) {
	r:=newRig(t, 1000,700)
	r.ready(sessionOne,sessionTwo)
	r.backend.holdOp("render.diagram")
	r.open("s1",1,RowData{Key:"a",Kind:"assistant",Text:"```mermaid\nflowchart LR\n A",Turn:"t"})
	r.state("s1",func(*SessionState){})
	r.Advance(time.Second)
	r.settle()
	// 未写完时试画一次，画不出来继续显示源码，不报错。
	if len(r.backend.named("render.diagram"))!=1 {t.Fatal("streaming draft was not rendered")}
	r.answer("render.diagram",0,nil,errors.New("incomplete"))
	r.wantNo("图表绘制失败")
	row:=r.store.rows.Peek()[0]
	row.text.Set(diagramMarkdown)
	row.done.Set(true)
	r.Advance(time.Second)
	r.settle()
	calls:=r.backend.named("render.diagram")
	if len(calls)!=2 || calls[1].Params["code"]!=diagramFixture || calls[1].Params["language"]!="mermaid" {t.Fatalf("requests: %+v",calls)}
	r.answer("render.diagram",1,nil,errors.New("bad diagram"))
	r.click("重试绘制图表")
	r.answer("render.diagram",2,params{"image":mediaTestImage,"svg":"<svg/>"},nil)
	target := filepath.Join(t.TempDir(), "flow.svg")
	r.store.platform.Window = func(action string, body json.RawMessage, done func(any, error)) {
		if action != "dialog.save" || !strings.Contains(string(body), "mermaid.svg") { t.Fatal(action, string(body)) }
		done(map[string]any{"filePath": target}, nil)
	}
	r.click("导出 SVG")
	if data, err := os.ReadFile(target); err != nil || string(data) != "<svg/>" { t.Fatal(string(data), err) }
	r.click("复制图表图片")
	if data, err := r.ClipboardData().Read(transfer.PNG); err != nil || !bytes.HasPrefix(data, []byte("\x89PNG")) { t.Fatal(err) }
	r.click("放大对话中的图表")
	r.want("125%")
	r.click("还原对话中的图表")
	r.want("100%")
	r.click("展开图表")
	r.Advance(time.Second)
	p:=r.store.panels
	if !p.Showing(panels.Rendering) { t.Fatal("panel did not open") }
	r.click("显示图表源码")
	r.click("复制图表源码")
	if r.Clipboard()!=diagramFixture {t.Fatal("copied wrong source")}
	r.click("显示图表预览")
	r.click("放大图表")
	r.click("图表适应窗口")
	r.click("全屏预览")
	r.Advance(time.Second)
	if !p.Focused(){t.Fatal("panel not fullscreen")}
	r.KeyPress(0,ui.KeyEscape)
	r.Advance(time.Second)
	if p.Focused(){t.Fatal("still fullscreen")}
	r.SetDark(true)
	r.settle()
	if req:=r.backend.named("render.diagram");len(req)!=4||req[3].Params["dark"]!=true {t.Fatalf("theme requests: %+v",req)}
	r.open("s2",2,RowData{Key:"b",Kind:"assistant",Text:"other",Done:true})
	r.answer("render.diagram",3,params{"image":mediaTestImage},nil)
	r.Advance(time.Second)
	if p.Showing(panels.Rendering){t.Fatal("previous session diagram still visible")}
	p.ToggleInspector()
	if !p.Showing(panels.Files){t.Fatal("empty preview blocked reopening inspector")}
}

// 图标地址由模型写出：默认不联网，说明缺了什么，点按后才加载，之后换主题沿用。
func TestInfographicIconsLoadOnRequest(t *testing.T) {
	r := newRig(t, 1000, 700)
	r.ready(sessionOne)
	r.backend.set("render.diagram", params{"image": mediaTestImage, "svg": "<svg/>", "remoteResources": 2})
	r.open("s1", 1, RowData{Key: "a", Kind: "assistant", Turn: "t", Text: "```infographic\nlist-row\ndata\n```", Done: true})
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	r.settle()
	r.want("图标和图片需要联网加载")
	if calls := r.backend.named("render.diagram"); len(calls) != 1 || calls[0].Params["network"] != nil {
		t.Fatalf("没有点按就请求了联网：%+v", calls)
	}
	r.backend.set("render.diagram", params{"image": mediaTestImage, "svg": "<svg/>", "resourceErrors": 1})
	r.click("加载")
	r.Advance(time.Second)
	r.settle()
	r.want("部分图标或图片未能加载")
	r.backend.set("render.diagram", params{"image": mediaTestImage, "svg": "<svg/>"})
	r.click("重试")
	r.Advance(time.Second)
	r.settle()
	r.wantNo("未能加载")
	r.SetDark(true)
	r.settle()
	calls := r.backend.named("render.diagram")
	if len(calls) != 4 || calls[1].Params["network"] != true || calls[2].Params["network"] != true || calls[3].Params["network"] != true || calls[3].Params["dark"] != true {
		t.Fatalf("加载图标的请求不对：%+v", calls)
	}
	r.wantNo("需要联网加载")
}

func TestChatDiagramGeometry(t *testing.T) {
	for _,size:=range []float32{10,13,32}{
		for _,dark:=range []bool{false,true}{
			r:=newRig(t,800,600)
			r.ready(sessionOne)
			kit.FontSize.Set(size)
			r.SetDark(dark)
			r.backend.set("render.diagram", params{"image": mediaTestImage})
			r.open("s1",1,RowData{Key:"a",Kind:"assistant",Turn:"t",Done:true,Text:diagramMarkdown})
			r.state("s1",func(*SessionState){})
			r.Advance(time.Second)
			r.settle()
			r.click("展开图表")
			r.Advance(time.Second)
			var right float32
			for _,label:=range []string{"显示图表源码","复制图表源码","保存图表","全屏预览","关闭图表"} {
				a,ok:=r.AccessNamed(label)
				b:=a.Bounds
				if !ok||a.Offscreen||b.W<26||b.H<26||b.X<right||b.X+b.W>800||b.Y<0||b.Y+b.H>600 {t.Fatalf("%v dark=%v %s bounds=%+v prev=%v",size,dark,label,b,right)}
				right=b.X+b.W
			}
			r.click("关闭图表")
			if r.store.panels.Open(){t.Fatal("last tab did not close inspector")}
		}
	}
}
