import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { BrowserDecision } from "../../../agent/browserDecision.js";

type Receipt = "sent" | "queued";
type Submit = (option: string, note: string) => Promise<Receipt>;
interface Page {
  decision: BrowserDecision;
  submit: Submit;
  expires: number;
  flight?: { option: string; note: string; result: Promise<Receipt> };
}

const escape = (value: string) => value.replace(/[&<>"']/gu, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const lifetime = 60 * 60 * 1000;

function pageHtml(title: string, content: string): string {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Biny</title>
<style>
:root { color-scheme:light dark; font:16px/1.6 Inter,system-ui,sans-serif; }
body { margin:0; color:CanvasText; background:Canvas; }
main { max-width:1040px; margin:8vh auto; padding:0 5vw; }
h1 { font-size:clamp(24px,4vw,40px); line-height:1.25; }
fieldset { padding:0; border:0; display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr)); gap:14px; margin:28px 0; }
label.card { display:block; border:1px solid GrayText; border-radius:12px; padding:18px; cursor:pointer; }
.card:has(:checked) { outline:2px solid Highlight; border-color:Highlight; }
input { accent-color:Highlight; }
strong { margin-left:6px; }
small { display:inline-block; margin-left:8px; }
p { white-space:pre-wrap; overflow-wrap:anywhere; }
.card img { width:100%; max-height:280px; object-fit:contain; }
textarea { box-sizing:border-box; display:block; width:100%; margin:6px 0 18px; padding:9px; font:inherit; }
button { font:inherit; padding:8px 18px; cursor:pointer; }
a { color:LinkText; }
</style>
<main><h1>${escape(title)}</h1>${content}</main></html>`;
}

function form(decision: BrowserDecision): string {
  const options = decision.options.map(option => {
    const preview = option.preview?.trim();
    const image = preview && /^<svg[\s>]/iu.test(preview)
      ? `<img alt="${escape(option.title)}预览" src="data:image/svg+xml;base64,${Buffer.from(preview).toString("base64")}">` : "";
    return `<label class="card"><input required type="radio" name="option" value="${escape(option.id)}"><strong>${escape(option.title)}</strong>${decision.recommended === option.id ? "<small>推荐</small>" : ""}${image}<p>${escape(option.detail)}</p></label>`;
  }).join("");
  return pageHtml(decision.title, `<form method="post"><fieldset aria-label="方案">${options}</fieldset><label>补充说明（可选）<textarea name="note" maxlength="2000" rows="2"></textarea></label><button>发送到 Biny</button></form>`);
}

export class DecisionBrowser {
  private readonly pages = new Map<string, Page>();
  private server?: ReturnType<typeof createServer>;
  private starting?: Promise<string>;
  constructor(private readonly openExternal: (url: string) => Promise<void>) {}

  async open(decision: BrowserDecision, submit: Submit): Promise<void> {
    const origin = await (this.starting ??= this.start().catch(error => { this.starting = undefined; throw error; }));
    for (const [key, page] of this.pages) if (page.expires <= Date.now()) this.pages.delete(key);
    const key = "/" + randomBytes(32).toString("base64url");
    this.pages.set(key, { decision, submit, expires: Date.now() + lifetime });
    try { await this.openExternal(origin + key); }
    catch (error) { this.pages.delete(key); throw error; }
  }

  private async start(): Promise<string> {
    const server = createServer((req, res) => { void this.handle(req, res).catch(() => { res.writeHead(500); res.end("发送失败，请重新打开方案。"); }); });
    this.server = server;
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    server.unref();
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    const finish = (code: number, html: string) => { res.writeHead(code); res.end(html); };
    const host = `127.0.0.1:${req.socket.localPort}`;
    if (req.headers.host !== host) return finish(403, "请求来源无效。");
    const key = req.url ?? "";
    const page = this.pages.get(key);
    if (!page || page.expires <= Date.now()) { this.pages.delete(key); return finish(410, "此链接已失效，请在原会话重新打开方案。"); }
    if (req.method === "GET") return finish(200, form(page.decision));
    if (req.method !== "POST" || req.headers.origin !== "http://" + host) return finish(403, "请求来源无效。");
    if (req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded") return finish(415, "表单格式无效。");
    const buffers: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += Buffer.byteLength(chunk);
      if (size > 32768) return finish(413, "备注过长。");
      buffers.push(Buffer.from(chunk));
    }
    const fields = new URLSearchParams(Buffer.concat(buffers).toString("utf8"));
    const option = fields.get("option") ?? "";
    const note = (fields.get("note") ?? "").trim();
    if (note.length > 2000 || !page.decision.options.some(item => item.id === option)) return finish(400, "请选择有效方案。");
    if (page.flight && (page.flight.option !== option || page.flight.note !== note)) return finish(409, "已提交其他选择。");
    const flight = page.flight ??= { option, note, result: page.submit(option, note) };
    try {
      const receipt = await flight.result;
      return finish(200, pageHtml(receipt === "sent" ? "已发送到原对话" : "已排队", "<p>可以返回 Biny 查看。</p>"));
    } catch (error) {
      return finish(409, pageHtml("发送未确认", `<p>${escape(error instanceof Error ? error.message : "请返回原会话重试。")}</p><a href="">返回方案</a>`));
    } finally {
      if (page.flight === flight) page.flight = undefined;
    }
  }

  async close(): Promise<void> {
    this.pages.clear();
    await this.starting?.catch(() => undefined);
    const server = this.server;
    if (server?.listening) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    this.starting = undefined;
  }
}
