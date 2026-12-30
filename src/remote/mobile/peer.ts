/**
 * 手机应用的主机端：在已认证的加密通道里提供它使用的 HTTP 路由与 WebSocket。
 *
 * 手机应用移植自 Alma 的 iOS 客户端，路径与字段沿用它的后端接口；这里只实现 Biny 有对应能力的部分，
 * 其余一律 404，手机据此隐藏或降级。不提供任意文件读取，也不能从手机放宽电脑上的权限。
 */
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readAttachmentBytes } from "../../attachments/store.js";
import { attachmentRelativePath } from "../../attachments/paths.js";
import { personalEmojiSchema } from "../../runtime/personalPolicy.js";
import { remoteDeviceSchema, type RemoteDeviceInfo, type RemoteHostProvider, type RemoteMobilePeer, type RemotePeerSession } from "../api.js";
import { remoteImageType, remoteUploadMaxBytes } from "../upload.js";
import { createMobileHost, MobileError, type MobileEvents, type MobileGenerate, type MobileJson, type MobileUpload } from "./host.js";
import { personalApprovalJson, personalJobRuns, personalJobs, personalRunJson, personalTodayJson } from "./personal.js";
import { attachmentUrl } from "./rows.js";
import { openMobileScreen } from "./screen.js";
import { createMobileTunnel, type MobileRequest, type MobileResponse, type MobileSocket, type MobileSocketHandler } from "./tunnel.js";

const identifyTimeoutMs = 10_000;
const imageCacheBytes = 50 * 1024 * 1024;
const imageExtensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const mimePattern = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/iu;
const cachedImage = /^\/api\/gallery\/cache\/([a-f0-9]{64}\.(?:png|jpg|gif|webp))$/u;
// 这些页面在 Biny 里没有对应功能，手机据此不显示入口。
// 最后三项不在手机的「显示的功能」设置里，只用来隐藏按钮。
// boards、legion、simulator 和设置里的 herdrEnabled 只有移除 herdr 之前安装的 App 才读，它们缺了会当作开启。
const hiddenFeatures = ["bots", "boards", "legion", "goals", "scheduledSend", "promptOptimize", "git", "terminal", "browser", "outputs", "simulator", "providers", "projectEditing", "dedupeReplies"];

// 手机断线重连后仍可能用先前上传得到的地址发送，所以按主机保存，不随一条通道释放。
const imageCaches = new WeakMap<RemoteHostProvider, Map<string, { type: string; bytes: Buffer }>>();

export function createRemoteMobilePeer(provider: RemoteHostProvider, session: RemotePeerSession | undefined, send: (frame: unknown) => void, close: () => void): RemoteMobilePeer {
  let device: RemoteDeviceInfo | undefined;
  let hostName: string | undefined;
  let rejected = false;
  let release: (() => void) | undefined;
  const waiting = new Set<() => void>();
  const host = createMobileHost(provider, () => device?.id ?? "");
  const images = imageCaches.get(provider) ?? new Map<string, { type: string; bytes: Buffer }>();
  imageCaches.set(provider, images);

  /** 每个 HTTP 请求都带设备标识；登记之前不处理任何请求。 */
  const identify = (request: MobileRequest): void => {
    if (rejected) throw new MobileError(403, "device_revoked");
    if (device) return;
    const parsed = remoteDeviceSchema.safeParse({ id: request.headers["x-biny-device"]?.toLowerCase(), name: deviceName(request.headers["x-biny-device-name"]), app: "Biny iOS" });
    if (!parsed.success) throw new MobileError(400, "This phone did not say which device it is.");
    try { hostName = session?.identify(parsed.data).hostName; }
    catch { rejected = true; throw new MobileError(403, "device_revoked"); }
    device = parsed.data;
    release = provider.personalPages?.subscribe?.(() => host.event("personal_state_changed", {}));
    for (const resolve of waiting) resolve();
    waiting.clear();
  };
  const identified = async (): Promise<RemoteDeviceInfo> => {
    if (!device && !rejected) await new Promise<void>(resolve => {
      const done = (): void => { clearTimeout(timer); waiting.delete(done); resolve(); };
      const timer = setTimeout(done, identifyTimeoutMs);
      waiting.add(done);
    });
    if (!device) throw new Error("Identify this device before opening sockets.");
    return device;
  };

  const cacheImage = (bytes: Buffer): string => {
    const type = remoteImageType(bytes);
    if (!type) throw new MobileError(415, "Only PNG, JPEG, GIF and WebP images are supported.");
    const name = `${createHash("sha256").update(bytes).digest("hex")}.${imageExtensions[type]!}`;
    images.delete(name);
    images.set(name, { type, bytes });
    let total = [...images.values()].reduce((sum, image) => sum + image.bytes.length, 0);
    for (const [key, image] of images) {
      if (total <= imageCacheBytes || key === name) break;
      images.delete(key);
      total -= image.bytes.length;
    }
    return `/api/gallery/cache/${name}`;
  };
  const uploadOf = (part: MobileJson, threadId: string): MobileUpload => {
    const url = typeof part.url === "string" ? part.url : "";
    const label = typeof part.filename === "string" && part.filename.trim() ? part.filename.trim().slice(0, 240) : undefined;
    const cached = cachedImage.exec(url.startsWith("/") ? url : safePath(url));
    if (cached) {
      const image = images.get(cached[1]!);
      if (!image) throw new MobileError(410, "图片已过期，请重新添加后再发送。");
      return { name: label ?? cached[1]!, mimeType: image.type, bytes: image.bytes };
    }
    const stored = storedAttachment(url, threadId);
    if (stored) {
      const mimeType = typeof part.mediaType === "string" && mimePattern.test(part.mediaType) ? part.mediaType.toLowerCase() : "application/octet-stream";
      return { name: label ?? "attachment.bin", mimeType, path: stored };
    }
    const data = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,/iu.exec(url);
    if (!data) throw new MobileError(400, "This attachment can't be read on the computer.");
    const bytes = Buffer.from(url.slice(data[0].length), "base64");
    if (!bytes.length || bytes.length > remoteUploadMaxBytes) throw new MobileError(413, "The attachment is empty or too large.");
    const declared = data[1]!.toLowerCase();
    const image = remoteImageType(bytes);
    // 图片会作为原生媒体交给模型，类型以文件头为准。
    if (declared.startsWith("image/") && !image) throw new MobileError(415, "Only PNG, JPEG, GIF and WebP images are supported.");
    const mimeType = image ?? declared;
    return { name: label ?? `attachment.${imageExtensions[mimeType] ?? "bin"}`, mimeType, bytes };
  };
  const generateRequest = (data: MobileJson, steer: boolean): MobileGenerate => {
    const message = data.userMessage as { parts?: unknown } | null | undefined;
    const parts = Array.isArray(message?.parts) ? message.parts as MobileJson[] : [];
    const metadata = (data.userMessageMetadata ?? {}) as { optimisticId?: unknown; replyTo?: { excerpt?: unknown }; cite?: { text?: unknown } };
    const text = parts.filter(part => part.type === "text" && typeof part.text === "string").map(part => part.text as string).join("\n\n");
    if (text.length > 200_000) throw new MobileError(413, "The message is too long.");
    const quoted = [metadata.cite?.text, metadata.replyTo?.excerpt].find((item): item is string => typeof item === "string" && item.trim().length > 0);
    return { threadId: string(data.threadId), model: optional(data.model), reasoningEffort: optional(data.reasoningEffort), steer,
      // 回复某条消息时，Biny 没有单独的引用字段，把原文摘录放在正文前面。
      text: message ? quoted ? `${quoted.slice(0, 2000).split("\n").map(line => `> ${line}`).join("\n")}\n\n${text}` : text : undefined,
      uploads: parts.filter(part => part.type === "file").slice(0, 8).map(part => uploadOf(part, string(data.threadId))),
      optimisticId: optional(metadata.optimisticId), retryOf: optional(data.retryOfMessageId), replaceMessageId: optional(data.replaceMessageId), regenerate: data.regenerate === true };
  };

  const personal = async (method: string, path: string, request: MobileRequest): Promise<MobileResponse | undefined> => {
    const pages = provider.personalPages;
    if (!pages || !provider.personal) return undefined;
    if (method === "GET" && path === "/api/personal") {
      const [main, overview, rules] = await Promise.all([provider.personal(), pages.overview(), pages.rules?.()]);
      return json({ threadId: main.sessionId, settings: rules ?? {}, today: { spentUsd: overview.costToday ?? 0, over: false },
        running: overview.runs.filter(run => run.status === "running").length, pendingApprovals: overview.approvals.length });
    }
    if (method === "PUT" && path === "/api/personal/settings") throw new MobileError(403, "请在电脑的「设置 → 个人助手」里修改。");
    if (method === "GET" && path === "/api/personal/past") return json({ threads: (await provider.pastPersonal?.() ?? []).map(({ sessionId, title }) => ({ threadId: sessionId, title })) });
    if (method === "POST" && path === "/api/personal/main" && provider.newPersonal) return json({ threadId: (await provider.newPersonal()).sessionId }, 201);
    if (method === "GET" && path === "/api/personal/today") {
      const { query } = request;
      return json(personalTodayJson(await pages.overview(), { date: query.get("date") ?? undefined, days: Number(query.get("days")) || 1, tz: Number(query.get("tz")) || 0 }));
    }
    if (method === "GET" && path === "/api/personal/runs") {
      const overview = await pages.overview();
      return json({ runs: overview.runs.slice(0, limitOf(request, 50)).map(personalRunJson), approvals: overview.approvals.map(personalApprovalJson), herdrChats: [] });
    }
    const run = /^\/api\/personal\/runs\/([^/]+)$/u.exec(path);
    if (method === "GET" && run) {
      const found = (await pages.overview()).runs.find(item => item.id === decodeURIComponent(run[1]!));
      return found && json(personalRunJson(found));
    }
    const approval = /^\/api\/personal\/approvals\/([^/]+)$/u.exec(path);
    if (method === "POST" && approval) {
      const requestId = decodeURIComponent(approval[1]!);
      const { decision } = bodyOf(request);
      if (decision !== "approve" && decision !== "deny") throw new MobileError(400, "Unknown decision.");
      const found = (await pages.overview()).approvals.find(item => item.requestId === requestId);
      if (!found) throw new MobileError(404, "This request was already answered.");
      if (decision === "approve" && found.needsConfirmation) throw new MobileError(409, "这项操作风险较高，请打开那条会话确认。");
      await pages.act({ kind: "approval", projectId: found.projectId, requestId, approved: decision === "approve" });
      return json({ ok: true });
    }
    if (method === "GET" && path === "/api/cron/jobs") return json(personalJobs(await pages.overview()));
    const job = /^\/api\/cron\/jobs\/([^/]+)(?:\/(toggle|run|runs))?$/u.exec(path);
    if (job) {
      const automationId = decodeURIComponent(job[1]!);
      const overview = await pages.overview();
      const routine = overview.routines.find(item => item.automationId === automationId);
      if (!routine) return undefined;
      const act = async (action: "run" | "pause" | "resume" | "delete"): Promise<void> => await pages.act({ kind: "routine", projectId: routine.projectId, automationId, action });
      if (method === "GET" && job[2] === "runs") return json(personalJobRuns(overview, automationId, limitOf(request, 20)));
      if (method === "POST" && job[2] === "run") { await act("run"); return json({ ok: true }); }
      if (method === "DELETE" && !job[2]) { await act("delete"); return json({ ok: true }); }
      if (method === "POST" && job[2] === "toggle") {
        await act(bodyOf(request).enabled === true ? "resume" : "pause");
        return json(personalJobs(await pages.overview()).find(item => item.id === automationId) ?? { ok: true });
      }
      return undefined;
    }
    if (method === "GET" && path === "/api/memories") {
      const items = await pages.preferences({});
      return json({ items: items.map(item => ({ id: item.id, content: item.text, metadata: {}, createdAt: item.createdAt })), total: items.length });
    }
    if (method === "GET" && path === "/api/memories/sleep/status") return json({ sleeping: false });
    const memory = /^\/api\/memories\/(pref-[a-f0-9]{8})$/u.exec(path);
    if (method === "DELETE" && memory) { await pages.preferences({ remove: memory[1]! }); return json({ ok: true }); }
    return undefined;
  };

  const route = async (request: MobileRequest): Promise<MobileResponse | undefined> => {
    const { method, path, query } = request;
    if (method === "GET") {
      if (path === "/api/health") return json({ status: "ok", name: hostName, display: provider.screen !== undefined });
      if (path === "/api/settings") return json({ general: { herdrEnabled: false, binyEnabled: true, hiddenFeatures },
        chat: { defaultModel: await host.defaultModel(), companionEnabled: provider.personal !== undefined } });
      if (path === "/api/models") return json({ data: await host.models() });
      if (path === "/api/threads") return json(await host.threads());
      if (path === "/api/workspaces") return json(await host.workspaces());
      if (path === "/api/update/status") return json({ version: provider.appVersion, autoUpdateStatus: { status: "idle" }, autoUpdateSupported: false });
      if (path === "/__biny_lan__") return json(session?.lan?.() ?? null);
      if (path === "/api/thread-labels") return json([]);
      if (path === "/api/lead/all") return json({ leads: [] });
      if (path === "/api/handoff/tool-approvals") return json(host.approvals());
      if (path === "/api/handoff/user-questions") return json(host.questions());
      const image = cachedImage.exec(path);
      if (image) { const found = images.get(image[1]!); return found && imageResponse(found.type, found.bytes); }
      if (path === "/api/biny/attachment") return await attachment(query);
    }
    if (method === "POST") {
      if (path === "/api/mobile/push-devices") return json({ pushCapable: false });
      if (path === "/api/attachments/image") return json({ url: cacheImage(request.body) });
      if (path === "/api/threads") {
        const body = bodyOf(request);
        return json(await host.create({ projectId: optional(body.workspaceId), title: optional(body.title)?.slice(0, 160), model: optional(body.model), effort: optional(body.reasoningEffort) }), 201);
      }
      if (path === "/api/handoff/tool-approvals") {
        const { requestId, response } = bodyOf(request) as { requestId?: unknown; response?: { action?: unknown; confirmation?: unknown } };
        await host.answerApproval(string(requestId), string(response?.action), optional(response?.confirmation));
        return json({ ok: true });
      }
      if (path === "/api/handoff/user-questions") {
        const { requestId, response } = bodyOf(request) as { requestId?: unknown; response?: { action?: unknown; answers?: unknown } };
        const answers = Array.isArray(response?.answers) ? (response.answers as Array<{ selected?: unknown; custom?: unknown }>).slice(0, 4).map(answer => ({
          selected: Array.isArray(answer?.selected) ? answer.selected.filter((item): item is string => typeof item === "string").slice(0, 6) : [],
          custom: optional(answer?.custom)?.slice(0, 4000) })) : [];
        await host.answerQuestion(string(requestId), response?.action === "accept" ? answers : undefined);
        return json({ ok: true });
      }
    }
    const reaction = /^\/api\/messages\/([^/]+)\/reactions$/u.exec(path);
    if (method === "POST" && reaction) {
      const body = bodyOf(request);
      const emoji = personalEmojiSchema.safeParse(body.emoji);
      if (!emoji.success) throw new MobileError(400, "Use a single emoji.");
      return json(await host.react(decodeURIComponent(reaction[1]!), emoji.data, body.op === "remove"));
    }
    const thread = /^\/api\/threads\/([A-Za-z0-9][A-Za-z0-9_.-]{0,199})(?:\/(.+))?$/u.exec(path);
    if (thread) return await threadRoute(method, thread[1]!, thread[2], request);
    return await personal(method, path, request);
  };

  const threadRoute = async (method: string, id: string, action: string | undefined, request: MobileRequest): Promise<MobileResponse | undefined> => {
    if (action === undefined) {
      if (method === "GET") {
        const before = request.query.get("before") ?? undefined;
        const count = Number(request.query.get(before === undefined ? "tail" : "limit")) || 60;
        const { thread, messages, offset, total } = await host.page(id, { count, before });
        return json({ ...thread, messages, messagesOffset: offset, messagesTotal: total });
      }
      if (method === "PUT" || method === "PATCH") return json(await host.update(id, bodyOf(request)));
      if (method === "DELETE") { await host.remove(id); return json({ ok: true }); }
      return undefined;
    }
    if (method === "POST" && action === "attachments") {
      const { body, headers } = request;
      if (!body.length || body.length > remoteUploadMaxBytes) throw new MobileError(413, "The attachment is empty or too large.");
      const mimeType = headers["content-type"] ?? "";
      if (!mimePattern.test(mimeType)) throw new MobileError(400, "Invalid attachment type.");
      const name = decoded(headers["x-biny-filename"]).trim().slice(0, 240) || "attachment.bin";
      return json({ url: attachmentUrl(id, await host.store(id, name, mimeType.toLowerCase(), body)) }, 201);
    }
    if (method === "POST" && (action === "read" || action === "pat")) return json({ ok: true });
    if (method === "GET" && (action === "subagent-messages" || action === "subagents/live")) return json([]);
    return undefined;
  };

  const attachment = async (query: URLSearchParams): Promise<MobileResponse | undefined> => {
    const file = query.get("path") ?? "";
    if (attachmentRelativePath(file) === undefined) return undefined;
    // 路径解析、软链接与越界检查由附件存储完成；只交出确实是图片的内容。
    const bytes = await readAttachmentBytes(await host.workspaceRoot(string(query.get("thread"))), file, remoteUploadMaxBytes);
    const type = bytes && remoteImageType(bytes);
    return type ? imageResponse(type, bytes) : undefined;
  };

  const open = async (path: string, _query: URLSearchParams, socket: MobileSocket): Promise<MobileSocketHandler> => {
    const current = await identified();
    if (path === "/ws/threads") {
      const unsubscribe = host.subscribe("threads", value => socket.text(JSON.stringify(value)));
      await host.attachResidents().catch(() => undefined);
      socket.text(JSON.stringify({ type: "generating_snapshot", data: { ids: host.generating(), subagents: [] }, timestamp: new Date().toISOString() }));
      return { text: value => { void receive(value); }, close: unsubscribe };
    }
    const channel = ({ "/ws/handoff/tool-approvals": "approvals", "/ws/handoff/user-questions": "questions" } as Record<string, MobileEvents | undefined>)[path];
    if (channel) return { close: host.subscribe(channel, value => socket.text(JSON.stringify(value))) };
    if (path === "/ws/screen") {
      if (!provider.screen || !session?.screenDevice) throw new Error("This computer does not support viewing its screen.");
      return openMobileScreen(provider.screen, session.screenDevice(current), socket);
    }
    throw new Error("Not available on this computer.");
  };
  const receive = async (value: string): Promise<void> => {
    let threadId = "";
    try {
      const { type, data } = JSON.parse(value) as { type?: unknown; data?: MobileJson };
      threadId = optional(data?.threadId) ?? "";
      if (!data || !threadId) return;
      if (type === "generate_response" || type === "steer_generation") await host.generate(generateRequest(data, type === "steer_generation"));
      else if (type === "stop_generation") await host.stop(threadId);
    } catch (error) {
      if (threadId) host.event("generation_error", { threadId, error: error instanceof Error ? error.message : "Request failed." });
    }
  };

  const tunnel = createMobileTunnel({
    async request(request) {
      try {
        identify(request);
        const response = await route(request) ?? json({ error: "Not available on this computer." }, 404);
        return cached(request, response);
      } catch (error) {
        if (error instanceof MobileError) return json({ error: error.message }, error.status);
        throw error;
      }
    },
    open
  }, send, close);

  return {
    receive: frame => tunnel.receive(frame),
    async close() {
      release?.();
      for (const resolve of waiting) resolve();
      waiting.clear();
      tunnel.close();
      await host.close();
    }
  };
}

function json(value: unknown, status = 200): MobileResponse {
  return { status, headers: { "content-type": "application/json" }, body: JSON.stringify(value) };
}

function imageResponse(type: string, bytes: Buffer): MobileResponse {
  return { status: 200, headers: { "content-type": type, "cache-control": "private, max-age=31536000, immutable" }, body: bytes };
}

/** GET 的 JSON 带 ETag；手机手里已有同一份时只回 304，会话列表不必每次重传。 */
function cached(request: MobileRequest, response: MobileResponse): MobileResponse {
  if (request.method !== "GET" || response.status !== 200 || typeof response.body !== "string") return response;
  const etag = `"${createHash("sha256").update(response.body).digest("base64url").slice(0, 27)}"`;
  const headers = { ...response.headers, etag, "x-biny-etag": etag };
  if (request.headers["if-none-match"] === etag) return { status: 304, headers };
  // 隧道本身不压缩；手机声明能解时压缩较大的 JSON。
  if (request.headers["x-biny-gzip"] !== "1" || response.body.length < 1024) return { ...response, headers };
  return { status: 200, headers: { ...headers, "content-encoding": "gzip" }, body: gzipSync(response.body) };
}

function bodyOf(request: MobileRequest): MobileJson {
  let value: unknown;
  try { value = JSON.parse(request.body.toString("utf8") || "{}"); }
  catch { throw new MobileError(400, "Invalid request body."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new MobileError(400, "Invalid request body.");
  return value as MobileJson;
}

function string(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 1000) throw new MobileError(400, "Invalid request.");
  return value;
}
function optional(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}
function limitOf(request: MobileRequest, fallback: number): number {
  return Math.min(200, Math.max(1, Number(request.query.get("limit")) || fallback));
}
function safePath(url: string): string {
  try { return new URL(url).pathname; } catch { return ""; }
}
/** 这条会话先前上传的附件地址里的存储路径；别的会话的地址不认，文件是否存在由附件存储检查。 */
function storedAttachment(url: string, threadId: string): string | undefined {
  if (safePath(url.startsWith("/") ? `http://biny.local${url}` : url) !== "/api/biny/attachment") return undefined;
  const query = new URL(url, "http://biny.local").searchParams;
  const file = query.get("path") ?? "";
  return query.get("thread") === threadId && attachmentRelativePath(file) !== undefined ? file : undefined;
}
function decoded(value = ""): string {
  try { return decodeURIComponent(value); } catch { return value; /* 不是百分号编码时按原文 */ }
}
function deviceName(value: string | undefined): string {
  return decoded(value).trim().slice(0, 80) || "iPhone";
}
