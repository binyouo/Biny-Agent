# 模型与配置

Biny 采用本地优先的配置体系：全局配置文件使用 `biny-config` v2，项目级设置使用 `biny-project-settings` v2。

Biny 将**服务商连接（Provider）**与**模型选择（Model）**解耦管理：一个服务商连接可提供多个模型；会话通过模型别名调用，别名映射到具体服务商与实际模型 ID。

## 配置存放在哪里

| 配置文件 / 目录 | 实际用途 |
| --- | --- |
| `~/.config/biny/config.json` | 全局配置：模型服务商、别名、权限、快捷键与扩展设置。 |
| `<项目>/.biny/settings.json` | 项目级配置：覆盖当前项目的默认模型、思考档位与运行参数。 |
| `~/.config/biny/models-store.json` | 服务商模型目录本地缓存。 |
| `~/.biny/agent/` | 按项目分区存储会话事件、索引与本地状态。 |

* **环境隔离**：设置环境变量 `BINY_AGENT_DIR` 可同时重定向配置目录与运行数据根目录。在使用同一套数据的 Desktop、CLI 与 Host 间需保持一致。
* **凭据命名空间**：`BINY_AGENT_DIR` 不改变 macOS Keychain 的服务名。并排安装的独立构建需同时设置 `BINY_KEYCHAIN_SERVICE`（须以 `com.biny.` 开头），否则同名服务商会读写同一份密钥。
* **项目级覆盖支持字段**：项目配置仅接受受支持的运行字段（如 `defaultModel`、`thinking`、`agent`、`context`、`sandbox`、`checkpoints`、`diagnostics`）。项目文件引用的模型别名必须在全局 `models` 中已声明。
* **项目信任**：`.biny/settings.json` 随仓库进入本机，其中会执行命令或放宽隔离的设置——启用诊断（`diagnostics` 的 `enabled`、`autoDetect` 或任一 `commands`）、`sandbox.mode: "off"`、`sandbox.allowNetwork: true`——要在项目目录运行 `biny config trust` 后才生效；收紧隔离的沙箱设置与其他字段不受影响。信任绑定确认时的内容，之后任何改动都需要重新信任；记录保存在全局配置目录的 `trusted-projects.json`。`biny doctor` 会列出尚未生效的内容。
* **Go 后端开关**：`goBackend` 只在全局配置中生效，默认全部关闭；`goBackend.enabled` 与对应的 `goBackend.modules.<模块>` 都为 `true` 时该模块才使用 Go 实现，失败时回退到 TypeScript 实现，反复失败会暂停尝试 30 秒。`goBackend.binaryPath` 指定可执行文件，未设置时使用 Biny 安装根目录下的 `out/native/biny-server`。不支持该设置的旧版本遇到 `goBackend` 会拒绝整个配置文件，因此打开开关后，共用这份配置的旧版本无法读取配置。各项全部恢复默认值并由 Biny 保存后，`goBackend` 不再写入文件，旧版本又能读取；手工编辑时要删除整个 `goBackend`，只把开关改成 `false` 不够。目前接入的模块是 `usageScan`、`workspaceScan`、`searchProjection`、`readPage`、`sessionSummary` 和 `sessionMessages`。`sessionMessages` 用于 `biny session messages` 读取一页消息：Go 检查整个会话文件并找出这一页的消息来自哪几行，消息的内容由 TypeScript 从自己打开的同一个文件里取出；默认关闭，没有这一项等同于 `false`，只能在全局配置里打开，没有环境变量入口。命令自己启动并关闭 Go 进程，每次最多问一次；握手最多等 5 秒，请求最多等 2 秒，进程不肯退出时 3 秒后强制结束并最多再等 1 秒，最坏合计约 11 秒。Go 只接受 128 MiB 以内、以换行结尾、每一行都是合法事件、嵌套不超过 1000 层、不超过 50000 个事件、历史完整并且每次工具调用都有结果的会话文件；Go 拒绝、失败、超时、结果未通过校验或读的途中文件被改时，由 TypeScript 从头读取，输出和报错文案与关闭时相同，前几种的原因记入 `logs/go-backend.jsonl`。开关打开但配置无法加载时同样使用 TypeScript 实现，并在标准错误输出中写明原因，写法与 `usageScan` 相同。远程访问读取历史和 `biny session search` 始终使用 TypeScript 实现。`sessionSummary` 用于把单个会话文件算成会话列表里的摘要（首条消息、末条回复、事件数和时间），默认关闭，没有这一项等同于 `false`，只能在全局配置里打开，没有环境变量入口；它与 `workspaceScan` 共用一个进程，在会话运行时启动时读取。只有会话运行时自己发起的列表、标题和会话设置更新使用它，Desktop 主进程、远程访问和 `biny sessions` 等命令的会话列表始终使用 TypeScript 实现。摘要会写进会话目录的记录和缓存并在关闭开关后继续被读到，因此只采用与 TypeScript 逐字节相同的结果：Go 只接受 128 MiB 以内、以换行结尾、每一行都是合法事件的会话文件，文件里有无效行、读的途中文件被改等情况一律拒绝，Go 拒绝、失败、超时或结果未通过校验时由 TypeScript 重新计算，报错文案只来自 TypeScript，原因同样记入 `logs/go-backend.jsonl`。`readPage` 用于 Read 工具读本机工作区文件和附件的一页，默认关闭，没有这一项等同于 `false`，只能在全局配置里打开，没有环境变量入口；它与 `workspaceScan` 共用一个进程，在会话运行时启动时读取。Read 的结果会写进会话文件并在关闭开关后继续留着，因此只采用与 TypeScript 逐字节相同的结果：Go 只读 64 MiB 以内、内容是合法 UTF-8 的普通文件，其余情况（文件不存在或无权限、符号链接、行或页超过 1 MiB、读的途中文件被改等）一律拒绝，Go 拒绝、失败、超过 2 秒或结果未通过校验时由 TypeScript 重读，报错文案只来自 TypeScript，原因同样记入 `logs/go-backend.jsonl`（每种原因在第 1、2、4、8…… 次时写一行）。Windows、归档的工具结果（`.biny/tool-results`）和远程主机上的工作区文件不交给 Go。`searchProjection` 用于会话搜索索引：会话运行时把每批新增的会话行交给 Go 计算要写入索引的内容，与 `workspaceScan` 共用一个进程，在会话运行时启动时读取。Go 算出的索引行会写入磁盘上的搜索索引并在关闭开关后继续被读到，因此只接受与 TypeScript 逐字段相同的结果：Go 拒绝、失败、超时或结果未通过校验的批改由 TypeScript 重新计算，原因同样记入 `logs/go-backend.jsonl`；超过 4 MiB 的批不交给 Go。消息的 `contextState` 里的时间只要有一处不是 `2026-01-01T00:00:00.000Z` 这种 24 个字符的写法，Go 就拒绝整批；Biny 自己写入的都是这种写法，从会话包导入的可能不是。旧的 `biny-server` 不校验 `contextState`，修订号不同，这时全部批都由 TypeScript 计算，原因记为 `method_revision_mismatch`。`biny history` 等不经过会话运行时的命令始终使用 TypeScript 实现。`workspaceScan` 用于 Glob 工具列出文件，以及 Grep 列出候选文件并在搜索前逐个检查（Windows 上只列出），在会话运行时启动时读取，修改后对新启动的运行时生效；改用 TypeScript 实现时，在工作区运行数据的 `logs/go-backend.jsonl` 中记录模块、原因、次数、服务端版本和时间，不含路径和参数。`usageScan` 用于 `biny usage` 的会话扫描：不超过 8 MiB 的会话文件交给 Go，部分文件改用 TypeScript 实现时在标准错误输出中列出原因。开关打开但配置无法加载时，整个命令改用 TypeScript 实现，并在标准错误输出中写明 `config_unreadable`（例如符号链接或硬链接）、`config_not_json`（例如带 BOM）或 `config_invalid`（未通过校验）。开关关闭时 `biny usage` 不改动配置文件；打开后与其他读取配置的命令一样，会把 `config.json` 的权限收紧为 `600`。

### 工作区指令预算

配置项 `context.instructionsMaxBytes` 限制工作区各级指令正文的累计 UTF-8 字节上限（不含路径与提示词包装标签）：
- 截断时严格保护 Unicode 代理对不被拆碎。
- 剩余可用预算大于 12 字节时，截断处追加换行与 `[truncated]` 标记；否则仅保留容纳的前缀文本。
- 计数与边界控制由 [WorkspaceContext](../src/agent/context/WorkspaceContext.ts) 负责，回归测试见 `tests/workspace-instruction-unicode-budget.test.ts`。

## 第一次配置

配置可通过命令行或 Desktop 桌面端完成。

### 命令行快速配置

```bash
biny config get --json
biny provider list --json
biny model list --json
biny model set <model-alias> --json
```

命令行管理与 Desktop 加密存储互通。具体命令与参数详见 [CLI 使用指南](CLI_USAGE.md#配置provider-与模型)。

### Desktop 桌面端配置

在源码开发环境下启动应用：

```bash
pnpm dev -- init
pnpm mygo:dev
```

在 Desktop「设置 → 模型服务商」中添加与管理连接：
1. **添加服务商**：选择 Provider 类型，填写服务商别名、API 端点（地址与协议收纳在「API 端点」中）与凭据。
2. **获取与添加模型**：点击「获取模型列表」自动同步服务商可用模型，或展开「手动添加」自定义模型 ID 与别名。
3. **测试连接**：点击「测试连接」会对选定模型发送真实探测请求，验证网络与凭据可用性。
4. **服务商与模型开关**：
   * **服务商总开关**（`providers.<别名>.enabled`）：停用时保留所有连接信息与模型偏好，阻止发起新请求；重新开启即刻恢复。
   * **单个模型开关**：控制该模型是否在输入框选择器中展示，关闭不删除配置。
   * **安全保存与回退**：保存或连接测试期间，编辑控件临时禁用以防丢字；若保存失败保留原输入并提示原因。

## 使用环境变量提供凭据

推荐将 API Key 存放于环境变量中，避免将敏感明文直接保存在配置文件里。以 DeepSeek 为例：

```json
{
  "defaultModel": "deepseek-v4-flash",
  "providers": {
    "deepseek": {
      "type": "deepseek",
      "baseUrl": "https://api.deepseek.com",
      "apiKeyEnv": "DEEPSEEK_API_KEY"
    }
  },
  "models": {
    "deepseek-v4-flash": {
      "provider": "deepseek",
      "model": "deepseek-v4-flash"
    }
  }
}
```

配置字段解析：
- `deepseek`：服务商别名（Provider Alias）。
- `deepseek-v4-flash`：Biny 内部引用的模型别名。
- `models.<别名>.model`：实际发给服务商的模型 ID。
- `apiKeyEnv`：环境变量名称。该变量必须对启动 Biny 的进程可见（从 Dock 启动 Desktop 不会自动继承终端中临时 export 的环境变量）。

连接的常用可选字段：
- `authMode`：`api-key`（默认；Anthropic 协议发送 `x-api-key`，其余发送 `Authorization: Bearer`）或 `bearer`（网关发放的令牌，一律发送 `Authorization: Bearer`，对应 Claude Code 的 `ANTHROPIC_AUTH_TOKEN`）。
- `headers`：附加请求头。配置了 Key 时，其中的 `Authorization`、`x-api-key` 等鉴权头不会覆盖 Key；没有 Key 时可以用它向网关鉴权。
- `baseUrl`：Anthropic 协议的地址可以不带 `/v1`，Biny 会自动补齐；OpenAI 兼容地址需要包含版本段（如 `https://api.example.com/v1`）。
- `timeoutMs`：等待服务商返回响应头的时限（默认 600 秒）。开始流式输出后不再受这个时限约束，改为两次数据之间最长空闲 300 秒。
- `retry`：未配置时最多重试 4 次，重试限流（429）、过载（529）、服务端错误与网络错误；服务商要求等待超过 60 秒时直接报错。

旧版配置中的类型名 `google`、`moonshot`、`zhipu` 会自动按 `gemini`、`kimi`、`zai` 读取，无需手动修改。

## Desktop 设置的保存机制

设置底栏固定呈现「关闭」与「保存」，提示是否有未提交的表单草稿：
- **底栏一次性保存**：Coding Agent 后端选择、记忆策略、技能启用范围等表单设置，修改后需点击底栏「保存」统一生效；未保存时退出会有提示。
- **即时保存与生效**：模型服务商管理、API Key 修改、通用页的工具/视觉模型选择、Computer Use 开关、导入设置与插件管理在各面板操作后即时生效，不产生底栏待保存草稿。
- **Token 节省统计**：优先展示本地索引快照，回合结束后自动更新，无需手动刷新。

## 凭据安全存储与迁移

Biny 将凭据正文与普通配置文件分离保存：
- **存储介质**：macOS 命令行使用系统 Keychain；Desktop 及其独立 Electron Host 使用 Desktop 安全凭据存储；无持久安全存储的环境使用 `apiKeyEnv` 环境变量。
- **跨端凭据共享**：Desktop 启动时会登记自身路径，终端冷启动若检测到桌面加密凭据，可复用同一安装的 Electron Host 解密，无需重复录入。
- **旧配置平滑迁移**：若配置文件中存有历史内联 `apiKey` 或 OAuth `refreshToken`，读取时会自动迁移至系统安全存储，确认写入后自动擦除配置文件中的内联明文。
- **脱敏机制**：可在「设置 → 隐私脱敏」或执行 `biny config set redaction.enabled true` 开启发送前脱敏，详见 [隐私脱敏](PRIVACY.md)。

## Telegram 渠道

通过 `biny telegram run` 可将 Telegram 消息桥接至当前工作区的 Agent 会话。

### 基础环境与配置

1. 配置环境变量：
   * `BINY_TELEGRAM_BOT_TOKEN`：Telegram Bot Token（不会写入持久化配置）。
   * `BINY_TELEGRAM_OWNER_ID`：主人的数字 Telegram User ID。
   * `BINY_TELEGRAM_GROUP_IDS`：（可选）获准响应的群组或超级群数字 ID，多个用逗号分隔。
2. 运行桥接进程：`biny telegram run`（前台常驻运行）。

### 权限与交互规则

- **私聊**：主人的私聊具备完整的工具调用与 Skill 权限。用过个人助手、且主对话所在项目的 Host 正在运行（电脑上的 Biny 开着）时，私聊进个人助手主对话；主对话正在跑别的回合时等它结束再进（最多 10 分钟）。否则映射为这个工作区里独立的 Session。
- **别人的私聊**：不回复。有个人助手主对话时，同一个人静下来一分钟后用工具模型（不带工具）分诊一次，值得告诉主人的写成一两句贴进主对话，其余只记下；分诊用一个后台会话，不出现在会话列表里。模型出错、结果看不懂或没能排进通知队列时，这批消息留着重试（1 分钟起逐次加倍，最长 1 小时），各人互不影响，同一批最多提醒一次。
- **回复没送出**：回复先保存再发送。连不上 Telegram 或被限流时留着重试（5 秒起逐次加倍，最长 5 分钟，Telegram 要求等更久时照它的），重启后接着发，不会重新执行任务，也不耽误别的聊天。超时、断线这类不确定有没有送到的不重发，避免收到两遍，在主人私聊里补一句说明；Telegram 明确拒绝的不再重试，只写日志。
- **白名单群聊**：
  * 群成员 @提及 Biny 或回复 Biny 发送的消息时触发。
  * 主人发送的消息保留已配置工具；其他群成员触发的回合**自动禁用工具与 Skill**，仅作为问答回复，防止越权操作或泄露隐私。
  * **群巡查**：群静默至少 5 分钟后触发，单群 30 分钟最多巡查 1 次。巡查先使用工具模型，可回复群聊、私信主人或保持安静。
  * **主动回表情**：没点名 Biny 的群消息，六成会让工具模型判断要不要回一个表情，同一个群 30 秒内只回一次；少于 4 个字、以 `/` 开头的命令、超过 2 分钟的旧消息不回。表情从表情库里 Telegram 接受的那些里挑。别人回了表情时，同样判断要不要跟一个。
- **媒体与语音识别**：
  * 支持接收图片、贴纸、视频、音频与语音附件。单文件上限 20 MB，每条消息总附件上限 40 MB。
  * **本地语音识别**：配置 `BINY_TELEGRAM_WHISPER_MODEL`（Transformers.js 支持的 ONNX 模型 ID 或路径）可离线转写语音（需本地已安装 `ffmpeg`，转写限长 15 分钟）；亦可配置 `BINY_TELEGRAM_WHISPER_LANGUAGE` 指定语言。
- **主动通知与指令**：
  * 开启 Heartbeat 后，系统通知会自动转发给主人（前 200 字符去重保护）。
  * Agent 可通过 `biny telegram dm-owner <消息>` 主动私信主人；或在主人明确要求下通过 `biny telegram dm <用户ID> <消息>` 联系他人。相册原图仅允许发送至主人私聊。

## 模型切换与辅助请求

### Desktop 模型选择器

- **模型与推理强度**：输入框底栏分成两个按钮。点击模型按钮打开模型面板，可搜索、按服务商折叠分组，指到一行可点星标收藏，收藏的模型排在最前面且只保存在本机，每行显示名称、能力图标（图片输入、工具调用、推理、上下文容量，悬停查看说明）和模型 ID；鼠标悬停推理强度按钮即展开档位列表，点击或键盘也可打开。
- **键盘导航**：模型面板打开即聚焦搜索框，上下键在搜索框与模型之间移动，`Enter` 选择匹配模型；推理强度列表用上下键切换档位，`Esc` 关闭面板并回到触发按钮。
- **快速档位（Priority Tier）**：当前模型明确支持 `priority` 时，推理强度卡片底部会展示「快速」开关，开启后按钮图标变为闪电。开启后通过 Provider 请求优先服务档位；自定义网关需在模型 Profile 中声明 `serviceTiers: ["priority"]`。
- **切换时效**：当前已启动的回合保持准入时的模型；新选择从后续根回合开始生效。

### 辅助模型调度与请求头

- **`toolModel` 调度**：用于压缩、记忆提取、情绪分析与日记总结等后台任务。未显式配置时，依次尝试：预设辅助型号 → 当前聊天主模型 → 可用的其他服务商兜底。
- **费用独立计量**：辅助模型请求的用量与费用按实际选中的模型分别核算，不与主对话混淆。
- **请求头标识**：主循环与辅助请求统一使用 User-Agent `biny`（Provider 显式配置的 User-Agent 优先），请求头 `x-biny-operation` 区分操作类别；只有主循环请求在有会话时携带 `x-session-id`，记忆、压缩、视觉、子任务等辅助请求不携带，避免并入主会话的网关缓存与统计。

### 辅助请求的凭据续期与取消

复用同一 Provider 实例的并发文本请求共享进行中的凭据准备：
- 单个请求取消不会阻断其他正在等待的调用；仅当全部等待者均取消时才终止共享凭据准备。
- 账号登录续期会换发刷新令牌，旧令牌随即作废。聊天、后台任务、子任务、模型测试和模型列表都经 `createProviderCredentialPersistence` 续期并写回配置；跨实例、跨进程用数据目录中的 `.credential-renewal.lock` 排队，等到后重新读取，别处已续期就直接使用。
- 实现见 [ProviderRuntime.ts](../src/llm/ProviderRuntime.ts) 与 [nativeJson.ts](../src/llm/nativeJson.ts)，回归测试见 [provider-credential-cancellation.test.ts](../tests/provider-credential-cancellation.test.ts) 与 [tool-model-oauth.test.ts](../tests/tool-model-oauth.test.ts)。

### 聊天输出额度与截断

- **`chat.maxOutputTokens`（最大令牌数）**：控制单次模型请求的输出上限（非全轮总额度）。留空默认沿用模型 Profile 声明；在高级设置中填写数值会全局覆盖该额度，点击“恢复自动”可清除覆盖。
- **思考模型与长度截断**：思考过程（Thinking Tokens）同样计入输出额度。当模型返回 `length` 截断时，Biny 保留已完成步骤，将回合标为“未完成”并允许继续生成；未执行完的工具调用不会被错误重放。
- **输入容量指示器**：输入区实时呈现最近请求的输入 Token 占上下文窗口的比例（使用 K/M 简写）。缺少声明时采用保守基准（默认 32K 或按输入上限折算），防止无限制超额。

## 图片生成

通过 `biny image generate` / `biny image edit` 调用多模态生图能力：

```sh
biny image models
biny image generate "a cat on a windowsill, afternoon light"
biny image generate --aspect 16:9 "cinematic landscape"
biny image edit /path/to/source.jpg "make the background blue"
```

- **模型配置**：`imageGen.model` 指定默认生图模型（如 `gem:gemini-2.5-flash-image` 或 OpenAI 兼容图片端点）。
- **本地安全模型（NSFW 约束）**：`imageGen.localModel` 专供 `biny selfie take --nsfw` 使用，严格限定为 `localhost`、`127.0.0.0/8` 或 `::1` 的本地 loopback 地址，坚决拒绝远程转发或回退到公网模型。
- **参数控制**：`--aspect`（或 `--size`）覆盖默认比例（如 `16:9`、`1:1`）；`--reference <路径>` 可指定参考图（限 20 MiB 内）。
- **产物与超时**：图片输出至独立临时目录，单张限制 20 MiB；生成超时默认为 5 分钟，下载超时为 30 秒。

## 视频理解

当 Agent 收到视频或需要阅读视频时，可通过视频阅读 Skill 调用 `biny video analyze`：

```sh
biny video analyze /path/to/clip.mp4 "总结关键事件并标出时间戳"
biny video analyze '@attachments/clip.mp4' "视频中的演讲者说了什么？"
```

- **格式与体积**：支持 MP4、MOV、WebM、AVI、MKV 等主流格式；本地文件支持至 2 GB，会话附件路径读取上限 40 MB。
- **执行机制**：优先调用 Gemini 原生接口，视频上传至 Gemini Files API，分析完成后立即触发远端删除。

## 桌面控制（Computer Use）

- 配置项 `computer.enabled` 默认为 `true`，首次实际调用时按需启动底层原生组件，启动前不会无故申请系统权限。
- 在 Desktop「设置 → Computer Use」中统一管理系统权限（辅助功能、屏幕录制）、受信任应用白名单、操作审计日志与画中画镜像；详细规则见 [Computer Use](COMPUTER_USE.md)。

## 本地配置检查与排查

运行 `biny doctor` 可诊断配置有效性：

```bash
biny doctor
```

命令会校验全局配置与当前工作区配置的 JSON 格式、类型约束与模型别名，通过时输出 `configuration: valid`；输出中会自动脱敏任何内联密钥。

### 常见排查速查

| 常见现象 | 排查方向 |
| --- | --- |
| **找不到模型别名** | 检查当前项目 `.biny/settings.json` 的 `defaultModel` 是否存在于全局 `models` 中。 |
| **缺少密钥或凭据失效** | 检查当前运行入口的安全存储（Keychain / Desktop Store）或环境变量 `apiKeyEnv`。 |
| **连接存在但调用失败** | 核对 Provider 端点协议、真实模型 ID、网络连通性及账户额度。 |
| **修改配置后当前轮次未更新** | 模型选择在回合开始时确定，新配置从后续根回合开始生效。 |
| **全局设置被覆盖** | 检查当前项目目录下是否存在 `.biny/settings.json` 覆盖了全局默认模型。 |

配置模式定义见 [schema.ts](../src/config/schema.ts)、[项目设置](../src/config/projectSettings.ts) 与 [paths.ts](../src/config/paths.ts)。权限机制见 [工具与权限](PERMISSIONS.md)。

## 子代理执行预算与权限

子代理默认执行至任务完成、用户取消或遇阻停止，亦可通过全局配置 `extensions.subagent` 设置硬性上限：
- **`maxSteps`**：模型调用最大轮数限制（1–100,000 轮）。
- **`timeoutMs`**：单任务总耗时硬上限（毫秒，含排队时间）。
- **`maxCostUsd`**：任务累计消耗费用上限（需模型价格元数据完整）。
- **`inactivityTimeoutMs`**：连续静默无活动超时（默认 300,000 ms，即 5 分钟），超时后标记为“无响应”并停止。

### 权限与沙箱隔离

- **严格父级审查**：子代理调用的每项工具均逐次通过父会话权限管理器校验。只读任务不暴露写操作与 Bash 工具。
- **命令沙箱**：工作区任务可在同等命令沙箱内执行构建或测试程序；系统无法落实安全限制时拒绝启动。
- **阻断状态回传**：权限被拒或需人工确认时，子代理保存失败现场并停止，卡片显示“权限受阻”或“待父代理处理授权”，由父会话决定后续动作，不私自盲目重试。

## ACP 外部 Agent

Desktop「设置 → 模型服务商」支持通过 Agent Client Protocol（ACP）接入外部 Agent（如 Claude Code 或 Codex）：

### 快速接入步骤

1. **选择预设并登录**：在「设置 → 模型供应商」选择一个预设，按面板给出的命令在终端登录一次。

   | 预设 | 启动命令 | 没有安装时 |
   | --- | --- | --- |
   | Claude Code | `claude-agent-acp` | 用 npx 启动 |
   | Codex | `codex-acp` | 用 npx 启动 |
   | Gemini CLI | `gemini --acp` | 用 npx 启动 |
   | Antigravity CLI | `agy acp` | 需先安装 |
   | Cursor | `cursor-agent acp` | 需先安装 |
   | Pi | `pi-acp` | 用 npx 启动适配器，`pi` 需先安装 |
   | Command Code | `commandcode acp` | 用 npx 启动 |
   | DeepSeek Harness | `dsh --profile acp` | 用 npx 启动 |

2. **连接与测试**：点击「连接并保存」。Biny 会启动临时探测会话验证连通性。

只写命令名时，Biny 先在 PATH 里找，再找 `~/.local/bin`、`/opt/homebrew/bin` 等常见安装目录。都没有时，上表能用 npx 的命令会用 npx 准备 `<包名>@latest`，再由 Biny 在项目目录启动。npx 在 Biny 数据目录的 `npx` 里运行，不读取项目的 `.npmrc` 和 `node_modules`，缓存放在 `npm-cache`，首次启动时限放宽到 3 分钟。其他命令不会自动下载。Antigravity 编辑器自带的同名 `agy` 脚本会被跳过。

### 配置范例与参数

```json
{
  "providers": {
    "external": {
      "type": "acp",
      "acp": {
        "command": "/absolute/path/to/codex-acp",
        "args": [],
        "env": { "API_KEY": "MY_AGENT_KEY" },
        "mcpServers": [],
        "allowMemory": false
      }
    }
  },
  "models": {
    "external-default": { "provider": "external", "model": "default" }
  }
}
```

* `command` / `args`：命令名或绝对路径，以及参数数组（不经 Shell 解析）。预设命令的参数留空时使用上表的参数。
* `env`：映射至子进程的环境变量（默认仅透传 PATH、HOME 等必要系统变量）。
* `timeoutMs`：连接握手超时（默认 30 秒）；`promptTimeoutMs` 为单轮执行超时（默认 30 分钟）。
* `allowMemory`：是否允许向外部 Agent 共享检索到的 Biny 记忆背景（默认 `false`）。
* `mcpServers`：指定转交的已启用 MCP 服务白名单（仅在完全访问模式下允许）。
* **会话绑定**：外部会话关联保存在 `.acp.json` 中，切换命令或账号时需新建聊天。

## 工具模型、视觉模型与 Coding Agent

「设置 → 通用 → 模型」集中了三项选择和 ACP 连接的入口。

**工具模型**（`toolModel`）用于标题、记忆、活动总结等后台任务。

- 不指定时自动选择官方服务的小模型。连接使用第三方地址时，只从这个连接里已添加的型号中选。
- `toolModelThinking` 是后台任务的思考强度：`least`（默认，能关就关）、`medium`、`high`、`model`（型号自己的默认值）。单独指定的记忆模型不受它影响。
- 换模型或强度后会用一次真实的选工具请求测试。超过 2 秒提示偏慢，超过 5 秒提示不适合，每百万 token 输入高于 $0.8 或输出高于 $4 提示偏贵。

**视觉模型**（`visionModel`、`visionModelEnabled`）只为看不到图片的主模型描述图片。

- 主模型明确不支持图片时，图片先转成文字。能力未知时照常发送用户的图片，工具截图交给视觉模型。
- 主模型拒绝图片时，去掉图片重试一次。错误明确表示模型不支持图片时，在本次会话里记住；图片过大、格式不对或原因不明时，只在当前一轮去掉图片。
- 没有开启视觉模型或识别失败时，告诉主模型有一张看不到的图片和保存位置，不中断对话。

**Coding Agent**（`extensions.subagent.runtime`）接手会改动工作区的子任务，只读任务始终由内置 Agent 执行。

- 自动与内置都是 Biny 内置 Agent，自动使用当前对话的模型。要用 Claude Code 或 ACP Agent，需要直接选择。
- 外部 Agent 要求完全访问，且不能执行沙箱、网络限制、步数、费用和目标预算；除 Claude Code 外，也不接受设置了拒绝路径的项目。不满足条件、程序缺失或连接已停用时，在启动前改用内置 Agent，结果末尾写明原因。
- 外部任务启动后失败不会重做。
- Agent 定义自己指定的 `runtime` 或模型优先，无法使用时直接报错。
