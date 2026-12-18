# 聊天富内容验收意图

对应 [日常替代审计](MYGO_PARITY.md) 的「Markdown、代码及复制」「文件树与变更检查」。以下是先从原版测试提取的行为约定，覆盖结果见审计表。

| 旧版用例 | 应观察的行为 | 原生检查 |
| --- | --- | --- |
| markdown-image | 项目小图也能打开，失败可重试，链接中的图片不同时打开两个目标 | 检查项目 ID、解码后的路径、请求次数、预览打开与关闭。外部图片不自动请求 |
| markdown-media | 本地 src 与 source 都经项目服务解析。拒绝不安全地址和错误类型，失败可重试。切换后旧请求不能开始播放 | 以假后端延迟媒体回包，检查 URL、MIME、过期和重试状态。必须显式播放 |
| markdown-diagram、mermaid-rendering、mermaid-standard | 写入期间不把半截图当成功结果，标签不会执行脚本或读取外部资源。渲染失败保留可复制源码 | 检查流式围栏、静态 PNG 的尺寸及非空像素、错误和主题切换，单列未支持图种 |
| mermaid-preview | 打开真实侧栏，同一图不重复建页，切换图表保留源码状态。展开、退出、关闭，切换会话丢弃旧标签 | 用键盘、点击和面板状态验证。按最小窗口、明暗主题、字号边界量取按钮矩形 |
| markdown-table-actions、markdown-table-literal-export | 导出的是所见单元格，换行、引号、制表符、反斜杠和竖线保持语义，流式未完成时禁止导出 | 比较各格式的实际内容，并检查保存、取消和失败分支 |

项目图片和音视频通过现有 readInlineImage、getWorkspaceMediaUrl 读取，不直接加载本地文件。预览、播放位置和缩放仅活在当前会话，不写入共享档案。Mermaid 只从 TS 返回静态图像，原生端保留源码。测试不访问真实项目、网络媒体、桌面窗口或用户剪贴板。

验收位置：`native/mygo-desktop/internal/app/markdown_media_test.go`、`markdown_diagram_test.go`、`markdown_table_test.go`、`fixture_test.go`，采集自 `native/mygo-desktop/internal/app/harness_test.go`；图表渲染与表格序列化分别在 `tests/mygo-bridge-diagram.test.ts`、`tests/mygo-bridge-changes.test.ts`。`node scripts/compare-mygo-ui.mjs` 每次从当前源码渲染两端，核对消息列、思考栏、展开正文、后续回复位置、输入框及像素差异，逐个检查悬停后五个按钮的可见像素。引用链接在两端渲染，原生回放点击并验证预览和解析次数。设置 `BINY_MYGO_SHOTS` 可保留截图和 JSON 报告。

## 聊天页交互验收补充（2026-12-18）

- 图片灯箱：缩放 25%–400%、适应窗口复位、左右旋转、下载图片；下载走 `dialog.save`，取消或失败不提示成功。
- 消息引用：用户/助手菜单生成 `referenceForMessage` 引用并插入输入框，或打开引用详情；拖动选中文字后出现“引用所选文字”，生成 `referenceCaptureSelectionQuote` 片段。
- 朗读回复：有 `Platform.Speak` 时显示朗读/停止按钮，切换或关闭时释放旧朗读。
- 聊天通知：`recipeReady` 可提取或忽略并写回 `setRecipeState`；`skillExtraction` 随阶段更新并在关闭后消失；个人助手等待授权会话可点击跳转。
