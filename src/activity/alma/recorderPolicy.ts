// 来自 Alma（https://github.com/yetone/alma，MIT）的 electron/services/activityRecorderPolicy.ts，提交 bc925c3。
// 只取耗电与离开状态的降频规则，内容未改。

// ── Power and attention pacing ──────────────────────────────────────────────
// The recorder grabbed the screen every 12s and OCR'd every third kept frame
// whatever the Mac was doing: on battery, in Low Power Mode, throttled, or
// with nobody at it for an hour (Discord: Xmegz, ~27% CPU on an M1 Pro).

export interface PowerState {
    onBattery: boolean;
    lowPower: boolean;
    /** The OS is throttling the CPU for heat. */
    hot: boolean;
}

export const NO_POWER_LIMITS: PowerState = { onBattery: false, lowPower: false, hot: false };

/** After this long with no input anywhere, the timed captures stop until input comes back. */
export const DEEP_IDLE_MS = 5 * 60_000;

/** Reads `pmset -g batt`, `pmset -g` and `pmset -g therm` (macOS). */
export function parsePmset(batt: string, settings: string, therm: string): PowerState {
    const onBattery = /drawing from 'Battery Power'/i.test(batt);
    const lowPower = /^\s*(lowpowermode|powermode)\s+1\b/im.test(settings);
    const limit = /CPU_Speed_Limit\s*=\s*(\d+)/i.exec(therm);
    const hot = !!limit && Number(limit[1]) < 100;
    return { onBattery, lowPower, hot };
}

export interface CapturePace {
    /** Run the timed visual-change poll and heartbeat at all. */
    timed: boolean;
    /** Let 1 in this many visual-poll ticks through (before the idle stride). */
    visualStride: number;
    /** Multiplier on ocrEveryN. */
    ocrStride: number;
}

/**
 * How hard the recorder may work. Input-driven captures (a click, a typing
 * pause, an app switch) always stay: they are what the user is doing.
 */
export function capturePace(power: PowerState, deepIdle: boolean): CapturePace {
    if (power.lowPower || power.hot) return { timed: false, visualStride: 1, ocrStride: 3 };
    if (deepIdle) return { timed: false, visualStride: 1, ocrStride: 1 };
    if (power.onBattery) return { timed: true, visualStride: 3, ocrStride: 2 };
    return { timed: true, visualStride: 1, ocrStride: 1 };
}
