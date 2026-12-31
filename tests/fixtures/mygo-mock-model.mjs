// 本地模拟模型：只用于测试与界面回放，按用户消息里的指令产生固定的流式回复和工具调用。
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const encoderDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function startMockModel({ port = 0, log = () => {} } = {}) {
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url?.endsWith("/models")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }] }));
      return;
    }
    const input = JSON.parse(body || "{}");
    requests.push({ input, authorization: request.headers.authorization });
    const plan = planReply(input);
    if (plan.fault) {
      const attempts = requests.filter((entry) => entry.input.tools?.length && JSON.stringify(entry.input.messages) === JSON.stringify(input.messages)).length;
      if (plan.fault.status && attempts <= plan.fault.times) {
        response.writeHead(plan.fault.status, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: plan.fault.message, type: "mock_error" } }));
        return;
      }
    }
    log(`${input.model} stream=${input.stream === true} tools=${input.tools?.length ?? 0} -> ${plan.tool?.name ?? "text"}`);
    const id = `mock-${requests.length}`;
    const base = { id, created: 1, model: input.model };
    if (!input.stream) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ...base, object: "chat.completion", usage: usage(plan.text),
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: plan.text || "好的" } }] }));
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    let open = true;
    response.on("close", () => { open = false; });
    const send = (delta, finish = null, extra = {}) => open && response.write(`data: ${JSON.stringify({
      ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);
    send({ role: "assistant", content: "" });
    for (const piece of plan.reasoning ?? []) { send({ reasoning_content: piece }); await encoderDelay(plan.delay); }
    for (const piece of plan.pieces) { if (!open) return; send({ content: piece }); await encoderDelay(plan.delay); }
    if (plan.fault?.cut) { if (open) response.destroy(); return; }
    if (plan.tool) {
      send({ tool_calls: [{ index: 0, id: `call_${id}`, type: "function", function: { name: plan.tool.name, arguments: JSON.stringify(plan.tool.args) } }] });
      send({}, "tool_calls");
    } else send({}, plan.finish ?? "stop");
    if (open) {
      response.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [], usage: usage(plan.text) })}\n\n`);
      response.end("data: [DONE]\n\n");
    }
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`, requests,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); })
  };
}

function usage(text) {
  return { prompt_tokens: 120, completion_tokens: Math.max(1, Math.round(text.length / 2)), total_tokens: 120 + Math.round(text.length / 2) };
}

function contentText(content) {
  return typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");
}

/** [[tour]]：依次思考、读取、搜索、编辑、执行失败的命令，最后给出结论，覆盖一轮里常见的步骤组合。 */
function tourStep(messages) {
  const start = messages.findLastIndex((message) => message.role === "user" && contentText(message.content).includes("[[tour]]"));
  if (start < 0 || messages.slice(start + 1).some((message) => message.role === "user" && contentText(message.content).startsWith("[Message sent-at"))) return undefined;
  const steps = [
    { reasoning: ["先确认 README 里写了什么，", "再决定怎么改。\n\n", "- 读取现有内容\n- 找到要改的标题\n- 改完后跑一次检查"], tool: { name: "Read", args: { path: "README.md" } } },
    { tool: { name: "Grep", args: { pattern: "示例", path: "." } } },
    { reasoning: ["标题只有一处，可以直接替换。"], tool: { name: "Edit", args: { path: "README.md", old_string: "# 示例", new_string: "# 示例项目\n\n这是测试用的说明。" } } },
    { tool: { name: "Bash", args: { command: "echo 正在检查; echo 缺少文件 >&2; exit 3", description: "检查文档" } } },
    { reasoning: ["检查没有通过，但原因明确。"], text: "README 已更新，检查命令以退出码 3 结束：缺少文件。" }
  ];
  return steps[messages.slice(start + 1).filter((message) => message.role === "tool").length];
}

/** 指令写成 [[名字 参数]]。工具结果回来后给出收尾文字；标题与工具筛选请求不执行指令。 */
function planReply(input) {
  const messages = input.messages ?? [];
  const reply = (text, { delay = 4, size = 6, reasoning } = {}) => ({ text, delay, reasoning, pieces: pieces(text, size) });
  if (!input.tools?.length) {
    const system = contentText(messages.find((message) => message.role === "system")?.content);
    const request = contentText(messages.at(-1)?.content);
    // 回复里没有值得记住的内容；普通文字会被当成记忆存下，再混进后面对话的消息。
    if (request.startsWith("Extract memories from this conversation:")) return reply('["NO_MEMORY"]', { delay: 0, size: 200 });
    if (system.includes('{"tools"')) return reply(JSON.stringify({ tools: [["[[ask", "AskUserQuestion"], ["[[task", "Task"], ["[[tour", "Grep"]].flatMap(([mark, name]) => request.includes(mark) ? [name] : []) }), { delay: 0, size: 200 });
    return reply(`测试：${(/user: (.*)/u.exec(request)?.[1] ?? "对话").replace(/\[\[|\]\]/gu, "").slice(0, 16)}`, { delay: 0, size: 200 });
  }
  const current = messages.slice(messages.findLastIndex((message) => message.role === "assistant") + 1);
  const result = current.findLast((message) => message.role === "tool");
  const tour = tourStep(messages);
  if (tour) return { ...reply(tour.text ?? "", { reasoning: tour.reasoning, delay: 20 }), tool: tour.tool };
  if (result) return reply(`工具已返回：${contentText(result.content).slice(0, 80)}`);
  // 运行时会在用户消息前后附加上下文，只认带发送时间的那一条。
  const user = contentText(current.findLast((message) => message.role === "user" && contentText(message.content).startsWith("[Message sent-at"))?.content)
    .replace(/^\[Message sent-at[^\n]*\n+/u, "").replace(/^[\s\S]*<!-- biny-turn-context:end -->/u, "").trim();
  const command = [...user.matchAll(/\[\[(\S+?)(?:\s+([\s\S]*?))?\]\]/gu)].at(-1);
  switch (command?.[1]) {
    case "write": { const [path, ...rest] = (command[2] ?? "demo.txt").split(" "); return { ...reply(""), tool: { name: "Write", args: { path, content: rest.join(" ") || "由模拟模型写入\n" } } }; }
    case "bash": return { ...reply("先执行一条命令。"), tool: { name: "Bash", args: { command: command[2] ?? "echo hello", description: "执行测试命令" } } };
    case "ask": return { ...reply(""), tool: { name: "AskUserQuestion", args: { questions: [
      { id: "lang", question: "用哪种语言实现？", options: [{ label: "Go", description: "原生界面" }, { label: "TypeScript" }], multiSelect: false },
      { id: "extra", question: "还有补充要求吗？", options: [], multiSelect: false }] } } };
    case "task": return { ...reply(""), tool: { name: "Task", args: { description: "检查文档结构", name: "文档助手", task: command[2] ?? "看看 README 是否完整" } } };
    case "slow": return reply(numbered(Number(command[2] ?? 80)), { delay: 60, size: 12 });
    case "long": return reply(numbered(Number(command[2] ?? 400)), { delay: 1, size: 24 });
    case "think": return reply("思考后的结论：可行。", { reasoning: ["先看约束，", "再比较两种做法，", "最后给出结论。"], delay: 30 });
    case "error": return reply("");
    // [[fail 状态码 次数]]：前几次请求直接报错；[[cut]]：输出一半断开连接；[[length]]：达到长度上限。
    case "fail": {
      const [status, times] = (command[2] ?? "500").split(" ").map(Number);
      return { ...reply("重试后的回答"), fault: { status, times: times || Infinity, message: status === 401 ? "Incorrect API key provided" : "overloaded" } };
    }
    case "cut": return { ...reply("断开之前已经写好的一段回答。", { delay: 20 }), fault: { cut: true } };
    case "length": return { ...reply("写到一半就到了上限"), finish: "length" };
    default: return reply(command?.[1] === "md" ? markdownSample : `收到：${user.slice(0, 120)}`);
  }
}

function pieces(text, size) {
  const characters = Array.from(text);
  const result = [];
  for (let index = 0; index < characters.length; index += size) result.push(characters.slice(index, index + size).join(""));
  return result;
}

function numbered(count) {
  return Array.from({ length: count }, (_, index) => `第 ${index + 1} 行：混排 English 与 \`code\`，用于检查滚动和锚点。`).join("\n\n");
}

const markdownSample = `## 结论

Biny 的 **Runtime Host** 持有运行状态，界面只保留选择和草稿。下面是一段 \`TypeScript\`：

\`\`\`ts
export async function openSession(id: string): Promise<SessionView> {
  const snapshot = await host.snapshot(id); // 只读，不启动模型
  return createView(snapshot);
}
\`\`\`

1. 历史来自磁盘快照
2. 增量来自 Host 事件
   - 以对象身份去重
   - 终态后重读一次

| 状态 | 归属 | 说明 |
| --- | --- | --- |
| 运行 | Host | 断线后按事实恢复 |
| 草稿 | 界面 | 每个会话独立 |

> 引用：不可信内容只渲染，不执行。

链接 [docs](https://example.com/docs) 与文件 [README](README.md)，远程图片 ![图](https://example.com/a.png)。`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const model = await startMockModel({ port: Number(process.argv[2] ?? 18765), log: (line) => console.log(line) });
  console.log(`模拟模型已启动：${model.url}，模型 ID mock-model`);
}
