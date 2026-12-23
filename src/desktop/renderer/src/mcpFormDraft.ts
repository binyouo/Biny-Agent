import type {
  DesktopMcpCatalogInstallation,
  DesktopMcpFieldAction,
  DesktopMcpFieldMutation,
  DesktopMcpRemoteProtocol,
  DesktopMcpServerDraft,
  DesktopMcpTransport
} from "../../protocol.js";

export interface FieldRow {
  key: string;
  value: string;
  action: DesktopMcpFieldAction;
  placeholder?: string;
  required?: boolean;
}

export interface McpDraftForm {
  name: string;
  description: string;
  transport: DesktopMcpTransport;
  command: string;
  argsText: string;
  savedArgs?: string[];
  cwd: string;
  stderr: "ignore" | "inherit" | "pipe";
  url: string;
  remoteProtocol: DesktopMcpRemoteProtocol;
  oauthEnabled?: boolean;
  oauthClientId?: string;
  oauthScopes?: string;
  oauthRedirectPort?: string;
  startupTimeoutMs: string;
  timeoutMs: string;
  env: FieldRow[];
  headers: FieldRow[];
  savedEnvKeys: string[];
  savedHeaderKeys: string[];
}

export const EMPTY_DRAFT: McpDraftForm = {
  name: "",
  description: "",
  transport: "stdio",
  command: "",
  argsText: "",
  cwd: "",
  stderr: "ignore",
  url: "",
  remoteProtocol: "streamable-http",
  startupTimeoutMs: "",
  timeoutMs: "",
  env: [],
  headers: [],
  savedEnvKeys: [],
  savedHeaderKeys: []
};

export function toProtocolDraft(draft: McpDraftForm): DesktopMcpServerDraft {
  const name = draft.name.trim();
  if (!name) throw new Error("请输入服务器名称。");
  const startupTimeoutMs = draft.startupTimeoutMs.trim() ? Number(draft.startupTimeoutMs.trim()) : undefined;
  if (startupTimeoutMs !== undefined && (!Number.isInteger(startupTimeoutMs) || startupTimeoutMs < 1_000 || startupTimeoutMs > 600_000)) throw new Error("启动超时需要是 1000 到 600000 之间的整数。");
  const timeoutMs = draft.timeoutMs.trim() ? Number(draft.timeoutMs.trim()) : undefined;
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 600_000)) throw new Error("请求超时需要是 1000 到 600000 之间的整数。");
  const redirectPort = draft.oauthRedirectPort?.trim() ? Number(draft.oauthRedirectPort) : undefined;
  if (redirectPort !== undefined && (!Number.isInteger(redirectPort) || redirectPort < 1024 || redirectPort > 65535)) throw new Error("OAuth 回调端口需要是 1024 到 65535 之间的整数。");
  return {
    name,
    description: draft.description.trim() || undefined,
    transport: draft.transport,
    command: draft.transport === "stdio" ? draft.command.trim() || undefined : undefined,
    args: draft.savedArgs && draft.argsText === argumentsText(draft.savedArgs) ? draft.savedArgs : parseArguments(draft.argsText),
    cwd: draft.cwd.trim() || undefined,
    stderr: draft.stderr,
    url: draft.transport === "remote" ? draft.url.trim() || undefined : undefined,
    remoteProtocol: draft.transport === "remote" ? draft.remoteProtocol : undefined,
    oauth: draft.transport === "remote" && draft.oauthEnabled ? {
      clientId: draft.oauthClientId?.trim() || undefined,
      scopes: draft.oauthScopes?.trim() ? draft.oauthScopes.trim().split(/\s+/u) : undefined,
      redirectPort
    } : undefined,
    startupTimeoutMs,
    timeoutMs,
    env: toFieldMutations(draft.env, draft.savedEnvKeys),
    headers: toFieldMutations(draft.headers, draft.savedHeaderKeys)
  };
}

export function toFieldMutations(rows: FieldRow[], persistedKeys: string[]): DesktopMcpFieldMutation[] {
  const mutations: DesktopMcpFieldMutation[] = [];
  const remaining = new Set<string>();
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    remaining.add(key);
    if (row.action === "keep" && !row.value) {
      mutations.push({ key, action: "keep" });
      continue;
    }
    if (row.action === "set" && !row.value && row.required) throw new Error(`请填写 ${key} 的值。`);
    if (row.action === "set" && !row.value) continue;
    mutations.push({ key, action: row.action, value: row.action === "set" ? row.value : undefined });
  }
  for (const key of persistedKeys) {
    if (!remaining.has(key)) mutations.push({ key, action: "clear" });
  }
  return mutations;
}

/** 多行时一行一个参数；只有一行时按空格拆分，引号里的空格保留。 */
export function parseArguments(value: string): string[] {
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.length > 1) return lines.map((line) => line.replace(/^(["'])(.*)\1$/u, "$2"));
  return (lines[0]?.match(/(?:[^\s"']+|"[^"]*"|'[^']*'|["'])+/gu) ?? []).map((part) => part.replace(/"([^"]*)"|'([^']*)'/gu, "$1$2"));
}

/** 参数在编辑框里的写法。唯一的参数含空格时加引号，避免再次读取时被拆开。 */
export function argumentsText(args: string[]): string {
  const [only] = args;
  if (args.length !== 1 || !only || !/[\s"']/u.test(only)) return args.join("\n");
  return only.includes('"') ? `'${only}'` : `"${only}"`;
}

export function parameterValues(installation: DesktopMcpCatalogInstallation): Record<string, string> {
  return Object.fromEntries(installation.parameters.map((parameter) => [parameter.key, ""]));
}

export function parseClipboardConfig(value: unknown): McpDraftForm | undefined {
  if (!isRecord(value)) return undefined;
  const servers = isRecord(value.mcpServers) ? value.mcpServers : value;
  const first = Object.entries(servers).find(([, candidate]) => isRecord(candidate));
  if (!first || !isRecord(first[1])) return undefined;
  const config = first[1];
  const transport: DesktopMcpTransport = typeof config.url === "string" ? "remote" : "stdio";
  return {
    ...EMPTY_DRAFT,
    name: first[0],
    description: typeof config.description === "string" ? config.description : "",
    transport,
    command: typeof config.command === "string" ? config.command : "",
    ...savedArguments(Array.isArray(config.args) ? config.args.filter((item): item is string => typeof item === "string") : []),
    cwd: typeof config.cwd === "string" ? config.cwd : "",
    stderr: config.stderr === "inherit" || config.stderr === "pipe" ? config.stderr : "ignore",
    url: typeof config.url === "string" ? config.url : "",
    remoteProtocol: config.transportProtocol === "sse" || config.type === "sse" ? "sse" : "streamable-http",
    oauthEnabled: isRecord(config.oauth),
    oauthClientId: isRecord(config.oauth) && typeof config.oauth.clientId === "string" ? config.oauth.clientId : "",
    oauthScopes: isRecord(config.oauth) && Array.isArray(config.oauth.scopes) ? config.oauth.scopes.filter((scope): scope is string => typeof scope === "string").join(" ") : "",
    oauthRedirectPort: isRecord(config.oauth) && typeof config.oauth.redirectPort === "number" ? String(config.oauth.redirectPort) : "",
    startupTimeoutMs: typeof config.startupTimeoutMs === "number" ? String(config.startupTimeoutMs) : "",
    timeoutMs: typeof config.timeoutMs === "number" ? String(config.timeoutMs) : "",
    env: recordRows(config.env),
    headers: recordRows(config.headers)
  };
}

export function savedArguments(args: string[]): Pick<McpDraftForm, "argsText" | "savedArgs"> {
  return { argsText: argumentsText(args), savedArgs: args };
}

function recordRows(value: unknown): FieldRow[] {
  if (!isRecord(value)) return [];
  return Object.entries(value).filter(([, candidate]) => typeof candidate === "string").map(([key, candidate]) => ({ key, value: String(candidate), action: "set" }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
