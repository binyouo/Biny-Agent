# 活动记录与 Appshots

Biny 的 Activity 模块将本机桌面操作记录为可回溯的会话，从屏幕文字与交互事件中提取工作上下文、项目主题与操作线索，用于查找历史资料、自动生成工作日报与周结，以及为聊天提供近期背景。

Appshots（窗口快照）则提供独立的快捷键，用于抓取当前应用窗口并把截图与可读取的界面文字直接送入聊天草稿中，不依赖持续的后台活动采集。

## 数据流转链路

```mermaid
flowchart TD
    Input[原生输入监听：应用切换、点击、键盘活动] --> Recorder[Desktop Activity Recorder]
    Screen[截图：输入触发、画面变化、心跳] --> Recorder
    Browser[前台浏览器 URL 与标题] --> Recorder
    Recorder --> Events[本地活动会话与事件]
    Recorder --> Images[本地 JPEG 与截图元数据]
    Images --> OCR[本机 OCR]
    OCR --> Text[脱敏 OCR 帧]
    Events --> Analyzer[已结束会话分析]
    Text --> Analyzer
    Text --> Index[本地语义索引]
    Analyzer --> Analysis[项目、主题、实体与摘要]
    Analysis --> Report[日记、日结与周结]
    Analysis --> Memory[长期记忆候选与主题材料]
    Analysis --> Chat[近期建议与聊天引用]
    Index --> Chat
```

* **管理与调度**：采集与分析由 Desktop 主进程中的 `ActivityRecorderService` 管理，原生子进程负责轻量监听、截图与 OCR。
* **CLI 支持**：CLI 查询与报告直接复用本地存储与领域模块；`activity start` 与 `stop` 切换配置，实际采集依赖 Desktop 运行。

### macOS 系统权限

活动记录默认关闭。已有的 `activity.enabled` 配置会保留。启用后，后台采集器会持续检查权限，以便在权限被撤销时停止相关采集。

在「设置 → Computer History」中开启记录。截图需要「屏幕录制」，按键与点击统计需要「辅助功能」。可以在该页按需授权，也可以在「设置 → 通用 → 系统权限」点击「检查权限」，分别管理 Biny 和 Biny Computer Use 的权限。普通聊天不需要这两项权限。

首次记录某个浏览器的网址时，macOS 可能询问是否允许 Biny 控制该浏览器。拒绝后，这个浏览器在前台时不截图，也不记录网址和标题；其他活动照常记录。重新允许后，重新开启记录生效。

## 记录内容与活动会话边界

| 数据类型 | 保存内容与实际作用 |
| --- | --- |
| **输入事件** | 应用切换、鼠标点击、键盘操作计数、锁屏与解锁等时间锚点（键盘仅记录键码与计数，**不记录字符正文**）。 |
| **浏览器事件** | 前台浏览器当前标签的 URL 与标题（自动剔除 URL 登录信息、参数与哈希片段）。通过 AppleScript 读取 Safari、Chrome、Edge、Brave、Arc、Dia、Vivaldi、Opera、Atlas、Comet 等。 |
| **窗口标题** | 浏览器以外的应用最前面窗口的标题，通过辅助功能读取，与浏览器轮询使用同一个间隔。 |
| **桌面截图** | 本地 JPEG 图片，记录捕获时间、目标应用、窗口尺寸与触发原因。 |
| **OCR 文本帧** | 截图提取文字，写入前先隐藏密钥、令牌、银行卡号等敏感内容，再与截图关联。可用 `ocrRedactRules` 增加自己的规则。 |
| **会话分析报告** | 归纳出的项目、标题、主题，以及识别到的 PR、代码提交、人物、版本与工作线索。 |

### 活动会话（Activity Session）定义

- **独立边界**：这里的活动会话是一段连续的桌面活动（区别于聊天会话）。
- **会话流转**：首次有效事件或截图触发会话创建；默认连续空闲 30 秒或锁屏时自动结束会话。浏览器轮询与截图心跳仅附着于当前活跃会话，不单方面无限延长空闲计时；没有人操作、画面也没有变化时，心跳截图不开始新会话。异常退出时没有结束的会话，下次启动时在最后一条记录处结束。
- **采集去重防抖**：捕获会去抖，并通过缩略图直方图和像素差异过滤重复画面；默认防抖 8 秒，心跳 120 秒，画面与浏览器轮询间隔 12 秒，OCR 默认每 3 帧处理 1 次；同一画面的文字识别过后不再重复识别。
- **省电**：用电池时，画面轮询降为三分之一，OCR 频率减半。开启低电量模式、CPU 因过热降速，或 5 分钟没有键鼠操作时，画面轮询和心跳截图暂停（包括只看视频时）。切换应用、点击和输入触发的截图不受影响。

### 应用黑名单排除

在「设置 → Computer History → 不记录的应用」中配置：
- 支持基于 macOS Bundle ID 准确匹配排除目标应用，可从列表选择，也可从访达拖入。
- 排除应用处于前台时，立即停止活动记录与屏幕截图。
- 排除规则仅作用于目标应用本身，不遮挡全屏截图中背景里露出的其他可见窗口。
- Chrome、Edge、Brave、Arc 等浏览器的无痕窗口在最前面时，不截图，也不记录网址和标题。识别无痕窗口需要允许 Biny 控制该浏览器；未授权、读取失败或浏览器没有说明窗口类型时，按无痕窗口处理。Safari 和 Firefox 等其他浏览器不提供窗口类型，仍会截图；需要时先暂停记录或排除该浏览器。

## 后台分析与记忆沉淀

分析器对已结束的活动会话进行结构化总结：
- **脱敏文本输入**：仅将脱敏后的交互事件与 OCR 文本提供给 `toolModel`（不发送截图原图至模型）。
- **节流与合并**：应用启动 2 分钟后首次巡检，之后每 10 分钟处理待分析会话（有用户前台活跃时跳过）。间隔 ≤5 分钟且应用有重叠的相邻会话会自动合并，微小琐碎操作直接标为琐碎，不发起模型请求。
- **记忆沉淀关联**：有价值的分析会提出长期记忆候选并加入主题沉淀；分析结果落库与记忆写入分立，失败不回滚分析，详见 [长期记忆](MEMORY.md)。
- **失败重试**：模型服务不可用（欠费、鉴权失败、限流、网关 5xx、网络故障或上游上下文窗口不足）时，本轮分析立即停止，相关会话保持待分析；会话分析与日报共用退避，从 15 分钟起翻倍、最长 4 小时，成功或更换工具模型后恢复正常节奏。模型返回无法解析等单条会话失败记为失败，30 分钟后自动重试，间隔逐次翻倍、最长 24 小时，每轮最多 3 条，失败 5 次后停止。在「最近会话」点击「重试失败的」，或执行 `biny activity retry-failed`，可将失败记录重新排队并重新计次。单个会话可以直接重新分析，失败时保留原来的结果。

## 检索、报告与日报生成

| CLI 入口 | 实际读取与输出方式 |
| --- | --- |
| `activity sessions` / `show` | 查看历史活动会话、截图元数据与分析详情。 |
| `activity search` | 在本地活动 OCR 文本中进行关键词精确匹配。 |
| `activity search semantic` | 使用本地 `multilingual-e5-small` 检索 OCR 向量（离线可用）。 |
| `activity digest` | 汇总当前会话、今日耗时与近期已分析项目（不消耗大模型）。 |
| `activity report today` | 读取今日分析生成日记骨架；传 `--narrative` 调用模型生成自然语言叙事。 |
| `activity summary daily / weekly` | 聚合应用时长、活动峰值与关键时刻（支持日结与周结）。 |

- **日报生成策略**：默认只在来源未改变时复用缓存；会话分析更新或重新分析后，再次读取自动重建日报。
- **聊天建议与问候**：新建聊天时可基于近 48 小时的活动分析生成近期建议；纯问候可自然提及近期项目，不虚构未发生的行为。

## 存储、清理与数据安全

- **本地存储**：数据（会话、事件、OCR、分析、摘要）统一存放在全局 `agent.sqlite` 数据库中。
- **截图目录与轮换**：JPEG 图片默认存储于 `~/.biny/agent/activity-records/snapshots/`（可通过 `activity.outputDirectory` 修改）。设置 `BINY_AGENT_DIR` 后，默认位置随数据目录改为其中的 `activity-records/snapshots/`。
  * 换成别的文件夹后，新截图写入新位置，旧截图留在原处，仍可查看、清理和计入配额。可以选已有内容的文件夹：Biny 不改它的权限，清理时只删除自己写入的截图。文件夹不在（例如外接磁盘没有连接）时，清除记录会列出没能删除的位置。
  * 截图按生命周期由 `hot` 逐步降级为 `warm` 和 `cold`（自动降低分辨率与压缩率）。
  * 超过 30 天且超出配额（默认上限 10,240 MiB）的冷数据自动清理。
  * 删除截图记录会级联删除关联的 OCR 文本与向量，但活动会话与分析摘要依然保留。

## Appshots

Appshots 专注于单次、手动的应用窗口捕获，支持通过全局快捷键将当前窗口的画面与文字直接带入聊天：

### 核心体验与流程

1. **快捷键触发**：按预设的全局热键（支持双击修饰键或组合键），伴随快门声触发捕获。
2. **窗口核对与动效**：系统核对前台窗口并提取截图，截图带着源应用图标平滑飞入聊天草稿区。
3. **辅助文字补全**：随后读取当前窗口的辅助功能（Accessibility）文字并注入草稿上下文，不发往公网。
4. **即刻使用**：捕获结果作为附件置于草稿，等待用户补充说明后一并发送；不直接请求大模型。

### 快捷键与设置

在 Desktop「设置 → Appshots」中配置：
- **热键形式**：支持双击单个修饰键（如双击 `Option` / `Command`）或组合键。
- **投递目标**：可配置投递至「当前聊天草稿」或「新建任务草稿」。
- **状态维护**：系统每分钟巡检快捷键监听健康状态，遇系统事件导致失效时自动重注热键。

## 配置与查询 CLI

```bash
biny activity config --json
biny activity config set jpegQuality 100 --json
biny activity config set ocrRedactRules '["EMP-\\d+"]' --json
biny activity status --json
biny activity sessions --json
biny activity retry-failed --json
biny activity show <session-id> --json
biny activity search "项目名称" --json
biny activity report today --skeleton --json
```

`ocrRedactRules` 对应设置页的「脱敏规则」，每项是一条正则表达式；命中的文字在保存前替换为 `[REDACTED:CUSTOM]`，重叠的命中合并为一段。写错的规则按原文匹配，并在设置页提示是第几条。规则在单独的线程里执行，单次超过 1 秒时停止执行，隐藏这张截图的全部文字并提示。

`src/activity/alma/` 与 `native/activity-browser-tab/` 中的代码来自 [Alma](https://github.com/yetone/alma)，来源文件与改动写在各文件开头。

实现入口：[采集宿主](../src/desktop/electron/main/ActivityRecorderService.ts)、[存储](../src/activity/store.ts)、[分析](../src/activity/analyzer.ts)、[语义检索](../src/activity/semanticSearch.ts)、[Appshots](../src/computer/appshots.ts)。窗口控制与镜像见 [Computer Use](COMPUTER_USE.md)。
