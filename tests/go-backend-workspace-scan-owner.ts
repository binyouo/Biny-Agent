// 供 go-backend-workspace-scan.test.ts 在独立进程里运行：扫描一次后保持 Go 进程常驻，等待被强制结束。
import { GoBackend, type GoBackendOptions } from "../src/runtime/goBackend/backend.js";
import { createGoWorkspaceScanner } from "../src/runtime/goBackend/workspaceScan.js";

const { options, root } = JSON.parse(process.argv[2]!) as { options: GoBackendOptions; root: string };
await createGoWorkspaceScanner(new GoBackend(options))({ root, ignore: [], limit: 10, relativeRoot: "." });
console.log("ready");
setInterval(() => undefined, 1_000);
