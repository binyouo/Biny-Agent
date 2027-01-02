package settings

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
	"github.com/egoist/mygo/ui"
)

func TestSettingsPageFixture(t *testing.T) {
	path := os.Getenv("BINY_MYGO_PAGE_FIXTURE")
	if path == "" {
		t.Skip("由 scripts/check-mygo-scenes.mjs 提供数据")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Font    float32
		Answers doc
	}
	if err = json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	for name, tab := range map[string]string{"history": "Computer History", "computer": "Computer Use"} {
		t.Run(name, func(t *testing.T) {
			// 设置窗口的默认大小，内容区与原版弹层一样宽。
			r := newRig(t, 980, 740)
			r.c.hooks.Shared = true
			kit.FontSize.Set(f.Font)
			t.Cleanup(func() { kit.FontSize.Set(13) })
			for key, v := range f.Answers {
				r.backend.set(key, v)
			}
			r.open(tab)
			r.settle()
			labels := []string{"启用 Computer History"}
			if name == "computer" {
				labels = []string{"桌面控制", "严格应用审批", "记录操作日志", "画中画"}
				r.click("检查权限")
				r.want("已安装 · v1.2.3")
			} else {
				r.want("正在记录", "2235", "945.1 MB / 10.0 GB（9%）")
			}
			boxes := map[string]ui.Rect{}
			for _, label := range labels {
				control, ok := r.AccessByRole(ui.RoleSwitch, label)
				if !ok {
					t.Fatal(label)
				}
				boxes[label] = control.Bounds
			}
			encoded, err := json.Marshal(boxes)
			if err != nil {
				t.Fatal(err)
			}
			if err = os.WriteFile(filepath.Join(os.Getenv("BINY_MYGO_SHOTS"), name+".json"), encoded, 0600); err != nil {
				t.Fatal(err)
			}
			r.shot(name)
		})
	}
}
