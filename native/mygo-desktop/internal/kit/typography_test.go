package kit

import (
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"
)

func TestRegisterFontsRegistersIoskeleyMono(t *testing.T) {
	if !RegisterFonts() {
		t.Fatal("RegisterFonts 返回失败")
	}
	families := ui.FontFamilies()
	idx := slices.IndexFunc(families, func(f ui.FontFamily) bool { return f.Name == MonoFamily })
	if idx < 0 {
		t.Fatalf("已注册字体列表中缺少 %q", MonoFamily)
	}
	if !families[idx].Registered || !families[idx].Monospaced {
		t.Fatalf("%q 字体元数据不符合预期：%+v", MonoFamily, families[idx])
	}
}

func TestUIStackAndThemeWiring(t *testing.T) {
	cases := []struct{ in, want string }{
		{"", ""},
		{"system", ""},
		{" SYSTEM ", ""},
		{"PingFang SC", "PingFang SC, system-ui"},
		{"Inter, PingFang SC", "Inter, PingFang SC"},
	}
	for _, tc := range cases {
		if got := UIStack(tc.in); got != tc.want {
			t.Errorf("UIStack(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	theme := Theme(true, 15, "PingFang SC")
	if want := BodySize(15); theme.FontSize != want {
		t.Errorf("theme.FontSize = %v, want %v", theme.FontSize, want)
	}
	if theme.Font != "PingFang SC, system-ui" {
		t.Errorf("theme.Font = %q, want %q", theme.Font, "PingFang SC, system-ui")
	}

	if got := ProseSize(DefaultFontSize); got != SizeProse {
		t.Errorf("ProseSize(DefaultFontSize) = %v, want %v", got, SizeProse)
	}
	if got := ProseSize(26); got != SizeProse*2 {
		t.Errorf("ProseSize(26) = %v, want %v", got, SizeProse*2)
	}
}
