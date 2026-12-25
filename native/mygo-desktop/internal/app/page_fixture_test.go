package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo/ui"
)

func TestRoutinesFixture(t *testing.T) {
	path := os.Getenv("BINY_MYGO_PAGE_FIXTURE")
	if path == "" {
		t.Skip("由界面对拍脚本提供数据")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Font, Width, Height, SidebarWidth float32
		Answers                           params
	}
	if err = json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	r := newRig(t, f.Width, f.Height)
	r.ready(sessionOne)
	r.store.theme.Set("dark")
	r.SetDark(true)
	r.store.side.layout.setWidth(f.SidebarWidth)
	kit.FontSize.Set(f.Font)
	t.Cleanup(func() { kit.FontSize.Set(13) })
	r.backend.set("personalOverview", f.Answers["personalOverview"])
	r.open("s1", 1, userRow("u", "测试"))
	r.state("s1", func(*SessionState) {})
	r.store.personalMain.Set(personalRef)
	r.settle()
	r.click("例行任务")
	r.MoveTo(ui.Point{X: 2, Y: 2})
	r.want("主动问候")
	r.want("心跳提醒")
	r.shot("routines")
	boxes := map[string]ui.Rect{}
	for _, label := range []string{"后台运行", "例行任务"} {
		group, ok := r.AccessByRole(ui.RoleGroup, label)
		if !ok {
			t.Fatal(label)
		}
		boxes[label] = group.Bounds
	}
	encoded, err := json.Marshal(boxes)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(os.Getenv("BINY_MYGO_SHOTS"), "routines.json"), encoded, 0600); err != nil {
		t.Fatal(err)
	}
}
