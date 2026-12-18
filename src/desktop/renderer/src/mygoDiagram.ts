// 独立沙盒页面，仅复用图表引擎和主题。没有 preload、桌面 API 或网络访问。
import "./styles/theme.css";
import { readDiagramColors, renderBeautifulDiagram, renderStandardDiagram } from "./components/diagram/diagramRendering.js";
import { renderInfographic } from "./components/infographicRendering.js";
import { readThemeColors } from "./themeColors.js";

interface DiagramInput { language: "mermaid" | "infographic"; code: string; dark: boolean }

async function render({ code, dark, language }: DiagramInput) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const signal = AbortSignal.timeout(10_000);
  const theme = { dark, colors: readDiagramColors() };
  const palette = readThemeColors(document.body, { primary: "--accent", green: "--green", purple: "--file-purple", red: "--red", yellow: "--amber" });
  const diagram = language === "infographic"
    ? await renderInfographic(code, 760, { dark, background: theme.colors.background, primary: palette.primary, palette: Object.values(palette), font: "system-ui" }, signal)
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
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  signal.throwIfAborted();
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建画布");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const png = canvas.toDataURL("image/png");
  if (png.length > 12 * 1024 * 1024) throw new Error("图表过大，请拆分后重试");
  return { image: png, resourceErrors: "resourceErrors" in diagram ? diagram.resourceErrors : 0 };
}

Object.assign(window, { renderDiagram: render });

// 倍率固定为 2，与窗口所在屏幕的像素密度无关。探针顶部就是当前行的基线。
async function layoutFormula({ tex, size, display }: { tex: string; size: number; display: boolean }, dark: boolean) {
  const { default: katex } = await import("katex");
  await import("katex/dist/katex.min.css");
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.body.style.cssText = "margin:0;background:transparent;color:var(--text);overflow:hidden";
  const box = document.createElement("span");
  box.style.cssText = `display:inline-block;white-space:nowrap;padding:2px;font-size:${size * 2}px;line-height:normal;vertical-align:top`;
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
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const rect = box.getBoundingClientRect();
  const baseline = display ? Math.ceil(rect.height) - 2 : Math.round(probe.getBoundingClientRect().top);
  return { width: Math.ceil(rect.width) / 2, height: baseline / 2, depth: (Math.ceil(rect.height) - baseline) / 2 };
}
Object.assign(window, { layoutFormula });
