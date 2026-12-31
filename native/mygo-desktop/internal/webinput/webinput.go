// Package webinput 把鼠标、键盘和文字作为真实的用户输入送进系统网页视图，网页收到的事件 isTrusted 为真。
// 不移动用户的光标，也不抢走键盘焦点。
//
// Adapted from Alma (https://github.com/yetone/alma), MIT License. See THIRD_PARTY_NOTICES.txt.
package webinput

import "errors"

// Kind 是输入的种类。
type Kind int

const (
	MouseMove Kind = iota
	MouseDown
	MouseUp
	Wheel
	KeyDown
	KeyUp
	InsertText
)

// Event 与调试协议的 Input 命令一致：坐标从网页视图左上角算起，Modifiers 为 1 Alt、2 Control、4 Meta、8 Shift。
type Event struct {
	Kind           Kind
	X, Y           float64
	DeltaX, DeltaY float64
	// Button 为 0 左键、1 右键、2 中键。Buttons 是移动时按住的键，按位 1 左、2 右、4 中。
	Button, Buttons, ClickCount int
	Modifiers                   int
	Key, Code, Text             string
	Repeat                      bool
}

// ErrUnsupported 表示这个系统的网页视图不能这样输入。Windows 的 WebView2 用调试协议。
var ErrUnsupported = errors.New("这个系统的网页视图不支持原生输入")
