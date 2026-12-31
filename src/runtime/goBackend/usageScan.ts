import { z } from "zod";
import { readGlobalUsage } from "../../session/inspection.js";
import { scanUsageContributions } from "../../session/usageScan.js";
import type { SessionUsage } from "../../session/recorder.js";
import { GoBackend, type GoBackendOptions } from "./backend.js";
import type { GoBackendFailureReason } from "./protocol.js";

/** usage 里的对象和 TypeScript 实现一样原样透传，不校验字段。 */
const usageScanResultSchema = z.object({
  contributions: z.array(z.object({ eventId: z.string().min(1).optional(), usage: z.array(z.custom<SessionUsage>(value => typeof value === "object" && value !== null && !Array.isArray(value))) })),
  invalidLines: z.number().int().nonnegative()
});

/** 用 Go 扫描会话文件，逐个文件回退。文件的读取与校验仍在 TypeScript 一侧。 */
export async function readGlobalUsageWithGo(options: GoBackendOptions, timeoutMs = 5_000) {
  const backend = new GoBackend(options);
  const fallbacks = new Map<GoBackendFailureReason, number>();
  let closeError: Error | undefined;
  try {
    const result = await readGlobalUsage(async bytes => {
      const outcome = await backend.run("usageScan", {
        method: "usage.scan", params: () => ({ contentBase64: bytes.toString("base64") }), inputBytes: bytes.length, timeoutMs,
        parse: value => usageScanResultSchema.parse(value),
        typescript: () => scanUsageContributions(bytes)
      });
      if (outcome.source === "typescript" && outcome.fallback) {
        const { reason } = outcome.fallback;
        fallbacks.set(reason, (fallbacks.get(reason) ?? 0) + 1);
      }
      return outcome.value;
    });
    // 汇总已经完成，关闭失败只报告，不丢弃结果。
    await backend.close().catch((error: Error) => { closeError = error; });
    return { result, fallbacks, closeError };
  } finally {
    await backend.close().catch(() => undefined);
  }
}
