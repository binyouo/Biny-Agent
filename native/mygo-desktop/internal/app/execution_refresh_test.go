package app

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestLateFileReferenceDoesNotReplacePreview(t *testing.T) {
	r := started(t)
	r.open("s1", 1, userRow("u", "hello"))
	r.backend.holdOp("referenceResolve")
	r.store.openLink("biny://file/old.go")
	r.settle()
	r.store.PreviewFile("new.go")
	r.settle()
	r.answer("referenceResolve", 0, params{"kind": "file", "label": "old.go", "projectId": "p1"}, nil)
	reads := r.backend.named("readWorkspaceFile")
	if len(reads) != 1 || reads[0].Args[1] != "new.go" {
		t.Fatal("迟到的文件引用抢占后打开的文件")
	}
	r.store.openLink("biny://file/current.go")
	r.settle()
	r.answer("referenceResolve", 1, params{"kind": "file", "label": "current.go", "projectId": "p1"}, nil)
	if reads = r.backend.named("readWorkspaceFile"); len(reads) != 2 || reads[1].Args[1] != "current.go" {
		t.Error("有效的文件引用未打开")
	}
}

type executionSample struct {
	Rows   []RowData
	Detail params
}

func readExecutionInputs(t *testing.T, name string) []executionSample {
	data, err := os.ReadFile(os.Getenv("BINY_MYGO_EXECUTION"))
	if err != nil {
		t.Fatal(err)
	}
	var inputs map[string][]executionSample
	if err = json.Unmarshal(data, &inputs); err != nil {
		t.Fatal(err)
	}
	if len(inputs[name]) != 2 || len(inputs[name][0].Rows) != 1 {
		t.Fatal("无效夹具", name)
	}
	return inputs[name]
}

func TestExecutionRefresh(t *testing.T) {
	if os.Getenv("BINY_MYGO_EXECUTION") == "" {
		t.Skip("由 mygo-bridge-execution.test.ts 提供真实时间线")
	}
	t.Run("Bash", func(t *testing.T) {
		r := executionRig(t)
		for i, v := range readExecutionInputs(t, "bash") {
			r.backend.set("item.detail", v.Detail)
			r.timeline("s1", 1, i+2, params{"rows": v.Rows, "reset": i == 1})
			if i == 0 {
				r.click("展开活动")
				r.click(itemLabel(v.Rows[0].Items[0]))
				r.want("before")
				if c := r.backend.named("item.detail")[0]; c.Params["turn"] != v.Rows[0].Turn {
					t.Errorf("缺少回合 ID: %v", c.Params)
				}
			}
			r.settle()
		}
		t.Log("item.detail calls", len(r.backend.named("item.detail")), "old visible", r.has("before"), "new visible", r.has("after"))
		if !r.has("after") || r.has("before") {
			t.Error("重新同步后仍显示旧输出")
		}
	})
	t.Run("NestedWidget", func(t *testing.T) {
		r := executionRig(t)
		for i, v := range readExecutionInputs(t, "widgets") {
			r.backend.set("item.widget", v.Detail)
			r.timeline("s1", 1, i+2, params{"rows": v.Rows})
			r.Advance(time.Second)
			r.settle()
			if i == 0 {
				r.want("未完成")
			}
		}
		t.Log("item.widget calls", len(r.backend.named("item.widget")), "complete", r.has("已完成"))
		if !r.has("已完成") || r.has("未完成") {
			t.Error("脚本内的卡片未刷新")
		}
	})
}
