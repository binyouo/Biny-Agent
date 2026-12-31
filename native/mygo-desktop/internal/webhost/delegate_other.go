//go:build !darwin

package webhost

import "errors"

const userAgentSuffix = ""

type delegateState struct{}

func attachDelegate(*page) *delegateState { return nil }
func detachDelegate(*page)                {}
func disableWebRTC(*page)                 {}
func pageTitle(p *page) string            { return "" }
func committedURL(p *page) string         { return p.view.Page().URL() }

func answerDialog(*page, string, bool, string) error {
	return errors.New("这个系统的网页弹窗由系统显示，不能代为回答")
}

func history(*page) []map[string]string { return []map[string]string{} }

// 这些权限只在 macOS 上需要用户授予。
func permissions() map[string]any {
	return map[string]any{"screenRecording": true, "accessibility": true}
}
