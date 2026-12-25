package kit

import "testing"

// 品牌图标来自外部图集，逐个解析，避免打开选择器时才发现坏图标。
func TestProviderIconsParse(t *testing.T) {
	icons := brands()
	for _, icon := range icons.List {
		if icons.Data[icon.ID] == "" {
			t.Errorf("%s 没有图形", icon.ID)
		}
	}
	for id := range icons.Data {
		if missing := icons.svg(id, "").Unsupported(); len(missing) > 0 {
			t.Errorf("%s 有画不出的内容：%v", id, missing)
		}
	}
	for tone := range icons.Glyphs {
		if missing := icons.svg("", tone).Unsupported(); len(missing) > 0 {
			t.Errorf("字形 %q 有画不出的内容：%v", tone, missing)
		}
	}
	if icons.svg("不存在", "deepseek") != icons.svg("", "deepseek") || icons.svg("", "不存在") != icons.svg("", "") {
		t.Error("没有图标时没有回退到字形")
	}
}
