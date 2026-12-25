import { paintedExpression } from "../../src/browser-extension/page.js";

/** Agent 操作网页前发出的命令：让网页照常运行，并等它画出画面。假调试器直接放行。 */
export function preparesPage(method: string, params?: unknown): boolean {
  return method === "Emulation.setFocusEmulationEnabled" || (params as { expression?: unknown } | undefined)?.expression === paintedExpression;
}
