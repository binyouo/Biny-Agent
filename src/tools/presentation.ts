import type { ToolExposure } from "./types.js";

export type ToolCapabilityGroup = "web" | "browser" | "chrome" | "computer" | "workspace" | "shell" | "planning";
export interface ToolPresentation {
  label: string;
  group?: ToolCapabilityGroup;
  detail?: string;
  selectable?: false;
}

const toolPresentations: Record<string, ToolPresentation> = {
  run_script: { label: "运行代码", selectable: false },
  exec: { label: "运行脚本", selectable: false },
  apply_patch: { group: "workspace", label: "应用文件补丁", detail: "按补丁批量修改项目文件。" },
  recall_memory: { label: "检索记忆", selectable: false },
  save_memory: { label: "保存记忆", selectable: false },
  search_history: { label: "搜索历史", selectable: false },
  read_checkpoint_evidence: { label: "读取恢复证据", selectable: false },
  skill_lookup: { label: "查找技能", selectable: false },
  read_skill_resource: { label: "读取技能资源", selectable: false },
  skill_search: { label: "搜索技能", selectable: false },
  skill_install: { label: "安装技能", selectable: false },
  skill_call: { label: "调用技能", selectable: false },
  TaskCancel: { label: "取消子任务", selectable: false },
  TaskMessage: { label: "补充子任务上下文", selectable: false },
  TaskContinue: { label: "继续子任务", selectable: false },
  TaskReport: { label: "报告子任务进展", selectable: false },
  TaskStatus: { label: "查询子任务", selectable: false },
  PlanStart: { label: "启动计划", selectable: false },
  PlanStatus: { label: "查询计划", selectable: false },
  PlanUpdate: { label: "更新计划", selectable: false },
  PlanDraft: { label: "拟定计划", selectable: false },
  GoalGet: { label: "查看目标", selectable: false },
  GoalUpdate: { label: "更新目标", selectable: false },
  AskUserQuestion: { label: "向用户提问", selectable: false },
  ToolSearch: { label: "搜索工具", selectable: false },
  WidgetReadme: { label: "读取组件说明", selectable: false },
  Glob: { group: "workspace", label: "查找文件", detail: "按文件名或路径模式查找文件，如 src/**/*.ts。" },
  Grep: { group: "workspace", label: "搜索文件内容", detail: "在项目文件中搜索文本或正则表达式。" },
  Read: { group: "workspace", label: "读取文件", detail: "读取文件、附件或已保存的工具输出。" },
  Edit: { group: "workspace", label: "编辑文件", detail: "精确替换文件中的指定文本。" },
  Write: { group: "workspace", label: "写入文件", detail: "新建文件，或覆盖已有文件的全部内容。" },
  Bash: { group: "shell", label: "执行命令", detail: "在工作区执行 Shell 命令，可转入后台运行。" },
  ProcessStatus: { group: "shell", label: "查看后台命令", detail: "查看后台命令的运行状态和输出。" },
  KillShell: { group: "shell", label: "停止后台命令", detail: "停止后台命令及其子进程。" },
  WebFetch: { group: "web", label: "获取网页内容", detail: "抓取网址的原始内容。" },
  WebSearch: { group: "web", label: "搜索网络", detail: "在网上搜索最新信息。" },
  BrowserOpen: { group: "browser", label: "打开网页", detail: "在内置浏览器中打开网址。" },
  BrowserRead: { group: "browser", label: "批量读取网址", detail: "读取最多 8 个网址的正文，读完自动关闭页面。" },
  BrowserListEnvironments: { group: "browser", label: "列出登录环境", detail: "查看可选的独立登录环境。" },
  BrowserListProfiles: { group: "browser", label: "列出浏览器配置", detail: "查看本机可用的浏览器配置。", selectable: false },
  BrowserProfileHistory: { group: "browser", label: "查询浏览历史", detail: "按用户要求查询指定浏览器配置的浏览记录。", selectable: false },
  BrowserReadDom: { group: "browser", label: "读取网页", detail: "读取当前网页的文本和可交互元素。" },
  BrowserDOMSnapshot: { group: "browser", label: "读取网页元素", detail: "读取当前网页的可交互元素及其引用。", selectable: false },
  BrowserLocatorRead: { group: "browser", label: "定位网页元素", detail: "按定位链查询网页元素，不改变页面。", selectable: false },
  BrowserDOMAction: { group: "browser", label: "操作网页元素", detail: "点击、填写或按键操作已读取的网页元素。", selectable: false },
  BrowserLocatorAction: { group: "browser", label: "按定位操作网页", detail: "操作按定位链选中的单个网页元素。", selectable: false },
  BrowserCUA: { group: "browser", label: "按坐标操作网页", detail: "按页面坐标发送鼠标、滚动或键盘输入。", selectable: false },
  BrowserScreenshot: { group: "browser", label: "截取网页", detail: "截取当前网页画面，可另存为 PNG。" },
  BrowserTabFloat: { group: "browser", label: "浮动浏览器标签", detail: "显示或收回当前会话的浏览器标签。", selectable: false },
  BrowserClick: { group: "browser", label: "点击网页", detail: "点击网页上的可见元素。" },
  BrowserType: { group: "browser", label: "填写网页", detail: "向网页输入框或编辑器填写内容。" },
  BrowserPress: { group: "browser", label: "发送网页按键", detail: "向网页发送 Enter、Tab 等按键。" },
  BrowserSelectOption: { group: "browser", label: "选择网页选项", detail: "设置网页下拉列表中的选项。" },
  BrowserSetChecked: { group: "browser", label: "设置网页勾选项", detail: "设置网页复选框或单选框的状态。" },
  BrowserScroll: { group: "browser", label: "滚动网页", detail: "按指定距离滚动网页。" },
  BrowserWait: { group: "browser", label: "等待网页", detail: "等待网页加载完成，或元素出现、消失。" },
  BrowserBack: { group: "browser", label: "后退网页", detail: "返回当前标签的上一页。" },
  BrowserForward: { group: "browser", label: "前进网页", detail: "前往当前标签的下一页。" },
  BrowserReload: { group: "browser", label: "刷新网页", detail: "重新加载当前标签。" },
  BrowserClose: { group: "browser", label: "关闭网页标签", detail: "关闭当前会话打开的浏览器标签。", selectable: false },
  BrowserUpload: { group: "browser", label: "上传文件到网页", detail: "将工作区文件上传到当前网页。" },
  BrowserDownload: { group: "browser", label: "下载网页资源", detail: "保存网页链接、图片或音视频资源。" },
  BrowserExport: { group: "browser", label: "导出网页", detail: "将网页或 Google Workspace 文件导出到工作区。" },
  BrowserViewport: { group: "browser", label: "调整网页视口", detail: "模拟桌面或移动设备视口。", selectable: false },
  BrowserEval: { group: "browser", label: "执行网页脚本", detail: "在当前网页中执行 JavaScript 表达式。", selectable: false },
  BrowserCDP: { group: "browser", label: "发送浏览器协议命令", detail: "执行高级浏览器协议命令，可能读取敏感数据或改变页面。", selectable: false },
  BrowserClipboardRead: { group: "browser", label: "读取剪贴板", detail: "按用户要求读取剪贴板文本或图片。", selectable: false },
  BrowserClipboardWrite: { group: "browser", label: "写入剪贴板", detail: "按用户要求写入剪贴板文本。", selectable: false },
  BrowserDialogStatus: { group: "browser", label: "查看网页对话框", detail: "监听并查看网页弹出的对话框。", selectable: false },
  BrowserDialogRespond: { group: "browser", label: "响应网页对话框", detail: "接受或取消当前网页对话框。", selectable: false },
  BrowserDialogAutoReply: { group: "browser", label: "自动响应网页对话框", detail: "按用户授权自动接受或取消后续对话框。", selectable: false },
  ChromeRelayStatus: { group: "chrome", label: "检查 Chrome 连接", detail: "检查浏览器扩展是否已连接。" },
  ChromeRelayListTabs: { group: "chrome", label: "列出 Chrome 标签", detail: "列出 Chrome 中已打开的网页。" },
  ChromeRelayOpen: { group: "chrome", label: "新建 Chrome 标签", detail: "在 Biny 自己的标签页组里打开网址。" },
  ChromeRelaySelectTab: { group: "chrome", label: "切换 Chrome 标签", detail: "改到另一个标签里继续操作。" },
  ChromeRelayClose: { group: "chrome", label: "关闭 Chrome 标签", detail: "关闭 Biny 自己打开的标签。" },
  ChromeRelayNavigate: { group: "chrome", label: "跳转 Chrome 网页", detail: "在 Biny 的标签中打开网址。" },
  ChromeRelayRead: { group: "chrome", label: "读取 Chrome 网页", detail: "读取网页的文本和可交互元素。" },
  ChromeRelayClick: { group: "chrome", label: "点击 Chrome 网页", detail: "点击网页中的元素。" },
  ChromeRelayHover: { group: "chrome", label: "悬停 Chrome 网页", detail: "把鼠标移到元素上。" },
  ChromeRelayType: { group: "chrome", label: "填写 Chrome 网页", detail: "向输入框填写内容。" },
  ChromeRelayPress: { group: "chrome", label: "发送 Chrome 网页按键", detail: "发送按键或组合键。" },
  ChromeRelaySelectOption: { group: "chrome", label: "选择 Chrome 网页选项", detail: "在下拉列表中选择选项。" },
  ChromeRelayDrag: { group: "chrome", label: "拖动 Chrome 网页元素", detail: "把一个元素拖到另一个元素上。" },
  ChromeRelayScroll: { group: "chrome", label: "滚动 Chrome 网页", detail: "滚动网页或其中的区域。" },
  ChromeRelayWait: { group: "chrome", label: "等待 Chrome 网页", detail: "等待文字、元素或地址出现。" },
  ChromeRelayBack: { group: "chrome", label: "后退 Chrome 网页", detail: "返回上一页。" },
  ChromeRelayForward: { group: "chrome", label: "前进 Chrome 网页", detail: "前往下一页。" },
  ChromeRelayReload: { group: "chrome", label: "刷新 Chrome 网页", detail: "重新加载网页。" },
  ChromeRelayUpload: { group: "chrome", label: "上传文件到 Chrome 网页", detail: "将工作区文件交给网页。" },
  ChromeRelayDownload: { group: "chrome", label: "下载 Chrome 网页资源", detail: "使用当前登录状态把资源保存到工作区。" },
  ChromeRelayScreenshot: { group: "chrome", label: "截取 Chrome 网页", detail: "截取网页画面，可另存为 PNG。" },
  ChromeRelayConsole: { group: "chrome", label: "查看 Chrome 网页日志", detail: "查看网页日志和失败的请求。" },
  ChromeRelayDialog: { group: "chrome", label: "响应 Chrome 对话框", detail: "接受或取消网页对话框。" },
  ChromeRelayEval: { group: "chrome", label: "执行 Chrome 网页脚本", detail: "在网页中执行 JavaScript，需关键权限。", selectable: false },
  ComputerList: { group: "computer", label: "列出应用" },
  ComputerLaunch: { group: "computer", label: "打开应用" },
  ComputerObserve: { group: "computer", label: "查看电脑界面" },
  ComputerAction: { group: "computer", label: "操作电脑" },
  ComputerSequence: { group: "computer", label: "执行连续电脑操作" },
  ComputerMirror: { group: "computer", label: "同步电脑画面" },
  Task: { group: "planning", label: "委派任务", detail: "启动子代理处理多步骤任务。" },
  Skill: { group: "planning", label: "调用技能", detail: "调用已启用的技能或工作流。" },
  TodoWrite: { group: "planning", label: "同步待办", selectable: false, detail: "更新当前多步任务清单并展示进度。" },
  WidgetRenderer: { group: "planning", label: "展示交互组件", detail: "在对话中渲染可交互的图表或页面。" }
};

export function toolPresentation(name: string): ToolPresentation | undefined {
  return Object.hasOwn(toolPresentations, name) ? toolPresentations[name] : undefined;
}

export function toolDisplayName(name: string): string {
  return toolPresentation(name)?.label ?? (name.startsWith("mcp_") && name.length > 4 ? "MCP 工具" : name);
}

export function isToolUserSelectable(tool: { name: string; exposure?: ToolExposure }): boolean {
  return tool.exposure !== "hidden" && tool.exposure !== "model-only" && toolPresentation(tool.name)?.selectable !== false;
}
