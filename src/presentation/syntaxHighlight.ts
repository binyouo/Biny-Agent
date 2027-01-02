import { bundledLanguages } from "shiki/langs";
import type { BundledLanguage, HighlighterCore, ThemeRegistration } from "shiki";

const LIGHT_THEME = "one-light";
const DARK_THEME = "one-dark-pro";

let highlighterPromise: Promise<HighlighterCore> | undefined;
const languageLoads = new Map<string, Promise<void>>();

function getHighlighter(): Promise<HighlighterCore> {
  highlighterPromise ??= Promise.all([import("shiki/core"), import("shiki/engine/javascript")]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) => createHighlighterCore({
    themes: [() => import("shiki/themes/one-light.mjs"), () => import("shiki/themes/one-dark-pro.mjs")].map(load => async () => {
      const registration: ThemeRegistration = (await load()).default;
      const foreground = registration.colors?.["editor.foreground"] ?? registration.fg;
      return {
        ...registration,
        tokenColors: (registration.tokenColors ?? []).map(rule => {
          const scopes = Array.isArray(rule.scope) ? rule.scope : rule.scope ? [rule.scope] : [];
          return scopes.some(scope => scope.startsWith("markup.quote")) ? { ...rule, settings: { foreground } } : rule;
        })
      };
    }),
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true })
  })).catch((error: unknown) => { highlighterPromise = undefined; throw error; });
  return highlighterPromise;
}

const highlightLimit = 40_000;

const resultCache = new Map<string, { result: HighlightedCode; size: number }>();
const cacheEntryLimit = 32;
const cacheCharacterLimit = 2_000_000;
let cachedCharacters = 0;

export interface HighlightedCode {
  html: string;
  language?: string;
}

const languageByExtension: Record<string, string> = {
  bash: "bash",
  c: "cpp",
  cc: "cpp",
  cpp: "cpp",
  css: "css",
  go: "go",
  h: "cpp",
  hpp: "cpp",
  java: "java",
  js: "javascript",
  json: "json",
  jsonc: "json",
  jsx: "jsx",
  md: "markdown",
  mdx: "markdown",
  mjs: "javascript",
  py: "python",
  rs: "rust",
  sass: "scss",
  scss: "scss",
  sh: "bash",
  sql: "sql",
  ts: "typescript",
  tsx: "tsx",
  vue: "vue",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
  zsh: "bash"
};

const languageByFence: Record<string, string> = {
  console: "shellsession",
  golang: "go",
  htm: "html",
  html: "html",
  shell: "shellscript",
  svg: "xml"
};

export function highlightWorkspaceFile(filePath: string, content: string): Promise<HighlightedCode> {
  return highlight(content, languageForPath(filePath));
}

export function highlightFencedCode(content: string, fence?: string): Promise<HighlightedCode> {
  return highlight(content, languageForFence(fence));
}

async function highlighterFor(lang: BundledLanguage): Promise<HighlighterCore> {
  const highlighter = await getHighlighter();
  if (!highlighter.getLoadedLanguages().includes(lang)) {
    let pending = languageLoads.get(lang);
    if (!pending) {
      pending = highlighter.loadLanguage(bundledLanguages[lang]).finally(() => { languageLoads.delete(lang); });
      languageLoads.set(lang, pending);
    }
    await pending;
  }
  return highlighter;
}

/** 与 highlight 同一套主题和语言，返回逐段颜色而不是 HTML；不支持的语言或过长内容返回 undefined。 */
export async function highlightTokens(content: string, language: string): Promise<{ content: string; htmlStyle?: Record<string, string> }[][] | undefined> {
  if (content.length > highlightLimit || !(language in bundledLanguages)) return undefined;
  const lang = language as BundledLanguage;
  const { tokens } = (await highlighterFor(lang)).codeToTokens(content, { lang, themes: { light: LIGHT_THEME, dark: DARK_THEME }, defaultColor: false });
  return tokens.map((line) => line.map(({ content: text, htmlStyle }) => ({ content: text, htmlStyle: typeof htmlStyle === "object" ? htmlStyle : undefined })));
}

async function highlight(content: string, language?: string): Promise<HighlightedCode> {
  if (!language || content.length > highlightLimit || !(language in bundledLanguages)) {
    return { html: escapeHtml(content), language };
  }
  const key = `${language}\0${content}`;
  const cached = resultCache.get(key);
  if (cached) {
    resultCache.delete(key);
    resultCache.set(key, cached);
    return { ...cached.result };
  }
  try {
    const lang = language as BundledLanguage;
    const html = (await highlighterFor(lang)).codeToHtml(content, {
      lang,
      themes: { light: LIGHT_THEME, dark: DARK_THEME },
      defaultColor: false
    });
    const result = { html: stripPreWrapper(html), language };
    const size = key.length + result.html.length;
    if (size <= cacheCharacterLimit) {
      const previous = resultCache.get(key);
      if (previous) { cachedCharacters -= previous.size; resultCache.delete(key); }
      while (resultCache.size >= cacheEntryLimit || cachedCharacters + size > cacheCharacterLimit) {
        const oldest = resultCache.entries().next().value;
        if (!oldest) break;
        resultCache.delete(oldest[0]);
        cachedCharacters -= oldest[1].size;
      }
      resultCache.set(key, { result: { ...result }, size });
      cachedCharacters += size;
    }
    return result;
  } catch {
    return { html: escapeHtml(content), language };
  }
}

function stripPreWrapper(html: string): string {
  const match = /^<pre[^>]*><code[^>]*>([\s\S]*)<\/code><\/pre>$/.exec(html.trim());
  return match?.[1] ?? escapeHtml(html);
}

export function languageForFence(fence?: string): string | undefined {
  const name = fence?.trim().toLocaleLowerCase();
  if (!name) return undefined;
  return languageByFence[name] ?? languageByExtension[name] ?? (name in bundledLanguages ? name : undefined);
}

export function languageForPath(filePath: string): string | undefined {
  const name = filePath.split(/[\\/]/).at(-1)?.toLocaleLowerCase() ?? "";
  if (name === "dockerfile" || name.endsWith(".dockerfile")) return "docker";
  const extension = name.split(".").at(-1);
  return extension ? languageByExtension[extension] : undefined;
}

export function textLanguage(text: string): "json" | "text" {
  const trimmed = text.trim();
  if (trimmed.length > highlightLimit || !((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]")))) return "text";
  try { JSON.parse(trimmed); return "json"; } catch { return "text"; }
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    if (character === "&") return "&amp;";
    if (character === "<") return "&lt;";
    if (character === ">") return "&gt;";
    if (character === '"') return "&quot;";
    return "&#39;";
  });
}
