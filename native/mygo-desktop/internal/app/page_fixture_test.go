package app

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo/ui"
)

func TestRoutinesFixture(t *testing.T) {
	path := os.Getenv("BINY_MYGO_PAGE_FIXTURE")
	if path == "" {
		t.Skip("由 scripts/check-mygo-scenes.mjs 提供数据")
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
	r.MoveTo(ui.Point{X: 2, Y: 2})
	r.want("定期会做的", "主动问候", "每天 9:30、13:30、17:30、21:30")
	r.wantNo("心跳提醒")
	r.click("已结束 1")
	r.want("心跳提醒")
	r.shot("personal-plan")
	r.click("后台记录")
	r.want("检查完成，今天有两项日程。", "后台会话 6")
	r.shot("personal-runs")
}
