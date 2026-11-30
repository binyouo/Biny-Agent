import { useEffect, useState } from "react";

const cacheLimit = 32;
const cache = new Map<string, Promise<string | undefined>>();

export function invalidateInlineImage(projectId: string, path: string): void {
  cache.delete(`${projectId}:${path}:full`);
}

export function useInlineImageState(projectId: string, path: string, thumbnail = false, revision?: number): { source?: string; loading: boolean } {
  const [state, setState] = useState<{ source?: string; loading: boolean }>({ loading: Boolean(path) });
  useEffect(() => {
    setState({ loading: Boolean(path) });
    if (!path) return;
    let active = true;
    const key = `${projectId}:${path}:${thumbnail ? "thumb" : "full"}`;
    let pending = cache.get(key);
    if (!pending) {
      pending = window.biny.readInlineImage(projectId, path, thumbnail).catch(() => undefined);
      if (cache.size >= cacheLimit) cache.delete(cache.keys().next().value ?? "");
      cache.set(key, pending);
    }
    void pending.then((value) => {
      if (active) setState({ source: value, loading: false });
    });
    return () => {
      active = false;
    };
  }, [projectId, path, thumbnail, revision]);
  return state;
}

export function useInlineImage(projectId: string, path: string, thumbnail = false): string | undefined {
  return useInlineImageState(projectId, path, thumbnail).source;
}
