import type { ProviderIconEntry, ProviderIconGlyph } from "../assets/provider-icon-data.js";

export interface ProviderIconData {
  data: Record<string, ProviderIconGlyph>;
  list: ProviderIconEntry[];
}

let cache: ProviderIconData | null = null;
let pending: Promise<ProviderIconData> | null = null;

export function loadProviderIconData(): Promise<ProviderIconData> {
  if (cache) return Promise.resolve(cache);
  if (!pending) {
    pending = import("../assets/provider-icon-data.js").then((loaded) => {
      cache = { data: loaded.PROVIDER_ICON_DATA, list: loaded.PROVIDER_ICON_LIST };
      return cache;
    });
  }
  return pending;
}

export function getCachedProviderIconData(): ProviderIconData | null {
  return cache;
}

export function resetProviderIconDataCache(): void {
  cache = null;
  pending = null;
}
