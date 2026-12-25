// 来自 Alma（https://github.com/yetone/alma，MIT）的 electron/services/activityAnalyzer.ts，提交 bc925c3。
// 只取失败分析的重试规则，数值未改。

/** Failed attempts after which a session stays failed (until re-analyzed by hand). */
export const ANALYSIS_MAX_RETRIES = 5;
/** Failed sessions one pass retries at most. */
export const ANALYSIS_RETRIES_PER_PASS = 3;
/** Wait before the first retry; it doubles each time, up to `RETRY_MAX_DELAY_MS`. */
const RETRY_BASE_DELAY_MS = 30 * 60 * 1000;
const RETRY_MAX_DELAY_MS = 24 * 60 * 60 * 1000;

/** Wait before retry number `attempts` (1-based): base · 2^(attempts−1), capped. */
export function retryDelayMs(attempts: number): number {
    const n = Math.max(1, Math.min(attempts, 30));
    return Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (n - 1));
}
