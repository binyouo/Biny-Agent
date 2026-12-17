package panels

import "github.com/egoist/mygo/ui"

type browserEnvironment struct {
	ID, Name string
	Proxy    struct{ Mode string }
}
type inspectedElement struct{ Tag, Selector, Text string }
type environmentPage struct {
	ID, Title, URL, EnvironmentID, EnvironmentName         string
	Loading, CanGoBack, CanGoForward, Floating, Inspecting bool
	Error, InspectionError                                 string
	Selection                                              *inspectedElement
}
type browserSnapshot struct {
	ProjectID, ActiveID string
	Revision            int64
	Tabs                []environmentPage
}

// 标签页推送和请求响应带同一序号。只接受本项目较新的状态，禁止迟到的响应恢复已关闭的网页。
func acceptBrowserSnapshot(project string, revision int64, next browserSnapshot) bool {
	return next.ProjectID == project && next.Revision > revision
}

func browserTabIndex(index, count int, key ui.Key) (int, bool) {
	if index < 0 || index >= count {
		return index, false
	}
	switch key {
	case ui.KeyHome:
		return 0, true
	case ui.KeyEnd:
		return count - 1, true
	case ui.KeyLeft:
		return (index + count - 1) % count, true
	case ui.KeyRight:
		return (index + 1) % count, true
	}
	return index, false
}

func updatedAddress(previous, address, next string) string {
	if address == previous || address == "" {
		return next
	}
	return address
}
