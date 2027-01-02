// 供 go-backend-search-projection.test.ts 在独立进程里运行。
// mode 为 stay：索引一次后保持 Go 进程常驻，等待被强制结束。
// mode 为 close：关闭之后不调用 process.exit，进程能自然结束才说明没有遗留句柄。
import { GoBackend, type GoBackendOptions } from "../src/runtime/goBackend/backend.js";
import { createGoSearchProjector } from "../src/runtime/goBackend/searchProjection.js";
import { SessionSearchIndex } from "../src/session/searchIndex.js";

const { options, root, file, mode } = JSON.parse(process.argv[2]!) as { options: GoBackendOptions; root: string; file: string; mode: "stay" | "close" };
const backend = new GoBackend(options);
const index = new SessionSearchIndex(root, createGoSearchProjector(backend));
const count = await index.indexSessionFile("session", file);
if (mode === "close") {
  await index.close();
  await backend.close();
  console.log(JSON.stringify({ count }));
} else {
  console.log("ready");
  setInterval(() => undefined, 1_000);
}
