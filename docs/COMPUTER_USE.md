# Computer Use

Computer Use 用于在 macOS 上对原生桌面应用进行观察与受控操作。Desktop 桌面端通过内置 MCP 协议提供工具；外部调用方可拉起独立 MCP 进程，开发者亦可通过 `biny cu` 命令行直接调用底层能力。

## 观察与输入的执行链路

```
[Agent 决策 / CLI]
       ↓ (MCP 协议)
[Desktop 桌面执行服务 / Controller]
       ↓
[macOS Native Helper 驱动]
       ↓
[读取无障碍控件树 / 窗口截图 / 局部事件注入]
```

- **统一单控制器**：桌面端所有操作均经由单一 Controller 与原生 helper 执行，避免并发控制器竞争。
- **观察绑定**：观察结果绑定精确的 PID、窗口 ID、截图尺寸和有效控件 Token，并返回捕获凭据 `captureId`。同一调用方对同一窗口只保留最近一次观察；后续输入可省略 `captureId`，坐标与控件引用按这次观察换算，直到被新观察替换或授权变化使其失效。
- **生命周期分层**：
  * **模型观察结果**：为下一次操作提供目标定位依据，发生新动作或窗口变化后立即失效。
  * **监督预览（PiP）**：悬浮展示目标窗口实时画面，不生成模型凭据。
  * **窗口镜像**：独立的视频流或抓取会话，会话关闭时即刻释放资源。
  * **操作日志**：默认开启，本地记录每次动作的类型、参数、耗时与执行结果；输入的文字只记长度，不保存截图。可在「设置 → Computer Use → 记录操作日志」关闭。

## 原生引擎

守护进程的操作引擎直接采用 [Alma](https://github.com/yetone/alma) 的 Computer Use 源码，放在 `native/computer-use/alma/`，只改了产品名称、存储路径和少量接入点。上一层目录是 Biny 自己的部分：`BinyHost.swift` 接住 Biny 独有的命令（取消输入、应用身份、手机远程控制、窗口附件），其余命令都交给引擎。

`src/computer/almaProtocol.ts` 在 Biny 的字段和引擎的协议之间换算，`src/computer/windowMirrors.ts` 管理桌面端预览用的窗口镜像。引擎里还有几处 Biny 自己的修正：输入只投给指定窗口、控件引用核对所属应用和窗口、后台按键投递、观察不还原最小化窗口、焦点保护不撤销用户的切换；判断规则放在 `InputTargeting.swift`。引擎自带的禁止操作名单已移除，能否操作某个应用只看应用审批。更新引擎时替换 `alma/` 里的文件，保留带 `BinyHost` 和 `InputTargeting` 的接入行及上述修正，再核对这两个文件。

## 开启与 macOS 系统权限

Computer Use 配置项 `computer.enabled` 默认开启，但**在实际发起调用前不会无故启动后台组件或申请系统权限**。

在 Desktop「设置 → Computer Use」中开启功能并授予 macOS 原生权限：
1. **辅助功能（Accessibility）**：用于读取 UI 控件树、定位元素、触发无障碍动作及模拟键盘鼠标输入。
2. **屏幕录制（Screen Recording）**：用于截取目标应用窗口的画面供视觉模型解析。

桌面控制组件由 Biny 启动，macOS 把权限记在启动它的应用名下：在桌面版里使用时，系统设置里显示的是「Biny」；从终端运行时是对应的终端应用。Computer Use、Appshots、Computer History 和快速对话共用 Biny 的授权。

点击缺少的权限旁边的「授权」才会申请，并打开系统设置。系统设置窗口下方会出现一条提示：辅助功能可以把 Biny 直接拖进列表，屏幕录制打开 Biny 的开关，授权后提示自动收起、状态自动更新。应用换过签名后，列表里的开关可能开着却不生效，提示会在几秒后给出「清除旧授权并重新登记」，只清除 Biny 自己这一项权限的记录。

系统能力快速诊断：

```bash
biny cu status --json
biny cu doctor --json
```

## 应用审批（Application Approval）

为防止 Agent 随意操作未经许可的敏感应用，Biny 提供应用级白名单管理：
- **首次自动授权**：默认模式下，首次操作某应用时自动记录授权。
- **严格审批模式（Strict Mode）**：开启后，仅允许操作已明确加入白名单的应用，任何未授权应用均被强制阻断（`full-access` 权限模式亦无法绕过严格审批）。

```bash
biny computer status --json
biny computer strict on --json
biny computer approve <bundle-id> --json
biny computer revoke <bundle-id> --json
```

在严格审批模式下，撤销后新的观察和动作会被拒绝。审批记录无法写入（例如配置文件不可写或记录已满 256 个应用）时不阻断操作：仍能读到的记录明确未批准时照常拒绝，读不到记录时放行。通过设置或 CLI 更改授权时，正在运行的 Desktop 会使旧观察失效、取消在途请求并关闭已有镜像。系统已接收的输入无法撤回。

## 内置 MCP 与操作工具

Desktop 启动后自动连接内置 `computer-use` MCP 服务，无需手动添加配置。核心工具集包括：
- `ComputerList`：枚举当前运行的应用、前台聚焦状态及可用窗口清单。
- `ComputerLaunch`：请求后台启动并返回已确认的进程。再用 `ComputerList` 查询窗口。
- `ComputerObserve`：获取指定窗口的截图、控件树与捕获凭据 `captureId`。
- `ComputerAction`：在已观察的窗口上执行点击、文字输入、按键或滚动。
- `ComputerSequence`：在同一窗口连续执行 1–5 步紧凑操作。
- `ComputerMirror`：开启窗口画中画镜像。

必须遵循**先观察，再操作**原则。禁止凭空猜测坐标或复用跨窗口的陈旧引用。

动作已派发但回图失败时，可用 `ComputerList` 查找当前窗口，再重新观察。保留原动作回执，避免重放可能已完成的输入。

## 后台局部投递机制

Biny 的输入模拟默认采用**窗口局部事件投递**，最大程度减少对用户正常工作的干扰：
- **无感交互**：直接向目标进程窗口分发事件，不抢夺全局鼠标指针，不随意弹窗切换前台焦点。
- **截图坐标点击**：按截图坐标点击时只向目标进程投递窗口鼠标事件，不改走无障碍动作。按控件 Token 操作时，`strategy: "auto"` 先执行控件的无障碍按下，控件明确不支持时才按控件位置投递物理点击；双击和右键始终用物理点击，`ax` 只执行控件的无障碍动作。输入失败时报告错误，不改用其他通路重放。
- **只投给指定窗口**：同一应用的窗口重叠时，点击、拖动和滚动只送到指定的窗口。窗口不在屏幕上，或坐标在窗口之外时返回 `window_unavailable`，不改投其他窗口。控件引用属于别的应用或窗口时返回 `ref_target_mismatch`。
- **最小化的窗口**：观察不会还原它，只返回 `window_minimized`，由用户决定是否还原。
- **自绘应用兼容**：针对无标准 AX 控件的自绘界面（如部分游戏或定制应用），按截图坐标投递事件，并向已聚焦处输入文字。控件树为空时，观察会附上从截图识别出的文字，引用以 `v` 开头，可直接点击。
- **窗口移动或缩放后的旧坐标**：截图坐标按观察时窗口的位置和缩放比例换算成屏幕坐标。观察之后窗口移动或缩放过，要重新观察再点击。
- **防抢焦点拦截**：目标应用收到输入后若自己跳到前台，引擎立即把用户原来的应用换回来。只处理目标应用自己的跳转；输入前一秒起用户动过键盘或鼠标，就按用户自己的切换处理，不换回。拦截启动失败（多为重新构建后辅助功能授权失效）时，设置页的诊断会显示焦点保护不可用。
- **只在前台接收输入的应用**：输入始终后台投递，不激活或抬升目标窗口。引擎在输入文字后读回检查：确认文字被丢弃时直接报错，无法确认时回执带 `verification_note`；快捷键对应的菜单项已停用时回报未投递；按键需要进入的窗口不是应用的焦点窗口时返回 `window_unavailable`，因为改变焦点窗口会把它抬到前面。此时 Agent 会告诉用户，由用户决定是否自己把应用切到前台。
- **键盘与按键支持**：
  * `type_text`：支持 `auto`、`physical`（按当前键盘布局映射物理键码）、`unicode`（文字写入）与 `ax`。
  * `press_key`：支持组合键与功能键（如 `cmd+s`、`ctrl+shift+t`、`cmd+opt+esc`、`F1`、`Return`）。目标应用在后台时，改为直接执行与快捷键对应的菜单项；没有对应菜单项的按键（如 `Return`、方向键）直接投递给目标进程，回执带 `verification_note`，需要重新观察确认效果。

## 连续动作与条件等待

```bash
biny computer sequence '{"pid":42,"windowId":"900","actions":[{"action":"type_text","text":"Biny"},{"action":"press_key","key":"Return"}]}' --session edit --json
```

- **连续执行（`ComputerSequence`）**：在同一窗口内连续执行最多 5 步简单动作（总限时 15 秒）。首步支持元素定位，后续仅允许向焦点连续按键或输入文字；任一步骤遇阻或失败立即终止后续动作。
- **轻量仅截图模式（`content: "image"`）**：跳过控件树深度遍历，仅抓取最新窗口截图并派发坐标凭据，显著提升视觉推理速度。
- **条件等待（`waitFor`）**：支持轮询等待目标控件标题或文本出现（例如 `{"text":"已保存","timeoutMs":5000}`），匹配成功立即返回。

## 窗口画中画镜像（PiP）

```bash
biny cu pip open <window-id> --pid <pid> --json
biny cu pip open <window-id> --pid <pid> --on-minimize --json
biny cu pip list --json
biny cu pip close --all --json
```

- **悬浮置顶预览**：在屏幕上实时置顶呈现目标窗口的当前画面，甚至在其他 Spaces 与全屏应用中也可浮动展示。
- **操作指示器（Lens）**：在屏幕上用虚拟指针标出 Agent 正在操作的位置，不接收鼠标事件，也不移动系统鼠标指针。默认关闭，用 `biny cu lens on/off` 开启或关闭。桌面端的监督预览始终在画面里标出最近一次操作的位置。

## 外部独立 MCP 与 CLI

### 独立 MCP 服务

可将 Biny Computer Use 作为独立 MCP 提供给其他客户端：
- **stdio 协议**：`biny computer mcp`
- **本地回环 HTTP 协议**：`biny computer mcp --http --port 0`（支持 Bearer Token 认证与 1 MiB 载荷限制）。
- 兼容 `sky_` 前缀工具族（如 `sky_list_apps`、`sky_get_app_state`）。

观察遇到多个候选窗口时，错误回执会附带可选的 `window_id`。独立服务的窗口镜像归发起它的 MCP 会话所有，会话断开时关闭。

### 开发者直接 CLI（biny cu）

```bash
biny cu windows <pid> --json
biny cu get_app_state <pid> --window <window-id> --json
biny cu click --pixel 120 80 --pid <pid> --window <window-id> --json
biny cu type_text "Hello" --pid <pid> --json
```

`biny cu` 是为开发者提供的直接原生测试工具，不经过 Agent 审批管线。Agent 自身在执行任务时严禁通过 Shell 调用 `biny cu` 绕过安全拦截。

窗口附件快捷键见 [活动记录与 Appshots](ACTIVITY.md#appshots)，通用授权说明见 [工具与权限](PERMISSIONS.md)。
