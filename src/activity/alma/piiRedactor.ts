// 来自 Alma（https://github.com/yetone/alma，MIT）的 electron/services/piiRedactor.ts，提交 bc925c3。
// 去掉了文件末尾的手动自检。改动：自定义规则在工作线程里限时执行，重叠的命中合并后再替换，写错的规则会报告。

import { Worker } from 'node:worker_threads';

/**
 * PII Redaction Engine
 *
 * Lightweight regex-based redaction layer that strips secrets, tokens,
 * credit-card numbers and other PII from OCR text before it hits SQLite.
 * Inspired by LittleBird's PII Redaction Engine (see reverse-engineering report §6).
 *
 * Each match is replaced with `[REDACTED:<kind>]` so downstream consumers
 * (embedder, analyzer, journal) never see raw secrets.
 */

// Bump this when patterns are added / changed so we can re-redact on upgrade.
export const PII_PATTERN_VERSION = 2;

export type PiiKind = 'API_KEY' | 'JWT' | 'BEARER_TOKEN' | 'CREDIT_CARD' | 'SSN' | 'PRIVATE_KEY' | 'PASSWORD' | 'CUSTOM';

interface PiiPattern {
    kind: PiiKind;
    regex: RegExp;
    /** If true, only applied when opts.aggressive is set */
    aggressive?: boolean;
    /** Optional validator — return true to confirm the match is real */
    validate?: (match: string) => boolean;
}

// ── Luhn check (credit card validation) ──────────────────────

function luhnCheck(digits: string): boolean {
    let sum = 0;
    let alternate = false;
    for (let i = digits.length - 1; i >= 0; i--) {
        let n = parseInt(digits[i]!, 10);
        if (alternate) {
            n *= 2;
            if (n > 9) n -= 9;
        }
        sum += n;
        alternate = !alternate;
    }
    return sum % 10 === 0;
}

// ── Patterns ─────────────────────────────────────────────────

const PATTERNS: PiiPattern[] = [
    // Private key blocks (must come before shorter patterns to avoid partial matches)
    {
        kind: 'PRIVATE_KEY',
        regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    },
    // Generic API keys
    // sk-ant-api03-、sk-proj- 等前缀和密钥正文都可能含连字符。
    { kind: 'API_KEY', regex: /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20,}/g },
    { kind: 'API_KEY', regex: /ghp_[A-Za-z0-9]{20,}/g },
    { kind: 'API_KEY', regex: /xoxb-[A-Za-z0-9-]+/g },
    { kind: 'API_KEY', regex: /AIza[0-9A-Za-z_-]{35}/g },
    { kind: 'API_KEY', regex: /AKIA[0-9A-Z]{16}/g },
    // JWT
    { kind: 'JWT', regex: /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g },
    // Bearer tokens
    { kind: 'BEARER_TOKEN', regex: /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/g },
    // Credit card numbers (13-19 digits, possibly separated by spaces or dashes)
    {
        kind: 'CREDIT_CARD',
        regex: /\b(?:\d[ -]*?){13,19}\b/g,
        validate: (match: string) => {
            const digits = match.replace(/[^0-9]/g, '');
            return digits.length >= 13 && digits.length <= 19 && luhnCheck(digits);
        },
    },
    // SSN-like
    { kind: 'SSN', regex: /\b\d{3}-\d{2}-\d{4}\b/g },
    // Password patterns (aggressive mode only)
    {
        kind: 'PASSWORD',
        regex: /password["'\s:=]+\S{6,}/gi,
        aggressive: true,
    },
];

// ── Public API ───────────────────────────────────────────────

export interface RedactResult {
    redacted: string;
    hits: Record<string, number>;
    /** 自定义规则超时或执行失败，整段文字已隐藏。 */
    failed?: boolean;
}

interface Span {
    start: number;
    end: number;
    kind: PiiKind;
}

const RULE_TIMEOUT_MS = 1_000;
const WORKER_STARTUP_TIMEOUT_MS = 10_000;

const customRuleWorker = `
void (async () => {
const { parentPort, workerData } = await import("node:worker_threads");
parentPort.postMessage("ready");
const spans = [];
for (const { source, flags } of workerData.rules) {
  for (const match of workerData.text.matchAll(new RegExp(source, flags))) {
    if (match[0]) spans.push([match.index, match.index + match[0].length]);
  }
}
parentPort.postMessage(spans);
})();
`;

function compileCustomRule(rule: string): { source: string; flags: string; valid: boolean } {
    // u 模式不接受 \- 这类多余的转义，换成等价的码位写法，规则含义不变。
    const escaped = rule.replace(/\\([^])/gu, (pair, char: string) =>
        /[A-Za-z0-9^$\\.*+?()[\]{}|/]/u.test(char) ? pair : `\\u{${char.codePointAt(0)!.toString(16)}}`);
    const candidates = [{ source: escaped, flags: 'gu' }];
    // 去掉 u 后 \p{…}、\u{…} 会变成普通字母，规则看似有效却不起作用。
    if (!/\\[pPu]\{/u.test(rule)) candidates.push({ source: rule, flags: 'g' });
    for (const candidate of candidates) {
        try {
            new RegExp(candidate.source, candidate.flags);
            return { ...candidate, valid: true };
        } catch {
            /* 试下一种写法 */
        }
    }
    return { source: rule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags: 'gu', valid: false };
}

/** 不是有效正则、只能按原文匹配的规则，返回从 1 开始的序号。 */
export function invalidCustomRules(rules: readonly string[]): number[] {
    return rules.flatMap((rule, index) => (compileCustomRule(rule).valid ? [] : [index + 1]));
}

/** 正则回溯无法在本线程中断，慢规则会卡住整个宿主，所以放到可终止的线程里。失败时返回 undefined。 */
async function matchCustomRules(text: string, rules: readonly string[]): Promise<Span[] | undefined> {
    let worker: Worker | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
        const started = (worker = new Worker(customRuleWorker, {
            eval: true,
            execArgv: [],
            env: {},
            workerData: { text, rules: rules.map(compileCustomRule) },
            resourceLimits: { maxOldGenerationSizeMb: 64, stackSizeMb: 4 },
        }));
        const spans = await new Promise<Array<[number, number]>>((resolve, reject) => {
            const limit = (ms: number): void => {
                clearTimeout(timer);
                timer = setTimeout(() => reject(new Error('Redaction rules timed out')), ms);
            };
            limit(WORKER_STARTUP_TIMEOUT_MS);
            started.on('message', (message: 'ready' | Array<[number, number]>) => {
                if (message === 'ready') limit(RULE_TIMEOUT_MS);
                else resolve(message);
            });
            started.once('error', reject);
            started.once('exit', () => reject(new Error('Redaction worker exited')));
        });
        return spans.map(([start, end]) => ({ start, end, kind: 'CUSTOM' }));
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
        await worker?.terminate();
    }
}

export async function redactPII(text: string, opts?: { aggressive?: boolean; customRules?: readonly string[] }): Promise<RedactResult> {
    const spans = opts?.customRules?.length ? await matchCustomRules(text, opts.customRules) : [];
    // 不知道哪些内容该隐藏时，整段都不保存。
    if (!spans) return { redacted: '[REDACTED:CUSTOM]', hits: { CUSTOM: 1 }, failed: true };

    for (const { kind, regex, aggressive, validate } of PATTERNS) {
        if (aggressive && !opts?.aggressive) continue;
        for (const match of text.matchAll(regex)) {
            if (validate && !validate(match[0])) continue; // false positive — leave it alone
            spans.push({ start: match.index, end: match.index + match[0].length, kind });
        }
    }

    // 全部规则都对原文匹配，重叠的命中合并成一段，否则后一段的尾部会漏出来。
    spans.sort((x, y) => x.start - y.start || y.end - x.end);
    const hits: Record<string, number> = {};
    let redacted = '';
    let at = 0;
    for (const { start, end, kind } of spans) {
        if (start >= at) {
            redacted += `${text.slice(at, start)}[REDACTED:${kind}]`;
            hits[kind] = (hits[kind] ?? 0) + 1;
        }
        at = Math.max(at, end);
    }
    return { redacted: redacted + text.slice(at), hits };
}
