# 浏览器

Biny 提供两套互为补充的浏览器执行环境：
- **内置浏览器（Built-in Browser）**：由 Desktop 本地维护，适合新网页抓取、自动化操作与项目本地预览（支持多账号环境隔离）。
- **Chrome Relay**：连接用户日常使用的 Chrome，在 Biny 自己的标签页组里使用已有的登录状态，不动用户的标签页。

## 执行架构与运行链路

### 内置浏览器执行端

内置浏览器由 Desktop 内部的执行端管理。Agent 可通过工具向执行端发送导航、读取与交互请求，执行端返回文本正文、DOM 快照与定位引用：
- **首屏渲染观察（`BrowserOpen`）**：在 HTML 解析完成后即刻读取，正文和控件为空时最多等待 8 秒以捕获异步客户端渲染。默认返回至多 12,000 字符文本与可见控件短引用（`ref`）。
- **动态更新观察（`BrowserReadDom`）**：页面发生状态变化或需阅读更多正文时调用，支持通过 `maxCharacters` 扩展字符上限。
- **动作结果**：点击、输入、按键、选择、滚动和前进后退会等网页停下，再返回操作后的页面和新的短引用。网页没有任何可见变化时标明 `effect: "none"`，输入框的实际内容放在 `focusedValue`。
- **会话之间互不等待**：每个会话操作自己的标签，一个慢网页不会挡住其他会话。用户正在看自己打开的网页时，Agent 的新标签开在后面；做好的网页用 `show: true` 显示给用户。Agent 点击要开新标签的链接时，在它自己的标签里打开，可以后退回来。
- **浮窗与交互（`BrowserTabFloat`）**：可将当前会话的标签页弹出为置顶独立浮窗或收回侧栏，便于人工观察与核验。

### Chrome Relay 连接链路

```mermaid
flowchart LR
    Tool[Agent 浏览器工具] --> Relay[Desktop 本机 Relay]
    CLI[biny browser] --> HTTP[回环 HTTP 与 Bearer 鉴权]
    HTTP --> Relay
    Relay <-->|鉴权 WebSocket| Extension[Chrome 扩展]
    Extension --> Tab[Biny 标签页组]
```

- **自己的标签**：每个会话在自己的标签页组里工作（“Biny”“Biny 2”），新标签开在用户当前标签后面。指名用户的标签时，Biny 用同一网址另开一个标签，不操作、不关闭用户的标签；用户在原标签里没提交的内容不会带过来。
- **自动连接**：Desktop 把端口和凭据写进扩展目录的 `config.json`（仅本人可读），扩展自己连接。服务只监听 `127.0.0.1`，要求凭据和扩展来源，网页发来的请求一律拒绝。
- **并发与断线**：同一浏览器可以同时承载多个会话的操作，取消或超时只影响那一次操作。Desktop 重启或扩展短暂断开时会等它连回来。已派发的点击、输入等操作中断后标记为结果未知，不自动重放。
- **动作结果**：每次操作返回做了什么、是否没有效果、有没有打开新标签或对话框，以及操作后的页面。
- **调试提示条**：操作期间 Chrome 会显示“Biny Browser 已开始调试此浏览器”，最后一次操作 20 秒后消失。点提示条上的“取消”会停下 Biny。

扩展的操作引擎改自 [Alma](https://github.com/yetone/alma)（MIT）。

## 选择入口速查

| 任务需求 | 推荐入口 | 核心特点 |
| --- | --- | --- |
| **检索资料或抓取公开静态网页** | `WebSearch`、`WebFetch` | 轻量快速，不启动图形化浏览器页面。 |
| **并发批量抓取（多 URL）** | `BrowserRead` | 一次最多处理 8 个网址，自动分配临时无界面标签并行提取。 |
| **在 Biny 内打开页面、填写表单、查看预览** | `BrowserOpen` / `BrowserReadDom` / `BrowserDOMAction` | 依托内置浏览器，支持 DOM 快照、Locator 语义定位与多账号环境。 |
| **操作用户当前已登录的日常 Chrome** | Chrome Relay（`biny browser`） | 复用用户真实浏览器的登录 Cookie 与会话。 |

* **终端 CLI 控制**：操作内置浏览器使用 `biny iab`，操作 Chrome Relay 使用 `biny browser`，命令示例详见 [CLI 使用指南](CLI_USAGE.md#内置浏览器)。

## 内置浏览器环境与多账号隔离

内置浏览器提供独立的「环境（Environment）」概念，用于多账号隔离与测试：
- **环境隔离**：每个环境独占 Cookie 与本地存储，标签页标有专属环境颜色；内置默认环境可直接使用。
- **环境管理**：支持在环境菜单中新建、更名、配置代理或清空自定义环境数据（默认环境受保护，不可删除或清空）。
- **复制登录状态**：可以把一个环境的 Cookie 复制到另一个环境。目标环境原有的 Cookie 会先清除；个别 Cookie 写入失败时继续复制其余的，并说明数量。
- **网页权限**：网页要使用摄像头、麦克风、位置、通知、剪贴板读取或打开其他应用时，先询问正在看这个网页的人。同意在应用退出前对同一网站有效，拒绝在页面重新加载前有效。没有人在看的页面（例如 Agent 在后台打开的）一律拒绝。
- **键盘**：面板里的网页拿到焦点时，应用自己的快捷键和「编辑」菜单照常可用，其余组合键交给网页。Agent 按键时可以带修饰键，例如 `Meta+a`、`Shift+Tab`。
- **Agent 调用绑定**：Agent 可通过 `BrowserListEnvironments` 查看已有环境并在 `BrowserOpen` 时指定；未指定时自动沿用当前标签的环境设置。

## 连接 Chrome 扩展（Chrome Relay）

1. 启动 Biny Desktop，在「设置 → 浏览器」点击「打开扩展目录」，或在终端执行 `biny browser setup`。
2. 在 Chrome 打开 `chrome://extensions/`，开启右上角「开发者模式」，点击「加载已解压的扩展程序」载入该目录。
3. 扩展会自己连接，设置页显示「已连接」。

扩展不是从该目录载入时读不到凭据，需要在设置页复制配对地址，粘贴到扩展弹窗的「高级」里。「断开连接」会让凭据立即失效，直到重新连接。

更新 Biny 后，扩展在下次连接时自动重新加载成新版本。更早安装的扩展还不会自己更新，设置页会提示在 `chrome://extensions/` 里手动重新加载一次。

## 标签操作与语义定位

### 常用操作命令

```bash
biny browser status --json
biny browser tabs
biny browser open https://example.com/
biny browser read --interactive
biny browser click e12
biny browser type e5 '查询文本' --submit
biny browser press Escape
biny browser close
```

不写 `--tab` 时操作当前会话的标签；连接了多个浏览器时用 `--browser` 指定。`e12` 是读取结果里的元素编号，也可以写 CSS 选择器。

### 语义定位与 DOM 操作

- **链式 Locator（`BrowserLocatorRead` / `BrowserLocatorAction`）**：
  * 支持 `getByRole`、`getByText`、`getByLabel`、`getByPlaceholder`、`getByTestId` 等语义选择器。
  * 破坏性动作（如点击、输入、勾选）要求**唯一定位**；若有多个匹配项，须先用 `count` 确定数量，再通过 `first`、`last` 或 `nth` 精确指定。
- **DOM 快照与短引用（`BrowserDOMSnapshot` / `BrowserDOMAction`）**：
  * 为视口内可交互元素分配临时短引用（`ref`，如 `e2`）。
  * 执行点击或输入后旧快照失效，结果里带有新快照。
- **直接坐标输入（`BrowserCUA`）**：基于当前视口 CSS 像素坐标模拟点击、双击、移动与按键，执行失败时会自动释放按压状态。
- **后台标签**：操作没有显示在屏幕上的网页时，Biny 让它按可见状态运行。内置浏览器在停下 30 秒后恢复，个人 Chrome 里的标签在 20 秒后恢复。

## 截图、等待与数据导出

- **屏幕截图（`BrowserScreenshot`）**：
  * 默认直接将图像数据交由大模型视觉解析（最长边等比缩放至 1600 像素，大小 ≤1 MiB），不额外写入磁盘。
  * 支持传 `path` 将原始 PNG 保存至工作区；支持 `fullPage: true` 截取整页（上限 3200 万像素）。
- **文件上传与下载**：
  * **网页下载**：在 MyGo 的浏览器面板里触发的下载直接存进系统的「下载」文件夹，完成后可以从提示里定位文件；浮动窗口里的下载先选择保存位置。Agent 在后台打开、没有人在看的页面不能下载。
  * **上传（`BrowserUpload`）**：通过文件 input 控件上传工作区文件，单次总量限制 8 MiB。
  * **下载与导出（`BrowserExport`）**：支持将页面导出为 PDF、HTML、MHTML 或 Markdown；支持 Google Docs、Sheets、Slides 的原生格式导出，单文件上限 8 MiB。

## 弹窗处理与剪贴板

- **网页对话框（Alert / Confirm / Prompt）**：
  * 用户正在面板或浮窗里看这个网页时，由用户回答。用户没在看时，Agent 要先用 `dialog watch` 监听才能回答；没有监听的弹窗按“取消”处理，并写进这次操作的结果。
  * 操作打开了弹窗会立即返回，网页等弹窗回答后才继续；支持人工授权后通过 `dialog auto accept` / `dismiss` 自动化响应，主页面跳转后自动撤销授权。
- **系统剪贴板（`BrowserClipboardRead` / `BrowserClipboardWrite`）**：
  * 直接读写操作系统级剪贴板，严格遵循 Biny 权限审批，敏感文本不写入持久化聊天历史。
  * Agent 在网页里按复制、剪切或粘贴的快捷键会被拒绝，需要剪贴板时使用这两个工具。

## 外部并行浏览器（PinchTab）

当需要多进程隔离或 Desktop 端不可用时，Browser Skill 支持调用本地已运行的 PinchTab 实例。PinchTab 独立于 Biny 运行，操作时应创建临时实例并在用后主动销毁，严禁绕过站点安全校验。

## 故障排查

| 常见问题 | 排查建议 |
| --- | --- |
| **提示 Chrome 未连接** | 按设置页显示的状态处理：未安装时按步骤安装，未连接时打开浏览器并确认扩展已启用，提示重新加载时在 `chrome://extensions/` 重新加载。 |
| **元素未找到或不可点击** | 重新调用 `BrowserReadDom` 或快照确认元素是否可见、被遮挡或在滚动视口外。 |
| **操作超时或返回 Unknown** | 网络慢或执行未决时，先重新读取页面以核对真实落盘状态，切勿盲目重复重放。 |

授权说明见 [工具与权限](PERMISSIONS.md)，底层实现见 [Relay 连接与请求](../src/browser/BrowserRelay.ts) 与 [请求与目标协议](../src/browser/relayProtocol.ts)。
