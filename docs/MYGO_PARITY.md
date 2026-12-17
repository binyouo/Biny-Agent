# MyGo 日常替代审计

2026-12-18，macOS arm64。本次对照基于同一工作树的 Electron 主进程、preload、React 界面和 MyGo Beta 源码，Git 基线为 `6c4e2a46`，包含工作树内的未提交改动。适用于当前本机构建，不代表已发布版本。

**结论**　已有默认档案的用户可以退出 Electron 主应用后，单独用 MyGo 试跑本地项目、对话、工具审批、终端、Git 提交、项目预览、扩展管理、跨应用导入、远程主机与基础远程配对；聊天已补齐项目图片、按需播放的音视频、Mermaid/信息图静态渲染、图表预览面板、表格复制导出和带完整差异的变更面板。依赖交互组件/Pattern、Quick Chat、全局快捷键、真实桌面授权、远程客户端窗口或完整手机远程控制的用户仍需保留原版。尚不具备全面替代条件。

## 三项优先工作

| 目标 | 本次改动和验证 | 仍需留意 |
| --- | --- | --- |
| 共用数据，避免意外执行 | 默认桌面档案复用原版项目、会话、配置、加密存储和锁。冷启动与打开历史只连接已有 Host。重复选择相同会话、未改动的草稿避免重复写盘。临时 HOME 下第二个实例返回 73，强制结束后可重开。停止测试 Host 后重新读取同一会话和工具目录，配置文件逐字节相同，模型请求没有增加，也没有新建 Host | 读取历史不等于整个档案只读。已有 Host 可继续执行任务。发送、改模型及需要运行时的操作仍可启动原有调度。原版的配置事务恢复和明文凭据迁移仍有效。此前观察到的 Magpie 和 MCP 配置差异未定位到唯一写入方，未再次用个人档案复现 |
| 完成常用聊天操作 | 补上回复版本切换、会话分支、回应、纯文本复制、用量及执行详情。分离重试 ID 和持久化回复 ID，防止连点。按偏好控制流式显示、思考、Markdown、单美元符号解析和链接。只更新发生变化的行。会话包导出后重新导入能独立打开。项目图片、音视频、Mermaid/信息图、表格复制导出和变更差异已有界面测试 | 分支复制整个会话，不能从任意历史位置截断分叉。交互组件、Pattern、数学排版等价、完整子代理检查器和长会话整窗性能仍有差距 |
| 独立安装运行 | 包内提供 Node、Electron 辅助进程、Host 和记忆服务入口，不依赖开发目录或已安装的 Biny。故意让旧版登记指向不存在的文件后，启动、读取记忆状态和本地模型发送仍可用，原登记内容未变 | 共享模式仍使用 Electron 的 safeStorage、实例锁和 Agent 浏览器。当前是本地临时签名的 macOS 构建，未公证。没有在全新机器验证原版 Keychain 授权和在线登录 |

## 核对方法

[完整协议清单](MYGO_IPC_AUDIT.md) 覆盖 `src/desktop/protocol.ts` 的全部 276 个桌面通道，其中同名引用 198、专用协议 16、原生路径 10、未检出 52。通道包含通知、配置和窗口操作，一个功能可能涉及多个通道。未检出也可能是内部复用，不以此推算完成率。额外检查了 `src/desktop/renderer/src/components`、`quickchat`、`remoteClient`、`threadBrief`、`src/desktop/bridge` 和 Go 生产代码，覆盖无独立 IPC 的渲染、输入和菜单。

下表的“实测”指自动化跑通所列路径，可能使用模拟模型、假钥匙串或测试窗口。“界面”指 Go 组件测试或真实适配器驱动的无窗界面。“源码”仅确认存在入口。“部分”和“缺失”以影响使用的缺口为准。Go 文件线索相对于 `native/mygo-desktop/internal`。

## 工作区与会话

| Electron 能力 | MyGo 现状与核对依据 | 差异或下一项验收 |
| --- | --- | --- |
| 启动、退出、断线重连 | 实测 · `host/environment.go`、`bridge`、`main.go`，真实签名包在临时 HOME 持锁，退出释放服务套接字 | 异常测试杀死共享适配器。未验证断电、磁盘写满和跨版本迁移 |
| 本地及空项目 | 实测打开项目。源码含新建、切换、重命名、置顶、拖动排序、移除、刷新、Finder、外部终端 | 移动项目、丢失目录及多工作树需实机验证 |
| Git 分支与隔离任务 | 实测 · `panels/git.go` 提供提交面板：状态、初始化仓库、分支切换、勾选文件提交、快进拉取、推送和文件预览；`app/titlebar.go` 和 `sidebar_view.go` 保留创建/切换分支及隔离任务入口 | Worktree 合并/移除、远端分支创建与冲突处理仍需实机验证 |
| 会话树与检索 | 界面 · 分页、展开、搜索、置顶、归档、改名、多选删除、个人主会话 | 未找到显式已读回写和交接入口，需验证跨端未读状态 |
| 分支、导入与导出 | 实测 · 复制后继续发送不影响父会话，Biny 包经保存和打开请求往返。界面处理取消和迟到的结果 | Claude Code 导出已接线，第三方格式和原生系统对话框全流程未逐一验证。跨应用批量导入另列 |
| 回复、队列与恢复 | 实测 · 普通发送、幂等回执、重连、流式停止、过期运行 ID。界面支持排队、插话、撤回及草稿 | 长时间休眠和弱网下多次切换需实测 |
| 编辑、重新生成、切换版本 | 实测 · `app/history_test.go` 和桥接端到端测试，前后切换无需新模型请求 | 使用持久化回复 ID，保存完成前隐藏对应操作 |
| 审批、追问与权限模式 | 实测 · 重连后批准只写一次，拒绝无写入，过期回答被拒绝。界面含单次、持续授权及确认 | 未穷举所有外部工具的风险确认与拒绝文案 |
| 输入、附件与快捷指令 | 界面 · 粘贴、拖放、图片缩略图、草稿恢复、文件与技能补全、模型及能力选择、斜杠命令 | 超大附件、输入法组合和系统分享菜单未实测 |
| Markdown、代码及复制 | 实测 · 基础 Markdown、原文切换、选择、链接、代码和差异、纯文本复制；项目图片与显式播放的音视频、Mermaid/信息图静态位图与预览面板、表格 CSV/TSV/Markdown 复制和保存/取消/失败分支、分块式文件链接卡片、`biny://` 本地引用/深链接与圣诞标记替换均有界面测试。表格复制同时提供 HTML 与文本。远程图片默认不加载 | **未完成**：公式未接 KaTeX（只显示 TeX 源）、Pattern 音乐块无播放器、安全 HTML 块/内联交互组件与 WidgetRenderer 未迁移、图片灯箱已补缩放、旋转、适应窗口与下载，缺拖动查看原图细节、媒体多 source/poster/波形未完整对齐、Mermaid 流式阶段不保留上次有效图且内嵌视图缺拖动。`app/markdown_table_test.go` 仍以嵌套 Markdown 渲染表格，流式更新会重建表格节点 |
| 执行记录、反应和用量 | 部分 · `app/message_actions.go`、`timeline.go` 和 `bridge_rows.go`，工具分组、详情、文件变更、表情、令牌与执行轨迹 | 轨迹以文本展示，缺少原版完整可视化、富工具卡片与逐项成本分析 |
| 子代理、目标、计划、待办 | 界面 · 任务行可打开子代理详情，读取 `task.read` 的执行记录、尝试列表和代理间消息；对话输入区上方显示目标、待办进度和计划节点，支持开始计划、批准验收、暂停/继续/清除目标 | 目标正文暂不支持直接编辑；尝试切换只读展示；完整任务树与 Worktree 控制仍缺 |
| 后台进程和恢复 | 源码 · `app/background.go` 提供日志、就绪状态和停止，运行时可重试 | 需长任务及崩溃后接管实测 |
| 文件树与变更检查 | 实测 · 文件树支持项目目录、筛选、隐藏文件、分栏拖动、文本/Markdown 预览；已补图片预览（缩放/旋转/适应窗口/重试）、音视频预览（延迟播放/重试/系统打开）、HTML 文件“运行页面”经 `htmlPreviewUrl` 新建浏览器标签；`panels/files_test.go` 覆盖这些路径。`app/changes_test.go` 验证变更汇总、写入/完成、改名删除、分段差异、过期修订和安全失败 | **未完成/薄弱**：二进制只读与 HTML 仍只有源码视图（不嵌入 iframe，符合安全取向）；项目预览启动/停止与预览入口可用性还不是 Electron 全部入口；文件树交互未含多选/拖放；引用面板缺反链、日期日历、原文索引和引用截图/摘录的完整入口 |
| 引用和资料 | 部分 · `panels/references.go` 支持搜索、解析、复制链接和加入对话 | 缺反链、日期日历、引用捕获、原文索引与深链接的完整路径 |
| 终端 | 实测 · 本机 PTY、输入输出、项目切换后恢复标签，见 `panels/terminal_live_test.go` | 原版终端标签不会迁入。多标签长期运行、应用重启后恢复需另测 |
| 项目浏览器与 Agent 浏览器 | 实测/部分 · 本机标签页保留 WebView 地址编辑/回车/搜索/Escape/标签键盘切换；共享模式环境页经 `browserAction`、`browserInspect`、`browserCapture`、`browserScreenshot` 接入 TS 管理的标签，按浏览器环境新建、收回浮动窗口并拒绝迟到快照；工具栏在 800×600、300 点面板、明暗主题和 10/13/32 字号下检查控件矩形与不重叠（`panels/browser_environment_test.go`） | 真实环境分区登录态、元素选取与截图回流仍需在共享运行时实机验证；本地与共享标签的页面显示方式不同 |
| 原生菜单、快捷键与系统集成 | 源码 · `main.go` 有新建、打开、聚焦、搜索、侧栏、设置、缩放、编辑和系统朗读菜单 | 全局快捷键、通知、深链接、窗口接力、原版语音交互及更新分发仍需核对 |

## 设置与桌面服务

`settings/pages.go` 登记 19 个页面，当前均有专属视图（含 Appshots 与 Computer Use）。页面能打开不等于所有系统服务和原生辅助程序都已在真实桌面授权下验证。

| 设置项 | MyGo 现状 | 差异或验收边界 |
| --- | --- | --- |
| 通用 | 界面 · 主题、字体、工具与视觉模型、Coding Agent、快速对话偏好 | 快速对话浮窗没有接入。系统权限状态有固定返回值，不能据此判断真实授权 |
| 模型供应商 | 实测 · 本地兼容服务保存、切换与发送，隔离钥匙串替身的保存、替换、删除 | OAuth、在线目录、真实钥匙串授权需单独验证 |
| 聊天偏好 | 界面 · 默认工具与技能、采样、压缩、权限、回复显示 | 富内容差异见上表 |
| Token 节省 | 界面 · 优化统计和调用详情 | 缺少独立 RTK 状态入口，未核对大样本统计 |
| 记忆 | 界面 · 记忆条目、检索、归档、整理、向量下载与重建。共享模式实测状态调用 | 删除向量模型、完整身份文档、长期索引恢复需补验 |
| 个人助手 | 界面 · 主会话、偏好、问候、权限与结果回报 | 未在真实档案触发自动任务，主动问候和后台日程需用到期样本验证 |
| 定时任务 | 界面 · 任务列表、创建、修改、移动、运行与记录 | 需验证多项目到期、休眠补跑及跨版本去重 |
| 技能 | 实测 · 读取真实内置技能清单和文件。界面含导入、范围、版本更新与回滚 | 外部下载和回滚需真实样本验证，自动提取卡片未对齐 |
| MCP 服务器 | 实测 · 本地 stdio 工具探测、新增、禁用、删除。界面含目录、登录、详情和重连 | 真实远程 OAuth 和注销未实测 |
| 插件 | 界面 · 目录、安装、范围、配置、启停、卸载。共享模式实测读取目录 | 未执行真实第三方包安装和升级，不将空目录读取计为安装成功 |
| 网络搜索 | 界面 · 引擎、超时及相关设置 | Cookie 管理和带登录态搜索需外部验收 |
| 浏览器 | 实测 · 创建、更新、重启保留、删除环境。界面含 Chrome 配对 | 管理接口只在共享模式提供，未验证真实个人登录态 |
| 远程访问 | 界面 · 手机连接开关、设备名称、中继/令牌、设备移除与远程控制策略、配对链接显示/复制/重新生成；配对二维码经 TS `pairingCode` 为当前连接生成并在换码/断开后丢弃旧结果（`settings/remote_client_test.go`、`mygo-bridge-pairing`）；远程客户端连接设置支持打开/记住主机与确认移除；远程主机添加、SSH 配置候选、测试连接、移除、浏览目录并打开为项目。共享模式复用 Electron 加密存储持久化 | 真实中继与手机扫码需实机确认；远程客户端窗口需随共享模式打包验证，完整手机远程控制尚未接入 |
| Appshots | 界面 · `settings/page_native.go` 提供热键/目标、立即截图、预热重试与状态显示；`app/appshots.go` 处理截图事件、固定目标草稿、附件上限、窗口隐藏恢复和焦点归还；共享运行时测试验证设置往返 | 真实全局热键监听、权限授权和系统级截图尚未在真机验证；原生 helper 的失败提示与降级路径需补实测 |
| Computer Use | 界面 · `settings/page_native.go` 提供状态、启用/暂停/继续/接管/停止、逐应用授权、权限检查与测试；`app/appshots.go` 处理 `computerNavigate` 画中画返回会话；共享运行时测试覆盖状态/设置与非法控制拒绝 | 真实辅助功能/屏幕录制授权、桌面输入、实时预览画面和原生 helper 的完整生命周期尚未真机验收 |
| 隐私脱敏 | 界面 · 配置、审计概览、详情与清空 | 未用真实秘密测试外发，仍应遵循原版隐私策略 |
| Computer History | 界面 · 启用开关、运行状态与会话统计、系统权限申请、排除应用列表、存储/OCR/采集参数、历史搜索、今日报告和清除数据 | 适配器尚未接入屏幕采集与输入监听，只保存设置；快照预览、每日记忆和线程简报未接入 |
| 导入 | 界面 · Claude Code/Codex/ChatGPT 来源预览、目标项目与条目勾选、导入、自动同步开关/范围调整/立即检查、导入历史 | ChatGPT 文件选择依赖窗口请求；真实第三方样本的导入与同步待复验 |
| 关于 | 源码 · 版本和项目链接 | 未验证签名公证、自动更新及回退 |

## 性能与复验

Apple M4 上对同一份 `BenchmarkTimelineAppend` 运行三次，每次 200 ms，取中位数。旧实现用 Go overlay 仅还原本次改动前的 `applyTimeline`。每轮向固定短文本追加一个字符并还原文本，历史行数固定。数据只反映 Go 状态更新，不含窗口绘制、长文本拼接增长、跨进程传输或模型延迟。

| 历史行数 | 改动前 | 改动后 | 每次分配的字节数 |
| --- | ---: | ---: | ---: |
| 40 | 1,920 ns | 221.6 ns | 2,117 → 5 |
| 10,000 | 383,656 ns | 249.1 ns | 665,926 → 5 |

从仓库根目录运行以下命令。共享测试在临时 HOME 内使用故意失效的原版登记，端到端测试使用本地模型。界面演练 `TestLiveTour` 还需要已填充的沙箱和会话 ID，默认跳过。

```sh
node scripts/audit-mygo-parity.mjs --check
CC=/usr/bin/clang pnpm mygo:build
codesign --verify --deep --strict 'out/mygo/Biny MyGo Beta.app'
BINY_MYGO_TEST_RUNTIME="$PWD/out/mygo/Biny MyGo Beta.app/Contents/Resources/runtime" node scripts/run-tests.mjs mygo-bridge
cd native/mygo-desktop
CC=/usr/bin/clang go tool mygo vet .
BINY_MYGO_TEST_PTY=1 CC=/usr/bin/clang go test -race -p 1 ./...
go test ./internal/app -run '^$' -bench BenchmarkTimelineAppend -benchmem -benchtime=200ms -count=3
```

## UI 对照修复批（2026-12-18）

对照 TS Electron UI 逐页检查后修复：

- Computer History：数字输入支持 0、按范围截断、禁用态跟随总开关；范围参数对齐 TS；排除应用改为从 `activityApplications` 选择；补最近会话列表；轮询改为 `activitySnapshot(false)` 并订阅 `activityEvent`。
- 导入：普通重导入沿用已保存的同步选择；同步选择允许保存空集合；按钮在仅保存选择时允许 0 项；同步范围调整会锁定并复用原选择。
- 远程访问：仍有远程项目使用的主机禁用移除并提示原因；配对链接二维码随连接生成，换码或断开后丢弃旧结果；补远程客户端连接设置与记住主机。
- 浏览器设置：断开连接/重新配对前确认；显示扩展目录；补齐操作结果提示；本机地址输入支持 Esc 还原且不被导航事件覆盖。
- 网络搜索：补 Google/小红书设置入口、Cookie 导出/导入/清除和任意网站登录。
- 插件：全局范围操作刷新全部项目能力，只有项目范围刷新当前项目。
- MCP：单行参数按空白拆分，多行参数逐行 trim 并过滤空行。
- 模型：点击显示密钥时通过 `readModelApiKey` 读取已保存密钥；视觉模型候选项过滤不可用连接。
- 文件预览：支持图片内联预览（含 SVG）、缩放/旋转/适应窗口、音视频延迟播放与重试、HTML“运行页面”。
- 计划/目标/待办：目标可编辑、显示用量不完整/证据；计划按任务分组、显示依赖、评审返工反馈、验收 cwd 与 CLI 命令；运行时变更加并发保护。
- 子代理：切换尝试时清空旧执行正文，失败后提供“重新读取”。
- 通用系统权限：移除对不存在的 `computer.diagnostics`/`computer.accessibility` 桌面方法调用。
- 工作区：预览 HTML 入口在停止/重开后保留；浏览器地址输入可 Esc 还原；提交面板在窗口激活时刷新；补充提交（⌘⇧G）与浏览器（⌘T）快捷键。
- 引用补全：发送合法 IANA 时区，避免 `Local` 时区导致 `referenceSearch` 失败。

## 交互补齐批（2026-12-18 续）

- 对话状态条：项目目录不可用时提供“打开其他项目”；会话冲突时提供“刷新状态”与“创建聊天分支”；运行时错误提供“重试”与“打开其他项目”；暂停任务提供“继续”与“打开其他项目”。
- Computer Use：撤销应用授权前显示确认对话框并说明严格审批影响，取消不写入。
- Appshots：辅助功能/热键不可用时显示权限说明并提供“打开辅助功能设置”，点击会申请辅助功能并重新预热监听；补充排除应用、权限、截图过期、预算超限和断线错误文案。
- 表格：复制菜单补充 Markdown 格式，与 CSV/TSV 及保存导出保持同一所见单元格序列化。
- 图表：Mermaid/信息图内嵌卡片增加“复制图表代码”，保留展开预览面板与保存入口。
- 导入：预览/同步范围/历史、模型供应商、远程访问与浏览器环境的按钮交互由上述测试覆盖。

## 聊天页补齐批（2026-12-18 续）

- 消息操作：用户消息新增“更多消息操作”菜单（复制为 Markdown、复制为纯文本、复制整个会话、引用消息、查看引用来源）；助手回复菜单补充复制为 Markdown、复制为纯文本、引用消息、查看引用来源，并保留执行详情、用量、重试与版本切换。
- 本地引用：从消息生成 `referenceForMessage` 引用插入输入框，或通过 `referenceForMessage` + `referenceResolve` 打开右侧引用详情。
- 选中文字引用：消息列表按消息建立 `Selectable` 共享选择区与 `markdown.CopyData`；拖动选中文字后显示“引用所选文字”，经 `referenceCaptureSelectionQuote` 生成引用片段。
- 朗读回复：回复动作新增“朗读回复/停止朗读”，通过原生 `say` 朗读；切换消息、停止或关闭应用会结束旧语音。
- 图片预览：聊天图片灯箱补充缩小、放大、适应窗口、左右旋转和下载图片（保存前解码 data URL）。
- 聊天提示：桥接转发 `recipe.ready` 与 `skill_extraction.updated`，界面提供“提取/忽略此提示”和技能提取进度卡片（进行中、完成、失败、关闭）。
- 待授权汇总：个人助手视图下汇总其他项目 `waiting_permission` 会话，点击直接跳到对应会话处理授权。
- 会话上限：接近本地大小上限时显示写入量与事件数提示，可“分叉新会话”或忽略当前提示。
- 目标详情：目标条新增“查看完整目标”，展开显示完整目标正文与证据摘要。
- 回归测试：`internal/app/message_interactions_test.go`、`chat_notices_test.go`、`plan_test.go`。

## 适配修补批（2026-12-18 续）

- 思考/执行活动宽度：由固定 484px 改为对应 Electron `.chat-activity` 的 36em，随字号缩放（10/13/32）并以对话内容宽度为上限；子项宽度同步跟随，修复“思考”区域与消息列不对齐。
- 用户消息气泡：对齐消息时间线顶部间距、24px 圆角、1.5 行高和正常字重；右侧工具条让位改为 50px，气泡右缘与基线一致。
- 导入历史：每条历史改为可展开/收起卡片，默认只显示来源、时间与已导入数量，展开后查看目标项目与逐项结果，和原版 `<details>` 行为一致。
- 技能导入：补“导入已有 (n)”弹窗，支持逐项勾选、已选数量、取消与“导入已选”，并写回 `skillImportExisting`。
- 回归测试：`TestActivityWidthScalesWithFont`、`TestImportsPage`、`TestSkillImportDialog` 与 UI 几何基线对比。

## 与原版的主要未完成/薄弱项

按影响排序，以下项不能按“已对齐”验收：

1. **富内容渲染仍有缺口**：数学公式无 KaTeX、Pattern 音乐块无播放器、安全 HTML 块与内联组件/WidgetRenderer 未迁移；Mermaid/信息图只做静态位图，流式预览、拖动与 SVG/PNG 导出菜单未完整；图片灯箱无下载与原图缩放拖动；音视频多源回退、poster、波形与进度控制不及原版。
2. **表格与图片/媒体实现仍有体验差距**：表格流式更新重建节点、复制 HTML 与单元格富文本样式只做到基础表格；文件预览媒体控制较原版精简（无波形、字幕、倍速等）。
3. **桌面系统能力**：Appshots/Computer Use 仅完成界面与桥接，真实全局热键、权限、系统截图/输入、实时预览未真机验收；Quick Chat 浮窗、全局快捷键、托盘/通知、系统权限真实状态尚未接入。
4. **Computer History**：只有设置与报告界面，屏幕采集、OCR、输入监听和快照/简报未接入。
5. **浏览器与远程**：共享环境页主要依赖 Electron 浮窗，收回后无实时画面；本地 WebView 与共享标签的显示/交互仍不统一；Cookie 导入导出、真实扩展配对、远程客户端窗口与完整手机远程控制未完成验收。
6. **Worktree 与 Git 高级操作**：Worktree 合并/移除、远端分支创建与冲突处理缺失；提交面板仅覆盖基础状态/提交/拉取/推送。
7. **引用与搜索**：引用面板缺反链、日期日历、原文索引、深链接跳转完整路径与摘录入口；本地深层操作（任务树、会话分支截断）不完整。

## 下一轮优先级

1. 补齐 Appshots 与 Computer Use 的原生组件接入（或明确降级说明），并接通 Computer History 的屏幕采集与输入监听。
2. 补齐 Quick Chat、全局快捷键、托盘/通知和系统权限状态，让 MyGo 能独立替代原版日常入口。
3. 继续补富内容渲染（交互组件、Pattern、数学排版等价）、Worktree 管理、远程客户端窗口与完整手机远程控制；最后在无开发工具的机器验证钥匙串、升级和分发。

## 本轮续推进记录

- 桥接桌面接口的发送方校验改为信任 MyGo 适配器这一唯一界面进程，远程访问、个人助手、项目预览和导入等原先会被“主窗口”校验拒绝的接口现在可用；共享模式远程访问接入 Electron 加密存储持久化。
- 新增 Git 提交面板、浏览器内项目预览控制、跨应用导入页、远程访问页、Computer History 页、目标/待办/计划条和子代理执行记录弹窗。
- 新增对应 Go 测试：`internal/panels/git_test.go`、`preview_test.go`，`internal/settings/page_imports_test.go`、`page_remote_test.go`、`page_activity_test.go`，`internal/app/plan_test.go`、`task_test.go`。
- 聊天渲染：补齐项目图片与音视频（`markdown_media_*`）、Mermaid/信息图沙盒渲染与预览页签（`markdown_diagram.go`、`panels/rendering.go`、`bridge/diagram.ts`）、表格复制/导出与流式禁用（`markdown_table.go`）、会话变更摘要与分段读取（`app/changes.go`、`bridge/changes.ts`）。
- 服务与工作区：远程配对二维码与远程客户端设置（`settings/remote_client.go`、`bridge/pairingCode.ts`）、共享模式浏览器环境页/检查/截图/附加/收回浮窗（`panels/browser_state.go`、`panels/browser.go`）。
- 界面回归：`tests/fixtures/mygo-ui` 固定数据与 Electron 基线；`scripts/compare-mygo-ui.mjs` 对比几何和像素差，几何阈值内通过（像素差约 2.5% 仅供参考）。打包运行时已跑通 `mygo-bridge` 全部 7 个测试文件（含图表渲染、共享模式与端到端）。
- 继续补齐：文件面板图片/音视频预览、HTML「运行页面」、聊天文件链接卡片、`biny://` 本地引用与 compose/session/settings 深链接、圣诞标记替换、表格复制的同时写入 HTML 剪贴板，以及相应 Go 界面测试。

复验命令（在仓库根目录运行，本机 `PATH` 的 `clang` 不可用时加 `CC=/usr/bin/clang`）：

```sh
node scripts/audit-mygo-parity.mjs --check
CC=/usr/bin/clang node scripts/compare-mygo-ui.mjs
cd native/mygo-desktop
CC=/usr/bin/clang go tool mygo vet .
CC=/usr/bin/clang go test ./... -count=1
CC=/usr/bin/clang go test ./internal/app -run 'TestChatDiagram|TestChangeRevisionAndFilter|TestTable|TestStreamingTable|TestChatFixture|TestChatGeometry' -count=5
CC=/usr/bin/clang go test ./internal/panels -run 'TestBrowser|TestRendering|TestPreview' -count=5
CC=/usr/bin/clang go test ./internal/settings -run 'TestRemote|TestPairing' -count=5
node scripts/run-tests.mjs mygo-bridge-changes
node scripts/run-tests.mjs mygo-bridge-pairing
```
