package settings

// 桌面控制和应用截图由独立签名的组件提供，通过原版专用通道调用。
const computerDiagnostics = "computerDiagnostics"

const (
	screenRecording = "screen-recording"
	accessibility   = "accessibility"
)

// grant 引导用户授权，结束后执行 after 重新读取状态。
func (c *Center) grant(kind string, after func()) {
	c.GrantPermission(kind, func(err error) {
		if err != nil {
			c.Fail(err)
		}
		after()
	})
}
