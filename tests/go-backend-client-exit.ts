// 供 go-backend-client.test.ts 在独立进程里运行：关闭之后不调用 process.exit，进程能自然结束才说明没有遗留句柄。
import { GoBackend, type GoBackendOptions } from "../src/runtime/goBackend/backend.js";

const { options, method, timeoutMs } = JSON.parse(process.argv[2]!) as { options: GoBackendOptions; method: string; timeoutMs: number };
const backend = new GoBackend(options);
const outcome = await backend.run("usageScan", { method, timeoutMs, parse: () => "go", typescript: () => "typescript" });
await backend.close();
console.log(JSON.stringify({ source: outcome.source, reason: "fallback" in outcome ? outcome.fallback?.reason : undefined }));
