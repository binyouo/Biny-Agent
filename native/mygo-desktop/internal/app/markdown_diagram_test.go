package app

import (
	"errors"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/panels"
)

const diagramFixture = "flowchart LR\n A[输入] --> B[输出]"
const diagramMarkdown = "```mermaid\n"+diagramFixture+"\n```"

func TestChatDiagramStreamingAndRetry(t *testing.T) {
	r:=newRig(t, 1000,700)
	r.ready(sessionOne,sessionTwo)
	r.backend.hold["render.diagram"]=true
	r.open("s1",1,RowData{Key:"a",Kind:"assistant",Text:"```mermaid\nflowchart LR\n A",Turn:"t"})
	r.state("s1",func(*SessionState){})
	r.Advance(time.Second)
	r.settle()
	if len(r.backend.named("render.diagram"))!=0 {t.Fatal("unfinished code was rendered")}
	row:=r.store.rows.Peek()[0]
	row.text.Set(diagramMarkdown)
	row.done.Set(true)
	r.Advance(time.Second)
	r.settle()
	calls:=r.backend.named("render.diagram")
	if len(calls)!=1 || calls[0].Params["code"]!=diagramFixture || calls[0].Params["language"]!="mermaid" {t.Fatalf("requests: %+v",calls)}
	r.answer("render.diagram",0,nil,errors.New("bad diagram"))
	r.click("重试绘制图表")
	r.answer("render.diagram",1,params{"image":mediaTestImage},nil)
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
	if req:=r.backend.named("render.diagram");len(req)!=3||req[2].Params["dark"]!=true {t.Fatalf("theme requests: %+v",req)}
	r.open("s2",2,RowData{Key:"b",Kind:"assistant",Text:"other",Done:true})
	r.answer("render.diagram",2,params{"image":mediaTestImage},nil)
	r.Advance(time.Second)
	if p.Showing(panels.Rendering){t.Fatal("previous session diagram still visible")}
	p.ToggleInspector()
	if !p.Showing(panels.Files){t.Fatal("empty preview blocked reopening inspector")}
}

func TestChatDiagramGeometry(t *testing.T) {
	for _,size:=range []float32{10,13,32}{
		for _,dark:=range []bool{false,true}{
			r:=newRig(t,800,600)
			r.ready(sessionOne)
			kit.FontSize.Set(size)
			r.SetDark(dark)
			r.backend.results["render.diagram"]=params{"image":mediaTestImage}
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
