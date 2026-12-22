# MyGo 系统服务回归约定

先确定事件对应的状态，再让窗口读取状态。以下约定取自原版设置、聊天草稿和服务测试。

| 原版依据 | 行为意图 | 可观察结果 |
| --- | --- | --- |
| SettingsComputerUse、computerUseService | 打开设置只读状态。显式检查才探测辅助功能和屏幕录制；暂停、恢复、接管、停止、预览和日志取后端返回值 | 打开页面没有诊断调用；操作只发一次，未成功时开关保持原值。锁屏与睡眠暂停控制 |
| SettingsAppshots、appshots-settings-ui、computer-use-appshots-settings | 只改动选中的字段，快捷键是否生效取决于监听状态。截图目标可切换当前或新对话 | 目标更新不覆盖快捷键，未启动监听不能显示为已启动 |
| App、appshot-draft-capacity-pure | 开始截图时固定草稿，按事件 ID 消费一次；附件上限同时计算上传中项 | 切换会话仍写入原草稿；失败、重复或已满不新增附件；只把附件引用传回 Go |
| SettingsRemoteAccess | 已连接才显示本机生成的二维码，换码或断开后旧结果失效 | 两次请求逆序完成时只显示新码，不把密钥写入提示或日志 |
| SettingsRemoteClient、DesktopRemoteClientService、remoteClientWindow | 用配对链接或已保存主机打开独立的原生窗口，同时只连接一台电脑；加密存储不可用时不能记住主机 | 打开成功后清空输入，失败保留；移除需确认，启动恢复使用后端保存的选择 |

在本地无窗测试使用模拟后端。共享运行时测试使用临时 HOME，不发送真实桌面输入、不触发辅助功能授权、不连接外部主机。

## 协议与边界

原版的 `computerIpc` 与 `appshotsIpc` 独立于 `desktopIpc`。前两者分别在 `src/computer/protocol.ts` 和 `src/computer/appshotsProtocol.ts` 定义；`src/desktop/bridge/nativeIpc.ts` 仅为已有 `desktop` 请求登记这两组方法的名称，保留通道、方向、顺序、参数校验和服务回执。只在共享模式注册。画中画返回聊天和截图生命周期作为 `computerNavigate`、`appshotsEvent` 事件逐条送达，不能按最后一条覆盖。手动截图通过 `window.hide` 与 `window.show` 反向请求隐藏、恢复 MyGo 窗口；助手异常退出也恢复窗口。没有向页面开放新 IPC。

```sh
node scripts/run-tests.mjs appshots-consumption-ownership
node scripts/run-tests.mjs computer-use-service-preview-lifecycle
(cd native/mygo-desktop && go test ./internal/app ./internal/settings -run 'Test(Appshot|ComputerControls|NativeSettings)' -count=5)
```
