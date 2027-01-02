# 架构

Biny 遵循「本地优先（Local-first）」与「记忆优先（Memory-first）」的设计原则，将用户交互入口、执行核心与持久化存储严格解耦：
- **客户端入口**：Desktop 桌面端、终端 TUI 与 CLI 负责用户交互与事件呈现。
- **Runtime Host**：本机后台进程，管理会话准入、执行租约与任务生命周期。
- **AgentSession**：承载单会话的模型上下文装配、提示词生成与工具循环。
- **本地存储**：Session JSONL 保存不可变历史事实，SQLite 维护长期记忆、活动记录与查询索引。

## 执行链路

```mermaid
flowchart LR
    Desktop[Desktop 桌面端] --> IPC[桌面适配器]
    IPC --> Host[Runtime Host]
    Terminal[TUI / CLI chat] --> Host
    Host --> Runtime[InteractiveAgentRuntime]
    Runtime --> Session[AgentSession]
    Run[CLI run] --> Host
    Session --> Memory[全局记忆服务]
    Session --> Provider[模型 Provider]
    Session --> Tools[工具与扩展]
    Session --> State[会话事件与本地状态]
    Tools --> Policy[权限与执行边界]
```

### 本地 IPC 与连接就绪

- **跨平台通道**：macOS / Linux 采用 Unix Domain Socket 通信，Windows 采用具名管道（Named Pipe，严格限制为当前用户与 SYSTEM 独占访问）。
- **初始化与就绪门禁**：Host 启动后发布 `initializing` 状态，客户端调用 `waitForReady()` 等待事件与快照同步就绪（最长 60 秒），防止把新消息发送给未准备好的环境。
- **Host 生命周期管理**：
  * 同项目下的会话共用同一个 Host，初始化时自动复用已有进程。
  * 存储、任务、定时任务、任务图、目标、心跳和活动库连接归 Host 所有，每个项目只打开一份（`ProjectServices`）。会话只借用，打开、重建或关闭任何会话都不影响它们；Host 关闭时最后释放。
  * 任何会话都能关闭。关掉默认会话时，Host 先换上一条新的默认会话，再收尾旧的。
  * 最后一个交互客户端断开后，若无在途任务或保活工作，Host 在 30 秒空闲宽限期后自动安全退出。

## 目录与职责划分

| 核心目录 | 实际职责与设计边界 |
| --- | --- |
| [`src/desktop/`](../src/desktop/) | 桌面端后台：MyGo 适配器（`bridge/`）、后台服务（`electron/main/`）和图表等沙盒页面（`pages/`）。界面在 [`native/mygo-desktop/`](../native/mygo-desktop/)。 |
| [`src/presentation/`](../src/presentation/) | 桌面适配器、手机远程和终端共用的展示投影，不依赖平台接口。 |
| [`src/tui/`](../src/tui/) | 终端交互界面：键盘导航、Thinking 状态动效与事件流渲染（基于 Pi-TUI，无 React/Ink）。 |
| [`src/cli/`](../src/cli/) | 命令行参数解析、子命令路由与无界面批处理执行入口。 |
| [`src/agent/`](../src/agent/) | Agent 核心循环：上下文组装、提示词工程、大模型调用与工具编排。 |
| [`src/runtime/`](../src/runtime/) | Runtime Host 守护、会话执行器、TaskRun 尝试、任务依赖图与定时调度。 |
| [`src/session/`](../src/session/) | 会话事件流持久化、分支管理、全文检索与会话导入导出。 |
| [`src/llm/`](../src/llm/) | 模型服务商适配（OpenAI / Gemini / Anthropic / DeepSeek）、Profile 目录与价格计量。 |
| [`src/extensions/`](../src/extensions/) | 扩展机制：MCP 协议客户端、Skills 技能包、Plugins 插件及子代理调度。 |
| [`src/permission/`](../src/permission/) | 工具执行准入、路径检查、敏感拦截与交互审批决策。 |
| [`src/computer/`](../src/computer/) | macOS 原生应用观察与控制：Accessibility 树遍历、局部事件模拟与画中画镜像。 |

* **回合扩展**：陪伴情绪、个人助手与项目对话的角色规则、食谱提示等业务放在 [`src/runtime/turnExtensions/`](../src/runtime/turnExtensions/)，通过 [`TurnExtension`](../src/agent/turnExtension.ts) 的钩子接入回合开始、每次模型请求、工具执行前、回合完成与会话关闭。新业务从这里接入，不写进 `AgentSession`。
* **回合后的后台工作**：记忆提取、技能提取和标题生成各自管理自己的任务，放在 [`src/agent/afterTurn/`](../src/agent/afterTurn/)；切换或关闭会话时由 `AgentSession` 等它们结束。
* **旁路问答**：个人助手忙时先回一句、判断承诺、性格成长放在 [`personalAsides.ts`](../src/runtime/personalAsides.ts)，只通过会话提供的通用问答接口取模型和上下文，不写进会话消息。
* **核心模块方向**：`permission < tools < llm < session < agent < runtime`，低层不在运行时依赖高层；已有例外列在 [`scripts/boundary-exceptions.json`](../scripts/boundary-exceptions.json)，由 `pnpm check:boundaries` 检查。
* **展示与事实分离**：前端界面负责呈现与交互适配，不将自身的临时视觉状态作为落盘事实；核心业务逻辑均归属于可独立单测的核心模块。

## 状态保存

| 数据类别 | 权威事实来源与用途 |
| --- | --- |
| **对话与工具历史** | `Session JSONL`：记录用户消息、助手回答、工具调用、工具返回值与报错事件。 |
| **回合断点与写入权** | 会话租约与 Runtime 检查点：保障单会话唯一写入者约束，提供精确中断恢复。 |
| **长任务与依赖图** | Runtime Authority SQLite 状态：关联 Run、Attempt、Claim 与验证凭据。 |
| **会话目录与元数据** | `Catalog`：管理会话标题、置顶、归档与分支父子指针。 |
| **长期记忆与活动记录** | 全局 `agent.sqlite`：存储长期事实、用户档案、活动分析；向量与全文索引属于派生缓存。 |
| **全局与项目配置** | `config.json` 与 `.biny/settings.json`；凭据正文存放于系统 Keychain 或独立安全存储。 |

- **界面偏好事务**：桌面端外观偏好（主题、字体）由 `DesktopStateStore` 串行更新并持久化，回归测试见 [desktop-state-preference-publication.test.ts](../tests/desktop-state-preference-publication.test.ts)。
- **数据库表结构升级**：项目 `runtime.sqlite` 和全局 `agent.sqlite` 的记忆表各有版本号，打开旧库时逐步升级到当前版本。全部步骤在一个事务内完成，任一步失败都保持原样。基线（运行库 16、记忆库 6）之前的版本和更新版本 Biny 写过的库会拒绝打开，不改动内容。改表结构时，在 [runtimeSchema.ts](../src/runtime/runtimeSchema.ts) 或 [memorySchema.ts](../src/agent/context/memorySchema.ts) 末尾追加一步，不改基线建表语句和已发布的步骤；新库也按“基线加步骤”建立。[schema-upgrade.test.ts](../tests/schema-upgrade.test.ts) 用 v0.1.3 的表结构核对升级结果。
- **存储路径约定**：全局配置默认保存在 `~/.config/biny/`，项目运行时数据存放在 `~/.biny/agent/`，详细配置见 [模型与配置](CONFIGURATION.md)。

## 后台任务的分工

后台工作按三层划分，新功能接到已有的层上，不另建一套状态：

| 层 | 回答什么 | 现有实现 |
| --- | --- | --- |
| **触发** | 什么时候开始 | 定时任务（`AutomationScheduler`）、心跳、会话目标的续跑（`SessionGoalRunner`）、你在对话里说的话 |
| **任务** | 一件事现在到哪了、在等谁、结果是什么 | 隐藏会话里的任务：个人助手的后台运行（`personalRuns.ts`）和项目里的事（`projectWork.ts`），共用 `backgroundTask.ts`；会话内派出的子任务和依赖图节点：`TaskRunStore` |
| **执行** | 某一轮跑成什么样 | `RuntimeAuthority` 里的 Run 与检查点 |

- `GoalGraphStore` 只管任务之间的先后，节点的执行结果记在它的 TaskRun 上。
- 隐藏会话里的任务只有三种还在进行的状态：排队（`queued`）、在做（`running`）、等你（`waiting`）。结局、等授权的判断和落盘顺序在 `backgroundTask.ts` 里只有一份。
- 重启后怎么办由产品规则决定，不强求一致：后台运行记为没做完并告诉你，项目里的事标成中断、可以接着做。
- 跨项目的工作由主对话所在的 Host 交给目标项目的 Host（`projectHandoff.ts`），不经过桌面端。

## 恢复与外部副作用处理

- **确定性与未知结果**：恢复流程优先读取已确认的工具结果；对于已派发但未收到明确回执的外部写操作，在缺少确定性证据时保持未知并停止，绝不盲目重复重放。
- **只读查询不唤起 Agent**：浏览已有历史、任务进度或目标状态均通过本地持久化投影直接读取，不触发额外的大模型调用或启动新回合。

## 模型与扩展边界

- **多层解耦**：Provider 别名、Biny 模型别名与远端真实 Model ID 三层分离，元数据不覆盖用户自定义的端点和凭据配置。
- **扩展隔离保证**：MCP 属于协议级跨进程边界，Plugin 属于进程内代码边界，Skill 属于提示词与静态资源边界，三者共用统一的工具准入与执行审计。
- **操作预览与实际事实**：浏览器与 Computer Use 的实时监督画面属于临时视觉反馈，不作为模型视觉观察或动作完成的终态证据。

## 跨平台边界

- **Shell 检测**：Windows 环境下依次探测 PowerShell 7、Windows PowerShell 5.1 与 cmd。使用 5.1 且没有设置过脚本策略时，Agent 命令和项目预览只在自己的进程内允许运行本机脚本，否则 `npm`、`pnpm` 都无法使用。
- **系统特有功能**：原生应用控制、桌面 Activity 采集、原生日历读取与 LaunchAgent 守护进程限定于 macOS。

## 继续阅读

- [会话与恢复](SESSIONS.md) — 历史事件流、分支管理、导入导出与断点续跑。
- [工具与权限](PERMISSIONS.md) — 权限模式、沙箱隔离、应用授权与命令准入。
- [目标与自动化](AUTOMATION.md) — 持续目标、任务尝试、依赖图与定时调度。
- [贡献指南](../CONTRIBUTING.md) — 仓库开发环境搭建、架构分层与测试规范。
