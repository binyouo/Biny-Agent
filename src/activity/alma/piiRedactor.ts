// 来自 Alma（https://github.com/yetone/alma，MIT）的 electron/services/piiRedactor.ts，提交 bc925c3。
// 去掉了文件末尾的手动自检。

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
export const PII_PATTERN_VERSION = 1;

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
    { kind: 'API_KEY', regex: /sk-[A-Za-z0-9]{20,}/g },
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
}

const CUSTOM_RULE_CACHE_MAX = 256;
const customRuleCache = new Map<string, RegExp>();

function compileSingleCustomRule(rule: string): RegExp {
    const hit = customRuleCache.get(rule);
    if (hit) {
        // LRU touch
        customRuleCache.delete(rule);
        customRuleCache.set(rule, hit);
        return hit;
    }
    let compiled: RegExp;
    try {
        compiled = new RegExp(rule, 'gu');
    } catch {
        compiled = new RegExp(rule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gu');
    }
    if (customRuleCache.size >= CUSTOM_RULE_CACHE_MAX) {
        const oldest = customRuleCache.keys().next().value;
        if (oldest !== undefined) customRuleCache.delete(oldest);
    }
    customRuleCache.set(rule, compiled);
    return compiled;
}

/**
 * compileCustomRules turns the user's own rules (Settings → Activity
 * Recorder → OCR redaction, one per line) into global regexes. A line that
 * is not a valid regex is matched as literal text, so a typo never turns a
 * rule off. Blank lines are skipped.
 */
export function compileCustomRules(rules: readonly string[] | undefined): RegExp[] {
    const out: RegExp[] = [];
    for (const raw of rules ?? []) {
        if (typeof raw !== 'string') continue;
        const rule = raw.trim();
        if (!rule) continue;
        const re = compileSingleCustomRule(rule);
        re.lastIndex = 0;
        out.push(re);
    }
    return out;
}

export function redactPII(text: string, opts?: { aggressive?: boolean; customRules?: readonly string[] }): RedactResult {
    const aggressive = opts?.aggressive ?? false;
    const hits: Record<string, number> = {};
    let result = text;

    // The user's own rules first, all matched against the original text: a
    // phone-number rule must not eat the middle of an ID number another rule
    // covers. Where matches overlap the one starting first wins, and of
    // those the longest.
    if (opts?.customRules && opts.customRules.length > 0) {
        const spans: Array<[number, number]> = [];
        for (const re of compileCustomRules(opts.customRules)) {
            re.lastIndex = 0;
            for (const m of result.matchAll(re)) {
                // A rule that matches nothing (e.g. `x*`) must not splice markers between every char.
                if (m[0] && m.index !== undefined) spans.push([m.index, m.index + m[0].length]);
            }
            re.lastIndex = 0;
        }
        if (spans.length) {
            spans.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
            let out = '';
            let at = 0;
            for (const [start, end] of spans) {
                if (start < at) continue;
                out += result.slice(at, start) + '[REDACTED:CUSTOM]';
                at = end;
                hits.CUSTOM = (hits.CUSTOM ?? 0) + 1;
            }
            result = out + result.slice(at);
        }
    }

    for (const pattern of PATTERNS) {
        if (pattern.aggressive && !aggressive) continue;

        // Reuse the precompiled RegExp instead of calling `new RegExp(...)` on
        // every invocation (which discards V8 Irregexp compiled code); JS is
        // single-threaded and resetting lastIndex guarantees clean state.
        const re = pattern.regex;
        re.lastIndex = 0;
        try {
            result = result.replace(re, match => {
                if (pattern.validate && !pattern.validate(match)) {
                    return match; // false positive — leave it alone
                }
                hits[pattern.kind] = (hits[pattern.kind] ?? 0) + 1;
                return `[REDACTED:${pattern.kind}]`;
            });
        } finally {
            re.lastIndex = 0;
        }
    }

    return { redacted: result, hits };
}
