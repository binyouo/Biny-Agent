# 聊天富内容验收意图

对应 [日常替代审计](MYGO_PARITY.md) 的「Markdown、代码及复制」「文件树与变更检查」。以下是先从原版测试提取的行为约定，覆盖结果见审计表。

| 旧版用例 | 应观察的行为 | 原生检查 |
| --- | --- | --- |
| 行内及块级数学公式 | KaTeX 公式跟随主题和字号，流式未结束时保留原文 | 两端同一条消息，Electron 量取笔画范围，MyGo 使用打包的 KaTeX 渲染器。检查两端文字覆盖、整段高度、透明通道、无效 TeX 回退、请求合批和迟到结果。原生测试用双色图验证窄窗口能滚到公式末端，重复的表格公式只请求一次并逐行检查像素和 CSV |
| HTML、WidgetRenderer、Strudel、Tidal | HTML 只呈现原生文字。可视化只在工具结果完整成功时启用交互。音乐等待用户点击 | `markdown_embeds_test.go` 检查工具状态更新、两种围栏、原文和 HTML 过滤。`mygo-bridge-embeds.test.ts` 在 Electron 沙盒和 MyGo 隐藏窗口的 WebKit 中验证隔离来源、脚本交互和播放器初态。未播放音频 |
| 卡片宿主操作 | 只有确认后才能追加草稿或打开链接。切换会话、过期消息和连续更新不能触发旧操作 | 同一份工具结果分别送入 Electron 的 WidgetRenderer 与打包的 MyGo 沙盒。对拍两端 468 × 128 的内容区，检查标题、进度条和按钮。Electron 点击实际控件，WebKit 核对真实视口和动作。Go 组件另测草稿保留、不发送、外链确认、重试、非法链接和连续刷新 |
| 脚本和内部调用 | 默认折叠，逐项展示参数、状态、耗时、结果和错误。返回值与标准输出可分别复制 | 两端从同一条历史记录展开脚本和子调用，核对正文、时间线、内部调用框、后续回答及整屏截图。Go 另测 Esc、逐项复制、过期详情、无明细记录和补丁分类。历史投影测试覆盖同名并发调用和回复版本 |
| 引用和日期 | 点击后定位原文，保留原文的连续选区。日期展开前后均无隐式日历访问 | 两端点击同一链接后核对日期弹窗边界、分组和整屏像素。打包测试查询落盘消息。Go 测试覆盖旧页、过期回包、跨会话、高亮清除、索引取消和日历按钮。选区覆盖代理对及重复文字。两端点击同一消息链接两次，再单独验证后台结论“回复自”按钮。原生测试另覆盖滚回底部后立即重新定位、离开再返回时丢弃旧草稿请求 |
| markdown-image | 项目小图也能打开，失败可重试，链接中的图片不同时打开两个目标 | 检查项目 ID、解码后的路径、请求次数、预览打开与关闭。外部图片不自动请求 |
| markdown-media | 本地 src 与 source 都经项目服务解析。拒绝不安全地址和错误类型，失败可重试。切换后旧请求不能开始播放 | 以假后端延迟媒体回包，检查 URL、MIME、过期和重试状态。必须显式播放 |
| markdown-diagram、mermaid-rendering、mermaid-standard | 写入期间不把半截图当成功结果，标签不会执行脚本或读取外部资源。渲染失败保留可复制源码 | 检查流式围栏、静态 PNG 的尺寸及非空像素、错误和主题切换，单列未支持图种 |
| mermaid-preview | 打开真实侧栏，同一图不重复建页，切换图表保留源码状态。展开、退出、关闭，切换会话丢弃旧标签 | 用键盘、点击和面板状态验证。按最小窗口、明暗主题、字号边界量取按钮矩形 |
| markdown-table-actions、markdown-table-literal-export | 导出的是所见单元格，换行、引号、制表符、反斜杠和竖线保持语义，流式未完成时禁止导出 | 比较各格式的实际内容，并检查保存、取消和失败分支 |

项目图片和音视频通过现有 readInlineImage、getWorkspaceMediaUrl 读取，不直接加载本地文件。预览、播放位置和缩放仅活在当前会话，不写入共享档案。Mermaid 只从 TS 返回静态图像，原生端保留源码。测试使用隔离项目和测试窗口，不读取用户桌面、网络媒体或真实剪贴板。

验收位置：`native/mygo-desktop/internal/app/markdown_media_test.go`、`markdown_diagram_test.go`、`markdown_table_test.go`、`fixture_test.go`，采集自 `native/mygo-desktop/internal/app/harness_test.go`；图表渲染与表格序列化分别在 `tests/mygo-bridge-diagram.test.ts`、`tests/mygo-bridge-changes.test.ts`。先运行 `pnpm mygo:build` 生成隔离运行时，再运行 `node scripts/compare-mygo-ui.mjs` 现场渲染两端，核对消息列、思考栏、展开正文、后续回复位置、输入框及像素差异，逐个检查悬停后五个按钮的可见像素。长提问场景用两组交替的思考和命令，检查四个阶段的顺序、展开详情及后续回复位置。引用链接在两端渲染，原生回放点击并验证预览和解析次数。设置 `BINY_MYGO_SHOTS` 可保留截图和 JSON 报告。

## 聊天页交互验收补充（2026-12-18）

- 图片灯箱：缩放 25%–400%、适应窗口复位、左右旋转、下载图片；下载走 `dialog.save`，取消或失败不提示成功。
- 消息引用：用户/助手菜单生成 `referenceForMessage` 引用并插入输入框，或打开引用详情；拖动选中文字后出现“引用所选文字”，生成 `referenceCaptureSelectionQuote` 片段。
- 朗读回复：有 `Platform.Speak` 时显示朗读/停止按钮，切换或关闭时释放旧朗读。
- 聊天通知：`recipeReady` 可提取或忽略并写回 `setRecipeState`；`skillExtraction` 随阶段更新并在关闭后消失；个人助手等待授权会话可点击跳转。

打包回放还会在 `tour/` 下生成 11 张 1480 × 920 的原生截图。CI 在回放完成后运行 `scripts/check-mygo-tour.mjs`，检查文件完整性、尺寸、空白画面和未切换页面。页面内容由 `TestLiveTour` 的文字与交互断言检查。这些截图只覆盖 MyGo，不计入双端对拍数量。
