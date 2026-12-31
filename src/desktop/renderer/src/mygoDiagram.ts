// 独立沙盒页面，仅复用图表引擎和主题。没有 preload 和桌面 API，联网由主进程按每次请求放行。
import "./styles/theme.css";
import { DIAGRAM_FONT, readDiagramColors, renderBeautifulDiagram, renderStandardDiagram } from "./components/diagram/diagramRendering.js";
import { renderInfographic, type RenderedInfographic } from "./components/infographicRendering.js";
import { readThemeColors } from "./themeColors.js";

interface DiagramInput { language: "mermaid" | "infographic"; code: string; dark: boolean; network?: boolean }

async function render({ code, dark, language, network }: DiagramInput) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const signal = AbortSignal.timeout(10_000);
  const theme = { dark, colors: readDiagramColors() };
  const palette = readThemeColors(document.body, { primary: "--accent", green: "--green", purple: "--file-purple", red: "--red", yellow: "--amber" });
  const diagram = language === "infographic"
    ? await renderInfographic(code, 760, { dark, background: theme.colors.background, primary: palette.primary, palette: Object.values(palette), font: "system-ui" }, signal, network)
    : renderBeautifulDiagram(code, theme) ?? await renderStandardDiagram(code, theme, signal);
  const svg = new DOMParser().parseFromString(diagram.svg, "image/svg+xml").documentElement;
  const [,, w = 0, h = 0] = svg.getAttribute("viewBox")?.split(/[\s,]+/u).map(Number) ?? [];
  if (!(w > 0 && h > 0 && Number.isFinite(w + h))) throw new Error("图表没有有效的显示尺寸");
  const scale = Math.min(2, 4096 / Math.max(w, h), Math.sqrt(8_000_000 / (w * h)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  svg.setAttribute("width", String(canvas.width));
  svg.setAttribute("height", String(canvas.height));
  if (!(svg instanceof SVGSVGElement)) throw new Error("图表不是 SVG");
  svg.style.removeProperty("max-width");
  // 清理后的流程图不带字体，系统网页引擎会把中文画成宋体。
  if (!svg.style.fontFamily) svg.style.fontFamily = DIAGRAM_FONT;
  const image = new Image();
  // decode() 要等页面画出下一帧，Windows 上看不见的窗口不出画面，会一直等下去。
  const loaded = new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => { reject(new Error("图表图片无法读取")); }; });
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await loaded;
  signal.throwIfAborted();
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建画布");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const png = canvas.toDataURL("image/png");
  if (png.length > 12 * 1024 * 1024) throw new Error("图表过大，请拆分后重试");
  // 导出用原始矢量图。超长的只提供位图，避免超出桥接单帧上限。
  const { remoteResources = 0, resourceErrors = 0 }: Partial<RenderedInfographic> = diagram;
  return { image: png, svg: diagram.svg.length > 2 * 1024 * 1024 ? undefined : diagram.svg, remoteResources, resourceErrors };
}

Object.assign(window, { renderDiagram: render });

// 倍率由调用方按窗口所在屏幕的像素密度折算。宽高取整到页面像素，截图才不会裁掉边缘。探针顶部就是当前行的基线，按屏幕像素取整。
async function layoutFormula({ tex, size, display }: { tex: string; size: number; display: boolean }, dark: boolean, ratio: number) {
  const { default: katex } = await import("katex");
  await import("katex/dist/katex.min.css");
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.body.style.cssText = "margin:0;background:transparent;color:var(--text);overflow:hidden";
  const box = document.createElement("span");
  box.style.cssText = `display:inline-block;white-space:nowrap;padding:${ratio}px;font-size:${size * ratio}px;line-height:normal;vertical-align:top`;
  const content = document.createElement("span");
  const probe = document.createElement("span");
  probe.style.display = "inline-block";
  try {
    katex.render(tex, content, {
      displayMode: display, output: "html", trust: false, strict: "error", maxExpand: 500, maxSize: 30
    });
  } catch { return null; }
  const block = content.querySelector<HTMLElement>(".katex-display");
  if (block) block.style.margin = "0";
  box.append(content);
  if (!display) box.append(probe);
  document.body.replaceChildren(box);
  box.getBoundingClientRect();
  await document.fonts.ready;
  const rect = box.getBoundingClientRect();
  const baseline = display ? Math.ceil(rect.height) - ratio : Math.round(probe.getBoundingClientRect().top * devicePixelRatio) / devicePixelRatio;
  return { width: Math.ceil(rect.width) / ratio, height: baseline / ratio, depth: (Math.ceil(rect.height) - baseline) / ratio };
}
Object.assign(window, { layoutFormula });
