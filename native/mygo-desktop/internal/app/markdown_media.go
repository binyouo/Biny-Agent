package app

import (
	"net/url"
	"strings"
	"unicode"

	"golang.org/x/net/html"
)

type mediaReference struct {
	path, remote string
}

func chatMediaReference(raw, root string) (mediaReference, bool) {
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
	local, ok := projectPath(parsed.EscapedPath(), root)
	if !ok || strings.Contains(local, "\\") || strings.Contains(local, ":") {
		return mediaReference{}, false
	}
	return mediaReference{path: local}, true
}

type chatMedia struct {
	kind        string
	sources     []mediaReference
	loop, muted bool
}

// 只接管完整的媒体段落，避免吞掉混排正文或把未写完的标签交给播放器。
// src 和 source 使用同一套地址校验，绝不执行 HTML 里的脚本、事件和自动播放属性。
func parseChatMedia(source, root string) (chatMedia, bool) {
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
			}
		}
	}
}

type mediaAddress struct{ URL, MimeType string }

func (a mediaAddress) playable(kind string) bool {
	u, err := url.Parse(a.URL)
	return err == nil && u.Scheme == "http" && u.Hostname() == "127.0.0.1" && u.Port() != "" && u.User == nil && strings.HasPrefix(u.Path, "/media/") && strings.HasPrefix(a.MimeType, kind+"/")
}
