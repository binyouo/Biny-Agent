# 开发与文档规范

从当前任务和真实入口出发，确认预期、现状及验证方式。安装、测试命令与发布流程见[贡献指南](../CONTRIBUTING.md)，用户资料见[文档索引](README.md)。

## 文档维护

- 当前行为以源码、配置和运行结果核对。预期来自任务要求、受支持的公开接口或协议及已有行为测试。发现实现和预期不一致时，先说明差异。
- 只有公开操作、配置、接口、输出或限制发生变化时，才更新面向使用者的文档或命令帮助。专题按使用任务组织，保留必要的示例、边界和源码入口。已有说明直接更新，无需为每个功能另建规格、维护登记表或同步本地契约。
- 设计提案留在对应任务、Issue 或 PR。值得长期保留的设计决定写在负责模块已有的说明或注释中，说明决定及约束。历史笔记用于定位和追溯，读取后仍需用当前证据核对。
- `docs/` 收录公开文档与配套资料。新增专题放在根目录，更新索引和 `.gitignore` 放行名单。项目首页保留定位、主要能力和最短上手入口。

## 实现范围与必要性

沿正常入口交付最小闭环，复用现有职责与校验。新增重试、回退、兼容分支、校验或配置，应由实际需求、已有契约或已复现的问题支持。模块拆分按依赖和业务职责决定。涉及跨模块状态和副作用时，明确谁写入、谁读取，以及失败后如何恢复。

修复从报告中的入口和前置状态开始，追踪调用、状态读写和副作用，直到可观察结果。判断、标识、数据结构或时序变更时检查相关调用方、持久化副本和相邻分支。同一根因一并修复，其他问题留给各自任务。验证从最小稳定入口开始，涉及装配、协议、持久化或恢复时覆盖对应真实链路。详见[行为变更](../CONTRIBUTING.md#行为变更)。

交付前移除本次改动中的重复说明、分支和抽象。只有某项设计是否必要存疑且实验能帮助判断时，才在可恢复的改动或隔离副本中移除它，运行最小相关检查并比较结果。不得用削弱断言证明简化可行。交付说明删留依据和未验证边界。

### 界面入口与工具展示边界

- 工具栏、能力菜单和设置只展示用户需要在此作出的选择。按任务意图命名和分组，自动编排、等待与配套操作默认由系统处理。实现细节和低频诊断放到对应详情。
- 区分工具目录、本轮模型可调用工具、用户选择和实际执行记录。权限请求、失败和恢复入口在发生处呈现。
- 合并或隐藏入口前，验证自动、全部、不使用和手选模式的执行链路、必要配套工具及存量选择，保留已有授权边界。视觉与交互由用户人工验收。

### 按用途加载与刷新

- 从场景和可接受的数据时效判断读取范围。有可用快照时先显示，必要时后台刷新。摘要、列表、详情各取所需，局部操作避免加载全量项目、历史或配置。首次读取未完成时提供加载状态。
- 由对应数据所有者保存快照，按消费范围区分缓存。根据写入、失效、合理有效期或用户操作刷新，合并同范围重复读取。页面重进或窗口聚焦只在业务需要时触发刷新。
- 按影响范围验证首次读取、复用、失效、范围切换和刷新失败。必要时核对请求次数、数据范围及聚合成本。

## 故障与资源边界

- 区分不存在、合法空值、读取失败、损坏和不支持的格式。读取失败时保留原数据，已有只读快照可继续展示并标明时效。权限、额度等控制数据无法确认时拒绝依赖它的操作。
- 外部格式以官方类型、文档或真实样本为准。核对类型、单位、默认值和失败表示。适配边界转换已知错误并保留未知错误，分别处理鉴权失败、额度耗尽、限流和取消。
- 异步结果归属发起它的请求、会话、账号或版本。切换、取消、清空或释放后的结果不得覆盖新状态。超时、信号、退出码和外部副作用分别确认。并发写入和重试须保持事务与幂等边界。
- 启动用户安装的程序（`git`、`gh`、`npx`、外部 Agent）时使用 `src/utils/programs.ts`。Windows 按名字启动时先找工作目录，项目里的同名文件会被运行；npm 安装的命令在那里是 `.cmd`，不能直接启动，取消时也要连子进程一起结束。
- 临时文件写好后用 `src/utils/fs.ts` 的 `moveIntoPlace` 换到目标位置，目录落盘用 `syncDirectory`。Windows 上只要有程序正读着目标文件，直接改名就会失败，对目录 `fsync` 则一定失败。
- 创建进程、任务、定时器或订阅的一方负责释放。取消后等待需要确认的资源退出或排空，设置明确的超时和失败结果。逐项释放独立资源并报告清理错误。
- 测试使用隔离目录、动态端口或独立命名空间。失败和超时后也要回收派生进程，恢复进程状态，再移除临时资源。测试启动的 detached Memory owner 须主动关闭并确认退出，自停仅用于异常收尾。

## MyGo 桌面版

`native/mygo-desktop` 是 Biny 唯一的桌面界面，支持 macOS 和 Windows，用 Go 和 MyGo 原生绘制，应用名和标识符与旧的 Electron 版相同，安装在同一位置时会直接替换。React 界面和 Electron 窗口已经移除，不要再加回网页界面。`src/desktop/electron/main` 保留为桌面端的后台服务，由适配器和 Runtime Host 使用；Electron 本身只作无界面的辅助进程随包分发。界面在 macOS 上经标准输入和一条继承的管道、在 Windows 上经只允许当前用户访问的命名管道连接 `src/desktop/bridge` 适配器，由适配器使用现有的 Runtime Host；Agent、权限、会话和记忆仍由 TypeScript 核心负责，界面不直接读写这些数据。

- `pnpm mygo:shared` 直接使用 Biny 的默认桌面档案、项目、会话、模型与加密凭据。开发版和正式版共用单实例锁，切换前请使用 ⌘Q 完全退出另一个。设置或会话的修改会直接保留。加载项目和历史记录时只连接已有 Host，发送消息等需要启动 Host 的操作仍会运行原有自动任务。共享模式使用包内 Electron 辅助进程，提供实例锁和 safeStorage。启动、Host 和记忆服务均不依赖已安装的 Biny。打包版每次启动都把自己登记到 `desktop-host.json`，供 TUI 和 CLI 唤起后台服务；开发运行不改登记。
- 打包版默认共享，界面偏好和窗口位置保存在 `~/Library/Application Support/Biny/native`。设置自定义数据目录或指定 `BINY_MYGO_MODE=isolated` 时隔离，使用包内 Node、独立数据目录（默认 `Biny Isolated`）和 Keychain 服务。共享模式会执行配置恢复与凭据迁移，不能当作只读查看器。
- 工作区终端使用本机 Shell，每个项目保留自己的标签页。项目浏览器使用 WebKit，登录状态按项目隔离。共享模式的 Agent 浏览器、网站登录和 Chrome 配对由 Electron 处理，与项目浏览器分开。
- `pnpm mygo:dev` 启动开发窗口。首次运行会构建适配器，之后修改 Go 源码会重新编译并重启窗口。TypeScript 或运行依赖改动后，停止开发进程并执行 `pnpm mygo:dev --rebuild`。默认使用独立的 `Biny Dev` 数据目录和 `com.biny.isolated.dev` 钥匙串服务。
- `pnpm mygo:build` 构建 `out/mygo/Biny.app`。加 `--dmg` 会在 `out/mygo/release` 生成安装包，可用 `node scripts/verify-mygo-dmg.mjs <dmg>` 验证，验证时会短暂打开一个使用临时数据的窗口。`--runtime-only` 更新 `out/mygo/runtime` 和同级的 `electron`，缺少对应架构的 Electron 时需先安装匹配的依赖。构建需要 Go 1.27.3，`go.mod` 固定版本，Go 工具链会自动选用。
- 开发时先更新运行依赖，再进入 `native/mygo-desktop` 执行 `BINY_MYGO_RUNTIME=<仓库>/out/mygo/runtime BINY_MYGO_DATA_DIR=<临时目录> go run .`。使用不同的隔离目录可以与已打开的 Biny 同时运行。
- Windows 版在 Windows 上用同样的 `pnpm mygo:dev`、`pnpm mygo:build` 开发和构建，运行时含原生模块，不能从 macOS 交叉打包。加 `--installer` 会在 `out/mygo/release` 生成未签名的安装程序，可用 `node scripts/verify-mygo-setup.mjs <setup.exe>` 验证安装、启动和卸载，本机已装有 Biny 时会拒绝运行。
- 普通 Node 在 Windows 上没有可持久保存凭据的位置，因此 Windows 打包版默认使用共享模式，由包内 Electron 加密保存；指定 `BINY_MYGO_MODE=isolated` 时模型凭据只能来自环境变量。Computer Use、Appshots、屏幕文字识别、日历和导入浏览器登录态依赖 macOS 接口，在 Windows 上不提供。截取窗口仍可用，但不能自动查找画面里的邮箱，需要自行打码。
- 外观取值集中在 `internal/kit`：高度用 `Lift`、`Float`、`Modal`，滑块用 `ThumbShadow`，浮层用 `Floating` 配 `Material(Glass{})`，每组动作里最主要的一个用 `PrimaryFill`。玻璃等半透明底上的悬停用 `HoverTint`。新界面直接复用，不另写阴影和弹簧参数。界面测试用 CPU 绘制，玻璃会显示为实色，真实效果要在窗口里看。
- 平台差异集中在 `internal/kit/platform.go`、`internal/host`、`internal/bridge/link_*.go` 和 `speech_*.go`。在 macOS 上可用 `CGO_ENABLED=0 GOOS=windows go vet ./...` 检查 Windows 版能否编译。
- 界面测试在同一目录执行 `go test -race ./...`，适配器测试执行 `node scripts/run-tests.mjs mygo-bridge`。后者启动真实 Host，模型与 Keychain 使用本地替身。
- 验证打包版时使用 `BINY_MYGO_TEST_RUNTIME="$PWD/out/mygo/Biny.app/Contents/Resources/runtime" node scripts/run-tests.mjs mygo-bridge`，会额外用临时 HOME 测试共享模式。`mygo-bridge-everyday`、`mygo-bridge-diagram` 和 `mygo-bridge-browser-live` 在 Windows 上也能运行，运行时取 `out/mygo/runtime`。使用临时档案，不要复制真实凭据或启动日常档案做自动测试。
- 图表、公式和远程画面在后台的沙盒页面里渲染，源码在 `src/desktop/pages`。手机远程、终端和适配器共用的展示投影在 `src/presentation`，不能依赖 Node、Electron 或任何一种界面。
- 功能现状和验收边界见 [MyGo 功能审计](MYGO_PARITY.md)。
- 桌面接口只在 TypeScript 里定义：请求和推送写在 `src/desktop/protocol.ts` 的 `DesktopApi`、`DesktopEvents`，只有 MyGo 使用的写在 `src/desktop/bridge/nativeIpc.ts`。处理函数的参数个数和返回内容由类型检查核对。改动后运行 `node scripts/generate-mygo-protocol.mjs`，它更新共用的 Go 结构 `internal/desk/protocol_gen.go` 和接口清单 `internal/desk/testdata/protocol.json`；忘记运行时 `pnpm check:project` 会失败。要让更多类型生成 Go 结构，在脚本的 `structs` 里加一项。
- `go test ./internal/desk` 核对 Go 里每一处 `Invoke`、`Run` 和 `On`：接口名、参数个数和类型，以及读取的字段。用 `doc` 读取的设置数据只核对接口名和参数，字段名仍靠各自的测试。
- 分帧、操作和消息结构定义在 `src/desktop/bridge/protocol.ts` 与 `framing.ts`，两端一起发布。结构不兼容时递增 `bridgeProtocolVersion`，并同步 Go 端常量。

## 可执行检查

- `pnpm check:docs` 从首页、贡献指南和公开索引检查可达专题的本地链接、Markdown 锚点和行内文件路径。代码块示例和外部网站不参与检查。
- `pnpm check:boundaries` 静态检查沙盒页面与共用展示逻辑、核心与客户端、TUI 展示组件的运行时依赖边界，并检查核心模块之间的直接依赖方向（`permission < tools < llm < session < agent < runtime`）。已有的反向依赖列在 `scripts/boundary-exceptions.json`：新增会失败，消除后须从清单删掉。纯类型引用不产生运行时依赖。
- `pnpm check:project` 运行检查器回归测试、依赖边界、MyGo 接口生成结果和公开文档检查。CI 静态检查运行该命令。

这些检查覆盖本地引用和可静态解析的依赖。运行时行为通过相关入口测试验证，界面视觉与交互走人工验收。
