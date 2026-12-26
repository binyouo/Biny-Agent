import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

/** 操作前后各记一次，比较两次就知道网页有没有反应。 */
export type PageMark = z.infer<typeof pageMarkSchema>;
const pageMarkSchema = z.object({ document: z.string(), url: z.string(), changes: z.number(), quietMs: z.number(), requests: z.number(), scroll: z.string(), field: z.string().optional() });

/** 在网页里数 DOM 变化次数。变化次数随文档重新开始，document 用来区分跳转前后的文档。 */
const pageMarkExpression = `(() => {
  const key = Symbol.for("biny.pageMark");
  const mark = window[key] ??= (() => {
    const mark = { id: String(Math.random()), changes: 0, at: 0 };
    new MutationObserver((records) => { mark.changes += records.length; mark.at = performance.now(); })
      .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    return mark;
  })();
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const editable = active instanceof HTMLInputElement ? !["password", "checkbox", "radio", "file"].includes(active.type) : active instanceof HTMLTextAreaElement;
  return {
    document: mark.id, url: location.href, changes: mark.changes, quietMs: mark.at ? performance.now() - mark.at : 1e9,
    requests: performance.getEntriesByType("resource").length, scroll: scrollX + "," + scrollY,
    ...(editable ? { field: active.value.slice(0, 500) } : active?.isContentEditable ? { field: active.innerText.slice(0, 500) } : {})
  };
})()`;

export async function readPageMark(evaluate: (expression: string) => Promise<unknown>): Promise<PageMark | undefined> {
  // 网页停在弹窗上或正在跳转时读不到，当作不知道。
  try { return pageMarkSchema.safeParse(await evaluate(pageMarkExpression)).data; } catch { return undefined; }
}

/** 等网页安静下来：不在加载，DOM 也有一小段时间没变。最多等 boundMs，页面一直在动就不等了。 */
export async function settlePage(page: { stopped(): boolean; loading(): boolean; mark(): Promise<PageMark | undefined> }, signal?: AbortSignal, boundMs = 2500, quietMs = 300): Promise<PageMark | undefined> {
  const end = Date.now() + boundMs;
  let mark: PageMark | undefined;
  await delay(80, undefined, { signal });
  while (!page.stopped()) {
    mark = page.loading() ? undefined : await page.mark();
    if (mark && mark.quietMs >= quietMs || Date.now() >= end) return mark;
    await delay(100, undefined, { signal });
  }
  return mark;
}

/** 操作前后网页没有任何看得见的变化。任何一次没读到都不下结论。 */
export function pageUnchanged(before: PageMark | undefined, after: PageMark | undefined): boolean {
  return before !== undefined && after !== undefined && before.document === after.document && before.url === after.url
    && before.changes === after.changes && before.requests === after.requests && before.scroll === after.scroll && before.field === after.field;
}
