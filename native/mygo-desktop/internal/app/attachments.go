package app

import (
	"fmt"
	"regexp"
	"strings"
	"time"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

func (v *composerView) attachmentList() {
	arrive := st.Of(ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 180 * time.Millisecond, Ease: ui.EaseOut}, Opacity: true, Pose: true}), st.Enter(st.Opacity(0), st.Y(6), st.Scale(0.96)))
	ui.ScrollView().Role(ui.RoleGroup).Label("待发送附件").Style(st.Width(st.Fill), st.NoShrink(true), st.MaxHeight(200), st.Padding(12, 12, 0, 12)).Children(func() {
		ui.Row().Style(st.Width(st.Fill), st.Wrap(true), st.Gap(6), st.Align(st.Start)).Children(func() {
			ui.For(v.files, func(a Attachment) string { return a.Path }, func(a Attachment) {
				v.s.attachmentCard(v.projectID, a, func() { v.removeFile(a.Path) }).Style(arrive)
			})
			ui.For(v.uploads, func(u upload) string { return u.ID }, func(u upload) { v.uploadChip(u).Style(arrive) })
		})
	})
}

func (c *Composer) uploadChip(u upload) ui.Element {
	border, tone, note, tip := kit.Border, kit.Tertiary, fileSize(u.Size)+" · 正在添加…", "取消附件 "+u.Name
	if u.Error != "" {
		border, tone, note, tip = kit.UploadFailed, kit.Red, u.Error, "移除失败附件 "+u.Name
	}
	text := kit.Secondary
	if u.Error != "" {
		text = kit.Red
	}
	return ui.Row().Role(ui.RoleGroup).Label("附件 "+u.Name).Style(st.MinHeight(54), st.MaxWidth(260), st.Align(st.Center), st.Gap(5), st.Padding(0, 7), st.BorderWidth(1), st.BorderColor(border), st.Radius(8), st.Background(kit.Soft), st.TextColor(text), kit.Font(12)).Children(func() {
		kit.FileMarker(u.Name)
		ui.Column().Style(st.MinWidth(0), st.Gap(1), st.LineHeight(1.1)).Children(func() {
			ui.Text(u.Name).Style(st.SingleLine(true), st.MaxWidth(180))
			ui.Text(note).Role(ui.RoleStatus).Tooltip(u.Error).Style(st.SingleLine(true), st.MaxWidth(180), st.TextColor(tone), kit.Font(10))
		})
		if u.Error == "" {
			kit.Ring(11, 1.5, kit.Accent, kit.Fade(kit.Accent, 0.3), 700*time.Millisecond).Label("正在添加")
		}
		ui.ButtonBase().Label("移除 "+u.Name).Tooltip(tip).FocusRing(false).OnClick(func() { c.removeUpload(u.ID) }).Style(st.Size(18), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(9), st.Hover(st.Background(kit.Hover)), kit.FocusRing).Children(func() { kit.Icon("close", 12) })
	})
}

var imageName = regexp.MustCompile(`(?i)\.(png|jpe?g|gif|webp|avif|bmp)$`)

func (a Attachment) image() bool {
	return strings.HasPrefix(a.MimeType, "image/") || imageName.MatchString(a.Name)
}

// attachmentCard 是一个附件。图片单击放大查看，其他文件交给系统应用打开。
func (s *Store) attachmentCard(projectID string, a Attachment, remove func()) ui.Element {
	match := pictureMatch{new(byte)}
	preview, opening, failure := ui.NewSignal(false), ui.NewSignal(false), ui.NewSignal("")
	picture := func() *ui.Bitmap { return nil }
	loading := func() bool { return false }
	if a.image() {
		entry := s.picture(projectID, a.Path, true)
		picture, loading = entry.bitmap.Get, entry.loading.Get
	}
	openFile := func() {
		failure.Set("")
		opening.Set(true)
		s.client.Invoke(func(_ any, err error) {
			opening.Set(false)
			if err != nil {
				failure.Set(err.Error())
			}
		}, "openWorkspaceFile", projectID, a.Path)
	}
	state := func(busy, image, file string) func() string {
		return func() string {
			switch {
			case loading():
				return busy
			case picture() != nil:
				return image
			}
			return file
		}
	}
	card := ui.Column().Style(st.MaxWidth(st.Fill), st.MinWidth(0))
	card.Children(func() {
		ui.Row().Style(st.Width(240), st.MaxWidth(st.Fill), st.Align(st.Center), st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(12), st.Background(kit.Soft), st.TextColor(kit.Text)).Children(func() {
			title := state("正在加载", "预览", "打开")
			ui.ButtonBase().Label(func() string { return title() + " " + a.Name }).Tooltip(a.Name).FocusRing(false).DimDisabled(false).Disabled(func() bool { return opening.Get() || loading() }).OnClick(func() {
				if ui.Untrack(picture) != nil {
					preview.Set(true)
				} else {
					openFile()
				}
			}).Style(st.Direction(st.Horizontal), kit.Grow, st.Align(st.Center), st.Justify(st.Start), st.Gap(10), st.Padding(8), st.Radius(12), st.Hover(st.Background(kit.Hover)), kit.FocusRing).Children(func() {
				ui.Row().Style(st.Size(40), st.NoShrink(true), st.Align(st.Center), st.Justify(st.Center), st.Radius(8), st.Overflow(st.Clip), st.Background(kit.Hover), ui.Animate(match.transition())).Children(func() {
					ui.Show(func() bool { return picture() != nil }, func() {
						ui.Image(func() ui.ImageSource { return picture() }).Fit(ui.Cover).Style(st.Size(40))
					}, func() { kit.FileMarker(a.Name) })
				})
				note := state("正在加载图片…", "点击预览", "系统应用打开")
				ui.Column().Style(kit.Grow, st.Gap(5)).Children(func() {
					ui.Text(a.Name).Style(st.SingleLine(true), kit.Font(12))
					ui.Text(func() string {
						if opening.Get() {
							return fileSize(a.Size) + " · 正在打开…"
						}
						return fileSize(a.Size) + " · " + note()
					}).Style(st.NoWrap(true), st.TextColor(kit.Tertiary), kit.Font(10))
				})
			})
			if remove != nil {
				ui.ButtonBase().Label("移除 "+a.Name).Tooltip("移除附件").FocusRing(false).OnClick(remove).Style(st.Size(26), st.NoShrink(true), st.MarginRight(5), st.Align(st.Center), st.Justify(st.Center), st.Radius(13), st.TextColor(kit.Secondary), st.Hover(st.Background(kit.Hover), st.TextColor(kit.Text)), kit.FocusRing).Children(func() { kit.Icon("close", 14) })
			}
			if a.image() {
				s.imagePreview(preview, match, projectID, a)
			}
		})
		ui.Show(func() bool { return failure.Get() != "" }, func() {
			ui.Text(failure.Get).Role(ui.RoleAlert).Style(st.MaxWidth(240), st.TextColor(kit.Red), kit.Font(12))
		})
	})
	return card
}

var imageZoom = ui.CubicBezier(0.32, 0.72, 0, 1)

// pictureMatch 让大图从同一张卡片的缩略图位置放大出来。
type pictureMatch struct{ card *byte }

func (m pictureMatch) transition() *ui.Transition {
	return &ui.Transition{Animation: ui.Animation{Duration: 360 * time.Millisecond, Ease: imageZoom}, Opacity: true, ExitDuration: 150 * time.Millisecond, Match: m, ScaleContent: true}
}

// imagePreview 从缩略图放大成居中的大图，先显示缩略图，原图读到后替换。
func (s *Store) imagePreview(open *ui.Signal[bool], match pictureMatch, projectID string, a Attachment) {
	ui.DialogBase(open, func(backdrop, panel ui.Element) {
		size := ui.Current().Size()
		appear := st.Of(ui.Animate(&ui.Transition{Animation: ui.Animation{Duration: 144 * time.Millisecond, Delay: 180 * time.Millisecond, Ease: ui.EaseOut}, Opacity: true}), st.Enter(st.Opacity(0)))
		small, full := s.picture(projectID, a.Path, true), s.picture(projectID, a.Path, false)
		backdrop.Style(st.Background(kit.ImageOverlay))
		panel.Label("预览 "+a.Name).Style(
			st.Width(func() float32 { return min(900, size.Get().Width*0.9) }), st.MaxHeight(func() float32 { return size.Get().Height * 0.9 }), st.Padding(16), st.BorderWidth(1), st.BorderColor(kit.Border), st.Radius(16), st.Background(kit.Surface), st.TextColor(kit.Text), st.Overflow(st.Clip),
			ui.Animate(match.transition()), st.Exit(st.Opacity(0)),
		)
		ui.Row().Style(st.Width(st.Fill), st.NoShrink(true), st.Align(st.Center), st.Justify(st.SpaceBetween), st.Gap(16), st.MarginBottom(12), appear).Children(func() {
			ui.Text(a.Name).Style(st.MinWidth(0))
			kit.FilledIconButton("close", 28, 18, "关闭图片预览", func() { open.Set(false) })
		})
		ui.Image(func() ui.ImageSource {
			if bitmap := full.bitmap.Get(); bitmap != nil {
				return bitmap
			}
			return small.bitmap.Get()
		}).Fit(ui.Contain).Label(a.Name).Style(st.Width(st.Fill), st.MaxHeight(func() float32 { return size.Get().Height * 0.75 }))
	})
}

func fileSize(size int64) string {
	switch {
	case size < 1024:
		return fmt.Sprintf("%d B", size)
	case size < 1024*1024:
		return fmt.Sprintf("%.1f KB", float64(size)/1024)
	}
	return fmt.Sprintf("%.1f MB", float64(size)/1024/1024)
}
