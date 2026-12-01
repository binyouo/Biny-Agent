/** 工具显示名称不改动执行标识，不猜测带下划线的服务/工具边界。 */
import assert from "node:assert/strict";
import { executionToolLabel } from "../src/desktop/renderer/src/sessionTimeline.js";
assert.equal(executionToolLabel("mcp_Context7_resolve-library-id"), "MCP 工具");
assert.equal(executionToolLabel("mcp_Context7_get-library-docs"), "MCP 工具");
assert.equal(executionToolLabel("mcp_my_server_find_items"), "MCP 工具");
assert.equal(executionToolLabel("Read"), "读取文件");
assert.equal(executionToolLabel("ProcessStatus"), "查看后台命令");
assert.equal(executionToolLabel("mcp_"), "mcp_");
console.log("tool display label tests passed");

assert.equal(executionToolLabel("Bash"), "执行命令");
assert.equal(executionToolLabel("exec"), "运行脚本");
assert.equal(executionToolLabel("run_script"), "运行代码");
assert.equal(executionToolLabel("ToolSearch"), "搜索工具");
// 展示名接在“正在/已”之后作为活动动词，名词式名称会读成“正在Chrome 连接状态”。
assert.equal(executionToolLabel("ChromeRelayStatus"), "检查 Chrome 连接");
assert.equal(executionToolLabel("Grep"), "搜索文件内容");
assert.equal(executionToolLabel("recall_memory"), "检索记忆");
assert.equal(executionToolLabel("custom_plugin_action"), "custom_plugin_action");
assert.equal(executionToolLabel("constructor"), "constructor");
assert.equal(executionToolLabel("__proto__"), "__proto__");
