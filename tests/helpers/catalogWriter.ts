/** 另一个进程里的写入方：准备好之后等标准输入，报告开始，再更新同一个会话的目录记录，打印用时和结果。参数：工作区、会话。 */
import { once } from "node:events";
import { updateSessionCatalogMetadata } from "../../src/session/catalog.js";

const [workspace, session] = process.argv.slice(2) as [string, string];

void (async () => {
  process.stdout.write("ready\n");
  await once(process.stdin, "data");
  process.stdout.write("started\n");
  const started = performance.now();
  const outcome = await updateSessionCatalogMetadata(workspace, session, { pinned: true }, undefined, { indexRefresh: "wait" }).then(() => "ok", (error: unknown) => (error as Error).message);
  process.stdout.write(`${JSON.stringify({ outcome, ms: Math.round(performance.now() - started) })}\n`);
})();
