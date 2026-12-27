/** 用 MCP 服务器作为记忆来源，参考 Alma 的 server-go/internal/memories/g343_mcpmemory.go。 */

export interface McpMemoryTool {
  name: string;
  inputSchema: Record<string, unknown>;
}

export interface McpMemoryHost {
  /** 服务器的工具定义；没有这个服务器或未启用时返回 undefined。 */
  serverTools(serverName: string): readonly McpMemoryTool[] | undefined;
  callServerTool(serverName: string, toolName: string, args: Record<string, unknown>, signal?: AbortSignal, rawResult?: boolean): Promise<unknown>;
}

/** 回复要等检索结束，更慢的服务器按没有结果处理。 */
export const mcpMemoryTimeoutMs = 8_000;

const toolPatterns = [/memor(?:y|ies)[_-]?search|search[_-]?memor/iu, /^(?:recall|recall_memories|retrieve_memories)$/iu];
const folderArguments = ["project_path", "projectPath", "project_dir", "projectDir", "workspace_path", "workspacePath", "cwd"];

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function pickMemorySearchTool<T extends { name: string }>(tools: readonly T[]): T | undefined {
  for (const pattern of toolPatterns) {
    const tool = tools.find(({ name }) => pattern.test(name));
    if (tool) return tool;
  }
  return undefined;
}

/** 接收项目文件夹的参数。只叫 project 的参数要在说明里提到文件夹才算，否则它多半是项目名。 */
function folderArgument(properties: Record<string, unknown>): string | undefined {
  const description = record(properties.project)?.description;
  if (typeof description === "string" && /folder|director|path/iu.test(description)) return "project";
  return folderArguments.find((name) => Object.hasOwn(properties, name));
}

/** 用用户的消息查找服务器里的记忆，返回每条的正文；没有连上、没有检索工具、出错或超时时抛出错误。 */
export async function searchMcpMemory(host: McpMemoryHost, options: {
  server: string; query: string; limit: number; projectFolder?: string; signal?: AbortSignal; timeoutMs?: number;
}): Promise<string[]> {
  const { server, query, limit, projectFolder, signal } = options;
  signal?.throwIfAborted();
  const tool = pickMemorySearchTool(host.serverTools(server) ?? []);
  if (!tool) throw new Error(`${server} is not connected or has no memory search tool.`);
  const properties = record(tool.inputSchema.properties) ?? {};
  const named = (names: string[]) => names.find((name) => Object.hasOwn(properties, name));
  const args: Record<string, unknown> = { [named(["query", "q", "text", "search"]) ?? "query"]: query };
  const limitName = named(["limit", "max_results", "maxResults", "top_k", "topK", "count"]);
  if (limitName) args[limitName] = limit;
  const timeoutMs = options.timeoutMs ?? mcpMemoryTimeoutMs;
  const ask = async (input: Record<string, unknown>): Promise<string[]> => {
    const timeout = new AbortController();
    const abort = () => timeout.abort(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_resolve, reject) => {
        timeout.signal.addEventListener("abort", () => reject(timeout.signal.reason), { once: true });
        timer = setTimeout(() => timeout.abort(new DOMException(`${server} did not answer within ${String(Math.round(timeoutMs / 1_000))}s.`, "TimeoutError")), timeoutMs);
      });
      return parseMcpMemories(await Promise.race([host.callServerTool(server, tool.name, input, timeout.signal, true), late]));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  };
  const folderName = projectFolder === undefined ? undefined : folderArgument(properties);
  let memories: string[];
  try {
    memories = await ask(folderName === undefined ? args : { ...args, [folderName]: projectFolder });
  } catch (error) {
    signal?.throwIfAborted();
    // 不认识这个文件夹的服务器（例如在另一台电脑上）仍可能有不属于任何项目的记忆；超时的不再问第二次。
    if (folderName === undefined || error instanceof Error && error.name === "TimeoutError") throw error;
    memories = await ask(args);
  }
  return memories.slice(0, Math.max(1, limit));
}

/** 结果带有条目列表（structuredContent 或 JSON 文本）时逐条返回，否则整段文字算一条。 */
export function parseMcpMemories(result: unknown): string[] {
  const response = record(result);
  const text = (Array.isArray(response?.content) ? response.content : [])
    .flatMap((part) => record(part)?.type === "text" && typeof record(part)?.text === "string" ? [record(part)!.text as string] : [])
    .join("\n\n").trim();
  if (response?.isError) throw new Error(text || "The MCP tool returned an error.");
  let rows = memoryRows(response?.structuredContent);
  if (!rows && /^[[{]/u.test(text)) {
    try { rows = memoryRows(JSON.parse(text)); } catch {}
  }
  if (!rows) return text ? [text] : [];
  return rows.flatMap((row) => {
    if (typeof row === "string") return row.trim() ? [row.trim()] : [];
    const item = record(row);
    const content = item && ["content", "text", "memory", "body", "value"].map((key) => item[key])
      .find((value): value is string => typeof value === "string" && value.trim().length > 0);
    return content ? [content.trim()] : [];
  });
}

function memoryRows(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  const object = record(value);
  return object && ["memories", "results", "items", "data"].map((key) => object[key]).find(Array.isArray);
}
