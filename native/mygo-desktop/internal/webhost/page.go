package webhost

import (
	"bytes"
	"errors"
	"image"
	"image/draw"
	"image/png"
	"io"
	"net/url"
	"os"
	"path/filepath"

	"github.com/egoist/mygo"
)

// allowed 判断网页能否前往这个地址。Biny 自己的页面只能停在本机文件上。
func allowed(raw string, local bool) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	switch u.Scheme {
	case "http", "https":
		return !local
	case "about", "data", "blob":
		return true
	case "file":
		return local
	}
	return false
}

// download 是进行中的下载。文件先存进临时文件夹，后台决定留下后才移到用户选的位置，不留下的不会出现在用户的文件里。
type download struct {
	token, temporary, target string
	control                  *mygo.DownloadControl
	finished                 bool
}

func (p *page) watchDownloads() {
	page := p.view.Page()
	page.OnWillDownload(func(e *mygo.DownloadEvent) {
		dir, err := os.MkdirTemp("", "biny-download-")
		if err != nil {
			e.PreventDefault()
			return
		}
		item := &download{token: filepath.Base(dir), temporary: filepath.Join(dir, "file"), control: mygo.ControlDownload(e)}
		e.Path = item.temporary
		p.downloads[item.token] = item
		p.host.event("page.download", p.id, map[string]any{"token": item.token, "name": filepath.Base(e.SuggestedName), "state": "started"})
	})
	page.OnDownloadDone(func(d *mygo.Download) {
		for _, item := range p.downloads {
			if item.temporary != d.Path {
				continue
			}
			if d.Err != nil {
				p.endDownload(item, "interrupted")
				return
			}
			item.finished = true
			p.moveDownload(item)
			return
		}
	})
}

// saveDownload 设定下载的去处，target 为空表示不要这个文件。
func (p *page) saveDownload(token, target string) error {
	item := p.downloads[token]
	if item == nil {
		return errors.New("下载已经结束")
	}
	if target == "" {
		if !item.finished {
			item.control.Cancel()
		}
		p.endDownload(item, "cancelled")
		return nil
	}
	item.target = target
	p.moveDownload(item)
	return nil
}

func (p *page) moveDownload(item *download) {
	if !item.finished || item.target == "" {
		return
	}
	if err := move(item.temporary, item.target); err != nil {
		p.endDownload(item, "interrupted")
		return
	}
	p.endDownload(item, "completed")
}

func (p *page) endDownload(item *download, state string) {
	delete(p.downloads, item.token)
	_ = os.RemoveAll(filepath.Dir(item.temporary))
	p.host.event("page.download", p.id, map[string]any{"token": item.token, "state": state})
}

func (p *page) cancelDownloads() {
	for _, item := range p.downloads {
		if !item.finished {
			item.control.Cancel()
		}
		p.endDownload(item, "cancelled")
	}
}

// move 移动文件，临时文件夹和目标可能不在同一个磁盘上。
func move(from, to string) error {
	if os.Rename(from, to) == nil {
		return nil
	}
	source, err := os.Open(from)
	if err != nil {
		return err
	}
	defer source.Close()
	target, err := os.Create(to)
	if err != nil {
		return err
	}
	_, err = io.Copy(target, source)
	if err = errors.Join(err, target.Close()); err != nil {
		_ = os.Remove(to)
	}
	return err
}

// crop 从截图里取出 area。width 是截图对应的网页宽度，截图的像素可能是它的两倍。
func crop(data []byte, area rect, width float64) ([]byte, error) {
	source, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	scale := float64(source.Bounds().Dx()) / width
	from := image.Pt(int(float64(area.X)*scale), int(float64(area.Y)*scale)).Add(source.Bounds().Min)
	target := image.NewNRGBA(image.Rect(0, 0, int(float64(area.Width)*scale), int(float64(area.Height)*scale)))
	draw.Draw(target, target.Bounds(), source, from, draw.Src)
	var out bytes.Buffer
	err = (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&out, target)
	return out.Bytes(), err
}
