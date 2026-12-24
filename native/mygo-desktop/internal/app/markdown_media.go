package app

import (
	"net/url"
	"path"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/net/html"
)

// mediaRoot 决定正文里的地址指向哪个文件。project 是项目目录；base 是相对路径的起点，空值表示项目根目录。
type mediaRoot struct{ project, base string }

// resolve 把相对路径换成从项目根目录开始的路径，其余地址原样返回。
func (r mediaRoot) resolve(target string) string {
	scheme, _, found := strings.Cut(target, ":")
	if r.base == "" || r.base == "." || target == "" || strings.HasPrefix(target, "/") || strings.HasPrefix(target, "#") || found && !strings.ContainsAny(scheme, "/.") {
		return target
	}
	return path.Join((&url.URL{Path: r.base}).EscapedPath(), target)
}

type mediaReference struct {
	path, remote string
}

// name 是播放条上显示的名称，联网地址完整显示。
func (r mediaReference) name() string {
	if r.remote != "" {
		return r.remote
	}
	return path.Base(r.path)
}

func chatMediaReference(raw string, root mediaRoot) (mediaReference, bool) {
	raw = root.resolve(raw)
	if windowsPath.MatchString(raw) && windowsPath.MatchString(root.project) {
		raw = (&url.URL{Scheme: "file", Path: "/" + strings.ReplaceAll(raw, `\`, "/")}).String()
	}
	if raw == "" || strings.HasPrefix(raw, "//") || strings.Contains(raw, "\\") {
		return mediaReference{}, false
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.User != nil || strings.IndexFunc(parsed.Path, unicode.IsControl) >= 0 {
		return mediaReference{}, false
	}
	if browserLink(raw) {
		return mediaReference{remote: raw}, true
	}
	if parsed.Scheme == "file" {
		if parsed.Host != "" && !strings.EqualFold(parsed.Host, "localhost") || !strings.HasPrefix(parsed.Path, "/") {
			return mediaReference{}, false
		}
	} else if parsed.Scheme != "" || parsed.Host != "" {
		return mediaReference{}, false
	}
	local, ok := projectPath(parsed.EscapedPath(), root.project)
	if !ok || strings.Contains(local, "\\") || strings.Contains(local, ":") {
		return mediaReference{}, false
	}
	return mediaReference{path: local}, true
}

type chatMedia struct {
	kind        string
	sources     []mediaReference
	loop, muted bool
	// poster 是播放前的封面。项目里的图片直接显示，联网图片点按后才加载。width、height 是作者声明的尺寸，未声明时为零。
	poster        mediaReference
	width, height float32
}

// 只接管完整的媒体段落，避免吞掉混排正文或把未写完的标签交给播放器。
// src 和 source 使用同一套地址校验，绝不执行 HTML 里的脚本、事件和自动播放属性。
func parseChatMedia(source string, root mediaRoot) (chatMedia, bool) {
	var result chatMedia
	z := html.NewTokenizer(strings.NewReader(source))
	closed := false
	for {
		kind := z.Next()
		if kind == html.ErrorToken {
			return result, closed
		}
		token := z.Token()
		if kind == html.TextToken && (strings.TrimSpace(token.Data) == "" || result.kind != "" && !closed) {
			continue
		}
		if closed {
			return chatMedia{}, false
		}
		switch {
		case kind == html.StartTagToken && result.kind == "" && (token.Data == "audio" || token.Data == "video"):
			result.kind = token.Data
		case (kind == html.StartTagToken || kind == html.SelfClosingTagToken) && token.Data == "source" && result.kind != "":
		case kind == html.EndTagToken && result.kind != "" && token.Data == result.kind:
			closed = true
			continue
		default:
			return chatMedia{}, false
		}
		for _, attr := range token.Attr {
			switch attr.Key {
			case "src":
				if ref, ok := chatMediaReference(attr.Val, root); ok {
					result.sources = append(result.sources, ref)
				}
			case "loop":
				result.loop = token.Data == result.kind
			case "muted":
				result.muted = token.Data == result.kind
			case "poster":
				if ref, ok := chatMediaReference(attr.Val, root); ok && token.Data == "video" {
					result.poster = ref
				}
			case "width", "height":
				if size, err := strconv.ParseFloat(strings.TrimSuffix(attr.Val, "px"), 32); err == nil && size > 0 && token.Data == "video" {
					if attr.Key == "width" {
						result.width = float32(size)
					} else {
						result.height = float32(size)
					}
				}
			}
		}
	}
}

type mediaAddress struct{ URL, MimeType string }

func (a mediaAddress) playable(kind string) bool {
	u, err := url.Parse(a.URL)
	return err == nil && u.Scheme == "http" && u.Hostname() == "127.0.0.1" && u.Port() != "" && u.User == nil && strings.HasPrefix(u.Path, "/media/") && strings.HasPrefix(a.MimeType, kind+"/")
}
