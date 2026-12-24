package app

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown/parser"
)

func TestTableExportSerialization(t *testing.T) {
	table := sheet{headers: []string{"名称", "状态"}, rows: [][]string{{`a,"b"`, "完成"}, {"追加", "2"}}}
	if got := serializeTable(table, "csv"); got != "名称,状态\n\"a,\"\"b\"\"\",完成\n追加,2" {
		t.Fatalf("csv: %q", got)
	}
	if got := serializeTable(table, "tsv"); got != "名称\t状态\na,\"b\"\t完成\n追加\t2" {
		t.Fatalf("tsv: %q", got)
	}
	if got := serializeTable(table, "markdown"); got != "| 名称 | 状态 |\n| --- | --- |\n| a,\"b\" | 完成 |\n| 追加 | 2 |" {
		t.Fatalf("markdown: %q", got)
	}
	edge := sheet{headers: []string{"Head\nline"}, rows: [][]string{
		{"alpha, \"q\"\nbeta|\tgamma"},
		{"\nleading"},
		{"trailing\n"},
		{"north\n\nsouth"},
	}}
	if got := serializeTable(edge, "csv"); got != "\"Head\nline\"\n\"alpha, \"\"q\"\"\nbeta|\tgamma\"\n\"\nleading\"\n\"trailing\n\"\n\"north\n\nsouth\"" {
		t.Fatalf("edge csv: %q", got)
	}
	if got := serializeTable(edge, "tsv"); got != "Head\\nline\nalpha, \"q\"\\nbeta|\\tgamma\n\\nleading\ntrailing\\n\nnorth\\n\\nsouth" {
		t.Fatalf("edge tsv: %q", got)
	}
	if got := serializeTable(edge, "markdown"); got != "| Head<br>line |\n| --- |\n| alpha, \"q\"<br>beta\\|\tgamma |\n| <br>leading |\n| trailing<br> |\n| north<br><br>south |" {
		t.Fatalf("edge markdown: %q", got)
	}
	doc := parser.New(parser.Default)
	doc.Set("| H |\n| --- |\n| north<br>south |")
	b := doc.Block(1)
	if b.Kind != parser.Table {
		t.Fatalf("block kind %v", b.Kind)
	}
	model := tableSlices(doc, 1)
	if got := serializeTable(model, "csv"); got != "H\n\"north\nsouth\"" {
		t.Fatalf("parsed cell: %q (%#v)", got, model)
	}
}

func tableRig(t *testing.T, source string, done bool) *rig {
	r := newRig(t, 1000, 700)
	r.ready(sessionOne)
	r.open("s1", 1, RowData{Key: "t", Kind: "assistant", Turn: "m", Text: source, Done: done})
	r.state("s1", func(*SessionState) {})
	r.Advance(time.Second)
	r.settle()
	return r
}

func TestTableFillsChatColumnAndKeepsWideCellsAligned(t *testing.T) {
	for _, wide := range []bool{false, true} {
		name, status := "示例名称", "进行中"
		if wide {
			name, status = strings.Repeat("甲", 90), strings.Repeat("乙", 90)
		}
		r := tableRig(t, "| 名称 | 状态 |\n| --- | ---: |\n| "+name+" | "+status+" |", true)
		table, ok := r.AccessByRole(ui.RoleTable, "消息表格")
		body, _ := r.AccessByRole(ui.RoleGroup, "回复正文")
		if !ok || table.Bounds.X != body.Bounds.X || (!wide && table.Bounds.W != body.Bounds.W) {
			t.Fatalf("wide=%t table=%v body=%v", wide, table.Bounds, body.Bounds)
		}
		cell, ok := r.AccessByRole(ui.RoleCell, status)
		head, found := r.AccessByRole(ui.RoleColumnHeader, "状态")
		if !ok || !found || cell.Bounds.X != head.Bounds.X || cell.Bounds.W != head.Bounds.W {
			t.Fatalf("wide=%t cell=%v head=%v", wide, cell.Bounds, head.Bounds)
		}
		at := ui.Point{X: body.Bounds.X + 60, Y: table.Bounds.Y + 10}
		r.Scroll(at, 1200, 0)
		r.Advance(time.Second)
		after, ok := r.AccessByRole(ui.RoleColumnHeader, "状态")
		if !ok || wide != (after.Bounds.X < head.Bounds.X) {
			t.Fatalf("wide=%t head=%v after=%v", wide, head.Bounds, after.Bounds)
		}
	}
}

func TestTableActionsAndSave(t *testing.T) {
	source := "| 名称 | 状态 |\n| --- | --- |\n| a,\"b\" | 完成 |\n| 追加 | 2 |"
	r := tableRig(t, source, true)
	r.click("复制表格")
	r.click("TSV")
	if got := r.Clipboard(); got != "名称\t状态\na,\"b\"\t完成\n追加\t2" {
		t.Fatalf("tsv clipboard: %q", got)
	}
	r.click("复制表格")
	r.click("CSV")
	if got := r.Clipboard(); got != "名称,状态\n\"a,\"\"b\"\"\",完成\n追加,2" {
		t.Fatalf("csv clipboard: %q", got)
	}
	html, err := r.ClipboardData().Read(transfer.HTML)
	if err != nil || string(html) != `<table><thead><tr><th>名称</th><th>状态</th></tr></thead><tbody><tr><td>a,&quot;b&quot;</td><td>完成</td></tr><tr><td>追加</td><td>2</td></tr></tbody></table>` {
		t.Fatalf("html clipboard: %q %v", html, err)
	}
	r.click("复制表格")
	r.click("Markdown")
	if got := r.Clipboard(); got != "| 名称 | 状态 |\n| --- | --- |\n| a,\"b\" | 完成 |\n| 追加 | 2 |" {
		t.Fatalf("markdown clipboard: %q", got)
	}

	var dialogs []map[string]any
	fail := false
	path := filepath.Join(t.TempDir(), "table.csv")
	r.store.platform.Window = func(action string, body json.RawMessage, done func(any, error)) {
		var input map[string]any
		_ = json.Unmarshal(body, &input)
		dialogs = append(dialogs, input)
		switch action {
		case "dialog.save":
			if fail {
				done(nil, errors.New("disk offline"))
			} else if input["defaultPath"] == "table.csv" {
				done(map[string]any{"filePath": path}, nil)
			} else {
				done(map[string]any{"canceled": true, "filePath": ""}, nil)
			}
		default:
			done(nil, nil)
		}
	}
	r.click("下载表格")
	r.click("CSV")
	r.settle()
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "名称,状态\n\"a,\"\"b\"\"\",完成\n追加,2" {
		t.Fatalf("saved csv: %q %v", data, err)
	}
	if len(dialogs) != 1 || dialogs[0]["defaultPath"] != "table.csv" || !strings.Contains(strings.Join(strings.Fields(dialogs[0]["title"].(string)), ""), "保存表格") {
		t.Fatalf("dialog: %#v", dialogs)
	}
	r.click("下载表格")
	r.click("Markdown")
	r.settle()
	if len(dialogs) != 2 || dialogs[1]["defaultPath"] != "table.md" {
		t.Fatalf("markdown dialog: %#v", dialogs)
	}
	fail = true
	bad := filepath.Join(t.TempDir(), "missing", "table.csv")
	r.store.platform.Window = func(action string, body json.RawMessage, done func(any, error)) {
		done(map[string]any{"filePath": bad}, nil)
	}
	r.click("下载表格")
	r.click("CSV")
	r.settle()
	if _, err := os.Stat(bad); !os.IsNotExist(err) {
		t.Fatal("failed write left a file")
	}
}

func TestStreamingTableDisablesExport(t *testing.T) {
	r := tableRig(t, "| 名称 | 状态 |\n| --- | --- |\n| 追加 | 2 |\n", false)
	r.Advance(5 * time.Second)
	r.settle()
	for _, label := range []string{"复制表格", "下载表格"} {
		a, ok := r.AccessNamed(label)
		if !ok || !a.Disabled {
			t.Fatalf("%s should be disabled while streaming: %+v", label, a)
		}
	}
	r.store.rows.Peek()[0].done.Set(true)
	r.settle()
	for _, label := range []string{"复制表格", "下载表格"} {
		a, ok := r.AccessNamed(label)
		if !ok || a.Disabled {
			t.Fatalf("%s should be enabled after done: %+v", label, a)
		}
	}
}
