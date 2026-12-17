// 从 providerCatalog.ts、ProviderBrandGlyph.tsx 和 provider-icon-data.ts 生成原生界面的供应商目录与品牌图标，两种界面因此使用同一份数据。
// 品牌图标的名称和来源沿用 provider-icon-data.ts。用法：node scripts/generate-mygo-providers.mjs
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const renderer = path.join(root, "src/desktop/renderer/src");
const entry = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { providerCatalog, providerAliasFor, apiFormatOptions, apiFormatOptionsForConnection, recommendedApiFormat } from "./providerCatalog.ts";
import { PROVIDER_CATALOG_ICON_IDS } from "./providerIconIds.ts";
import { PROVIDER_ICON_DATA, PROVIDER_ICON_LIST } from "./assets/provider-icon-data.ts";
import { ProviderBrandGlyph } from "./components/ProviderBrandGlyph.tsx";
import openRouter from "./assets/provider-brands/openrouter.svg";
import { PROVIDER_ACCESS_PATHS, providerTypeLabel } from "../../../ai/providerAccess.ts";

const types = [...new Set(providerCatalog.map((item) => item.value))];
export const providers = {
  catalog: providerCatalog.map((item) => ({
    ...item, alias: providerAliasFor(item, item.baseUrl), iconId: PROVIDER_CATALOG_ICON_IDS[item.id], apiFormat: item.value === "acp" ? undefined : recommendedApiFormat(item.value, item.protocol)
  })),
  typeLabels: Object.fromEntries(types.flatMap((type) => providerTypeLabel(type) ? [[type, providerTypeLabel(type)]] : [])),
  apiFormats: apiFormatOptions
};
const glyph = (type) => type === "openrouter" ? openRouter : renderToStaticMarkup(createElement(ProviderBrandGlyph, { type }));
const clean = (svg) => svg.replace(/ (?:class|aria-hidden|style)="[^"]*"/gu, "").replace(/<title>.*?<\\/title>/u, "").replace(/^<svg(?![^>]*xmlns)/u, '<svg xmlns="http://www.w3.org/2000/svg"');
export const icons = {
  list: PROVIDER_ICON_LIST,
  data: Object.fromEntries(Object.entries(PROVIDER_ICON_DATA).map(([id, { vb, body }]) => [id, \`<svg xmlns="http://www.w3.org/2000/svg" fill="currentColor" viewBox="\${vb}">\${body}</svg>\`])),
  glyphs: Object.fromEntries(["", "anthropic", "deepseek", "gemini", "moonshot", "kimi", "ollama", "zai", "openrouter", "openai", "compatible", "qwen"].map((type) => [type, clean(glyph(type))]))
};
`;
const { outputFiles: [bundle] } = await build({
  stdin: { contents: entry, resolveDir: renderer, loader: "js" },
  bundle: true, write: false, platform: "node", format: "esm", jsx: "automatic", loader: { ".svg": "text" },
  banner: { js: `import { createRequire } from "node:module"; const require = createRequire(${JSON.stringify(path.join(root, "package.json"))});` }
});
const { providers, icons } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);
const output = path.join(root, "native/mygo-desktop/internal");
writeFileSync(path.join(output, "desk/providers.json"), `${JSON.stringify(providers, null, 1)}\n`);
writeFileSync(path.join(output, "kit/assets/provider-icons.json"), `${JSON.stringify(icons)}\n`);
console.log(`${providers.catalog.length} 个供应商，${Object.keys(icons.data).length} 个品牌图标`);
