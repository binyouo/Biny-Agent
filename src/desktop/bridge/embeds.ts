import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createWidgetDocument, readWidgetMessage } from "../../widgets/document.js";
import { widgetSchema, WIDGET_MAX_HTML_LENGTH } from "../../widgets/widget.js";
import { createPatternPlayerDocument } from "../renderer/src/patternPlayer.js";
import type { TimelineTool } from "../renderer/src/sessionTimeline.js";

// 只读取打包时写入的静态依赖。开发模式直接使用同一份源码。
const packaged = import.meta.url.endsWith(".js");
const resource = (file: string, source: string) => readFile(new URL(packaged ? "../../../embeds/" + file : "../../../" + source, import.meta.url), "utf8");

// 外层复用 Electron 的纯消息校验函数。标题只通知版本变化，不携带草稿或链接。子页面没有同源、导航、弹窗、下载或主机 API 权限。
function frame(document: string, ready: string, message: object, music = false): string {
  const literal = (value: unknown) => JSON.stringify(value).replace(/</gu, "\\u003c");
  const script = music ? "'unsafe-inline' 'unsafe-eval' data: blob:" : "'unsafe-inline'";
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self' about:; script-src ${script}; style-src 'unsafe-inline'; img-src data:; worker-src blob: data:; media-src blob: data:; base-uri 'none'; form-action 'none'">
<style>body{margin:0}iframe{width:100%;height:100vh;border:0;display:block}</style>
<iframe sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe><script>
const panel=document.querySelector("iframe"), message=${literal(message)};
${music ? "" : `
const read=${readWidgetMessage.toString()};
const state=window.widgetState={revision:0,ready:false,height:0};
let timer;
addEventListener("message",event=>{
  if(event.source!==panel.contentWindow)return;
  const data=read(event.data,message.token);
  if(!data)return;
  if(data.type==="widget-ready")state.ready=true;
  else if(data.type==="widget-resize"){
    if(state.height===data.height)return;
    state.height=data.height;
  }else if(data.type==="widget-error")state.error=data.message;
  else if(message.complete && state.ready)state.action={...data,id:state.revision+1};
  else return;
  state.revision++;
  if(!timer)timer=setTimeout(()=>{timer=0;document.title="widget:"+state.revision},32);
});
`}
function initialize(event) {
  if(event.source!==panel.contentWindow||event.data?.token!==message.token||(event.data.type||event.data.kind)!==${literal(ready)})return;
  removeEventListener("message",initialize);
  panel.contentWindow.postMessage(message,"*");
}
addEventListener("message",initialize);
panel.srcdoc=${literal(document)};
</script>`;
}

/** 远程窗口里的画面区。脚本由打包时生成；页面只画主机送来的画面，不能访问网络地址或其他页面。 */
export async function remoteScreenDocument(): Promise<string> {
  const script = await resource("remote-screen.js", "out/mygo/runtime/embeds/remote-screen.js");
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src blob: mediastream:; base-uri 'none'; form-action 'none'">
<style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
video,img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;user-select:none;-webkit-user-select:none}
textarea{position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;border:0;padding:0;resize:none;pointer-events:none}
[hidden]{display:none}
</style>
<video autoplay playsinline hidden></video><img alt="电脑画面" draggable="false" hidden>
<textarea aria-label="发送到电脑的键盘输入" tabindex="-1" autocomplete="off" spellcheck="false"></textarea>
<script>${script.replace(/<\/script/giu, "<\\/script")}</script></html>`;
}

export function widgetContent(tool: TimelineTool) {
  if (tool.tool !== "WidgetRenderer") return;
  const result = tool.result && typeof tool.result === "object" ? tool.result as Record<string, unknown> : undefined;
  if (tool.status === "success" && result?.kind === "widget" && result.truncated !== true) {
    const parsed = widgetSchema.safeParse({ title: result.title, description: result.description, html: result.html });
    if (parsed.success) return { ...parsed.data, executable: true };
  }
  const args = tool.args as Record<string, unknown> | undefined;
  return { title: typeof args?.title === "string" ? args.title.slice(0, 160) : "可视化",
    html: typeof args?.html === "string" ? args.html.slice(0, WIDGET_MAX_HTML_LENGTH) : "", executable: false };
}

export async function widgetPreview(tool: TimelineTool, dark: boolean) {
  const value = widgetContent(tool);
  if (!value) return;
  const token = randomUUID();
  const morphdomSource = await resource("morphdom.js", "node_modules/morphdom/dist/morphdom-umd.min.js");
  const css = dark ? ":root{--background:#212121;--foreground:#ededed;--card:#2b2b2b;--muted:#333;--muted-foreground:#bbb;--border:#555}" : "";
  const document = createWidgetDocument({ token, morphdomSource, theme: { dark, css } });
  return { ...value, document: frame(document, "widget-ready", { type: "set-content", token, revision: 1, html: value.html, complete: value.executable }) };
}

export async function patternPreview(code: string, dark: boolean) {
  const token = randomUUID();
  const [engineSource, playerSource, theme, styles] = await Promise.all([
    resource("strudel.js", "node_modules/@strudel/web/dist/index.js"),
    resource("player.js", "src/desktop/renderer/src/pattern-player.js"),
    resource("theme.css", "src/desktop/renderer/src/styles/theme.css"),
    resource("pattern.css", "src/desktop/renderer/src/styles/markdown-pattern.css")
  ]);
  const document = createPatternPlayerDocument({ token, engineSource, playerSource, css: theme + "\n" + styles });
  return { document: frame(document, "pattern-state", { kind: "pattern-control", token, action: "set-code", code,
    theme: { mode: dark ? "dark" : "light", fontFamily: "system-ui", fontMono: "monospace", fontScale: 1 } }, true) };
}
