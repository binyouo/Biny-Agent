package app

import (
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown/parser"
)

const htmlSample = `正文开头

<h2 align="center">居中标题</h2>
<p>一段 <b>粗体</b>、<i>斜体</i>、<a href="https://example.org/a">链接</a>
和 H<sub>2</sub>O，<kbd>⌘K</kbd>。</p>
<ul><li>第一项<ol start="3"><li>嵌套三</li><li>嵌套四</li></ol></li><li>第二项</li></ul>
<blockquote>引用内容</blockquote>
<table><caption>表格标题</caption><tr><th>名称</th><th align="right">数量</th></tr><tr><td><a href="https://example.org/b">苹果</a></td><td align="right">3</td></tr><tr><td colspan="2">合并单元格</td></tr></table>
<script>alert("不该出现")</script>

<details>
<summary>展开 <b>说明</b></summary>

### 里面的标题

- 列表 **一**
- 列表二

` + "```go\nfmt.Println(1)\n```" + `

</details>

段落里的 <a href="https://example.org/c">行内链接</a> 与 <span>片段</span>，还有 List<String> 和 **强调**。<!-- 注释 -->

结尾`

func TestHTMLMessageLayout(t *testing.T) {
	r := tableRig(t, htmlSample, true)
	defer r.shot("html-message")
	for _, text := range []string{"居中标题", "嵌套四", "引用内容", "表格标题", "合并单元格", "详细", "行内链接", "List<String>", "强调", "结尾"} {
		if text != "详细" && !r.has(text) {
			t.Fatalf("缺少「%s」：%q", text, r.Texts())
		}
	}
	for _, text := range []string{"不该出现", "<a href", "<span>", "注释", "</details>", "里面的标题"} {
		if r.has(text) {
			t.Fatalf("不应出现「%s」", text)
		}
	}
	if heading, ok := r.AccessByRole(ui.RoleHeading, "居中标题"); !ok || heading.Level != 2 {
		t.Fatal("标题级别", heading)
	}
	first, _ := r.Find("第一项")
	nested, _ := r.Find("嵌套三")
	if nested.X <= first.X || !r.HasExactText("3.") {
		t.Fatal("嵌套列表没有缩进", first, nested)
	}
	table, ok := r.AccessByRole(ui.RoleTable, "消息表格")
	merged, found := r.AccessByRole(ui.RoleCell, "合并单元格")
	if !ok || !found || merged.Bounds.W < table.Bounds.W-4 {
		t.Fatal("合并单元格宽度", table.Bounds, merged.Bounds)
	}
	// 对话固定在底部，用后文与表格的距离判断折叠内容占用的高度。
	tail := func() float32 {
		end, _ := r.Find("结尾")
		cell, _ := r.AccessByRole(ui.RoleCell, "合并单元格")
		return end.Y - cell.Bounds.Y
	}
	before := tail()
	r.click("展开 说明")
	r.Advance(time.Second)
	for _, text := range []string{"里面的标题", "列表二", "fmt.Println"} {
		if !r.has(text) {
			t.Fatalf("展开后缺少「%s」", text)
		}
	}
	if tail() < before+100 {
		t.Fatal("展开没有推开后面的内容")
	}
	r.shot("html-details")
	r.click("展开 说明")
	r.Advance(time.Second)
	if closed := tail(); closed != before {
		t.Fatal("收起后高度没有还原", closed, before)
	}
}

// 分在多块里的标签合并后，原位置不能留下空白。
func TestHTMLGroupLeavesNoGap(t *testing.T) {
	gap := func(source string) float32 {
		r := tableRig(t, source, true)
		top, _ := r.Find("开头")
		end, ok := r.Find("结尾")
		if !ok {
			t.Fatal(r.Texts())
		}
		return end.Y - top.Y
	}
	single := gap("开头\n\n<div>中间</div>\n\n结尾")
	split := gap("开头\n\n<div>\n\n中间\n\n</div>\n\n结尾")
	if split < single-.5 || split > single+.5 {
		t.Fatalf("合并后间距 %v，单块为 %v", split, single)
	}
}

func TestHTMLGroupEnds(t *testing.T) {
	for source, want := range map[string]bool{
		"<details>\n\na\n\n</details>": true, "<div>\n\n<div>\n\na\n\n</div>\n\n</div>": true, "<details>\n\na": false, "<div>a</div>\n\nb": false, "<br>\n\na": false,
	} {
		doc := parser.New(parser.Default)
		doc.Set(source)
		if _, ok := htmlGroupEnd(doc, 1); ok != want {
			t.Fatalf("%q：%v", source, ok)
		}
	}
}

func TestRichTableCells(t *testing.T) {
	r := tableRig(t, "| 名称 | 说明 |\n| --- | ---: |\n| `a \\| b` | **重点** [文档](https://example.org) |\n| # 不是标题 | 1. 不是 *列表* |\n| - `x` | "+strings.Repeat("长", 20)+" |", true)
	for _, text := range []string{"a | b", "重点", "文档", "# 不是标题", "1. 不是 "} {
		if !r.has(text) {
			t.Fatalf("缺少「%s」：%q", text, r.Texts())
		}
	}
	body, _ := r.AccessByRole(ui.RoleGroup, "回复正文")
	table, _ := r.AccessByRole(ui.RoleTable, "消息表格")
	if table.Bounds.W != body.Bounds.W {
		t.Fatal("富文本表格没有铺满正文", table.Bounds, body.Bounds)
	}
	r.shot("rich-table")
	r.store.browserLinks = false
	cell, _ := r.AccessByRole(ui.RoleCell, "重点 文档")
	r.ClickAt(ui.Point{X: cell.Bounds.X + cell.Bounds.W - 28, Y: cell.Bounds.Y + cell.Bounds.H/2})
	r.settle()
	if len(r.opened) != 1 || r.opened[0] != "https://example.org" {
		t.Fatal("单元格里的链接没有打开", r.opened)
	}
}
