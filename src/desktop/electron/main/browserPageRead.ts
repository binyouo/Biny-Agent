import type { WebContents } from "electron";
import { setTimeout as delay } from "node:timers/promises";

export async function loadUntilDomReady(page: WebContents, url: string, signal: AbortSignal | undefined, readReadyState: () => Promise<unknown>): Promise<void> {
  signal?.throwIfAborted();
  const polling = new AbortController();
  let didCommit = false;
  let ready: () => void;
  let abort: () => void;
  let committed: () => void;
  try {
    await new Promise<void>((resolve, reject) => {
      ready = () => { if (didCommit) resolve(); };
      abort = () => reject(signal?.reason);
      committed = () => {
        didCommit = true;
        void (async () => {
          while (!polling.signal.aborted) {
            const state = await readReadyState();
            if (state === "interactive" || state === "complete") { resolve(); return; }
            await delay(200, undefined, { signal: polling.signal });
          }
        })().catch(error => { if (!polling.signal.aborted) reject(error); });
      };
      page.once("dom-ready", ready);
      page.once("did-navigate", committed);
      signal?.addEventListener("abort", abort, { once: true });
      page.loadURL(url).then(resolve, reject);
    });
  } finally {
    polling.abort();
    page.removeListener("dom-ready", ready!);
    page.removeListener("did-navigate", committed!);
    signal?.removeEventListener("abort", abort!);
  }
}
