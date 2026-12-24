package kit

import (
	"bytes"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 名称表里的每个图标都能解析，坏图标不会等到某个页面打开才暴露。
func TestIconsParse(t *testing.T) {
	for name := range iconSources {
		SVG(name)
	}
}

// 头像图片由脚本从正式素材复制，内容不同说明忘了重新生成。
func TestMascotAssetsMatchSource(t *testing.T) {
	source := "../../../../src/desktop/renderer/src/assets"
	for _, name := range []string{"app-icon.png", "mascot/eye-left-iris.png", "mascot/eye-left-lid.png", "mascot/eye-left-white.png", "mascot/eye-right-iris.png", "mascot/eye-right-lid.png", "mascot/eye-right-white.png"} {
		want, err := os.ReadFile(filepath.Join(source, name))
		if err != nil {
			t.Fatal(err)
		}
		if got, _ := assets.ReadFile("assets/" + name); !bytes.Equal(got, want) {
			t.Errorf("%s 与正式素材不同，请运行 scripts/generate-mygo-icons.mjs", name)
		}
	}
}

func shot(t *testing.T, tester *ui.Tester, name string) {
	dir := os.Getenv("BINY_MYGO_SHOTS")
	if dir == "" {
		return
	}
	file, err := os.Create(filepath.Join(dir, name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if err := png.Encode(file, tester.Image()); err != nil {
		t.Fatal(err)
	}
}

func TestMascotFollowsPointer(t *testing.T) {
	pointer := ui.NewSignal(PointerAt{})
	tester := ui.NewTester(func() {
		ui.Box().Style(st.Size(200), st.Background(Sidebar)).Children(func() { Mascot(pointer) })
	}, 200, 200)
	defer tester.Close()
	tester.Advance(100 * time.Millisecond)
	center := bytes.Clone(tester.Image().Pix)
	shot(t, tester, "mascot-center")
	pointer.Set(PointerAt{X: 1200, Y: 100, Inside: true})
	tester.Frame()
	tester.Advance(2 * time.Second)
	if bytes.Equal(tester.Image().Pix, center) {
		t.Error("指针移动后视线没有变化")
	}
	shot(t, tester, "mascot-right")
}

func TestWorkingIndicatorStopsAfterUnmount(t *testing.T) {
	show := ui.NewSignal(true)
	tester := ui.NewTester(func() {
		ui.Box().Style(st.Size(60, 40)).Children(func() {
			ui.Show(show.Get, func() { WorkingIndicator(false) })
		})
	}, 60, 40)
	defer tester.Close()
	tester.Advance(160 * time.Millisecond)
	show.Set(false)
	tester.Frame()
	before := bytes.Clone(tester.Image().Pix)
	tester.Advance(2 * time.Second)
	if !bytes.Equal(before, tester.Image().Pix) {
		t.Fatal("WorkingIndicator 卸载后仍在重绘")
	}
}

// 保存好的文件可以从提示里直接定位，提示也比普通提示留得久。
func TestSavedNoticeReveals(t *testing.T) {
	n, revealed := NewNotices(), ""
	n.Reveal = func(path string) { revealed = path }
	tt := ui.NewTester(n.View, 600, 300)
	defer tt.Close()
	n.Saved("已下载“a.pdf”", "/Users/me/Downloads/a.pdf")
	tt.Advance(3 * time.Second)
	if err := tt.Click(RevealLabel()); err != nil || revealed != "/Users/me/Downloads/a.pdf" {
		t.Fatalf("%v %q", err, revealed)
	}
	tt.MoveTo(ui.Point{X: 1, Y: 299})
	tt.Advance(8 * time.Second)
	if n.Current().Text != "" {
		t.Fatal("提示没有自动消失")
	}
}

func TestNoticesQueueInsteadOfDropping(t *testing.T) {
	n := NewNotices()
	n.Error("出错了")
	n.Info("保存成功")
	first := n.Current()
	if !first.Error || first.Text != "出错了" {
		t.Fatalf("应先显示错误提示：%+v", first)
	}
	n.dismiss(first.seq)
	second := n.Current()
	if second.Error || second.Text != "保存成功" {
		t.Fatalf("关闭错误后应展示排队中的提示：%+v", second)
	}
}
