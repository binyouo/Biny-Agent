import { findRuleHits } from "../../../../../privacy/rules.js";

const PLACEHOLDER_RE = /\{\{[A-Z][A-Z0-9_]*_[a-z2-7]{8}\}\}/gu;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

export interface PrivacyPreviewPreset {
  id: string;
  label: string;
  text: string;
}

export const PRIVACY_PREVIEW_PRESETS: readonly PrivacyPreviewPreset[] = [
  {
    id: "credentials",
    label: "密钥与密码",
    text: 'OPENAI_API_KEY="sk-proj-demo00000000000000000000"\nDB_PASSWORD=s3cr3t_local_pass'
  },
  {
    id: "context",
    label: "手机号与订单",
    text: "联系电话：13800138000 · 邮箱 dev@acme-corp.test\n订单号：13800138000（流水号不误伤）"
  },
  {
    id: "infra",
    label: "运维与存储",
    text: "ssh ops@45.33.32.156  # s3://prod-vault-backup"
  }
];

export type PrivacyPreviewToken =
  | { type: "text"; text: string }
  | { type: "masked"; kind: string; original: string; masked: string };

export interface PrivacyPreviewResult {
  tokens: PrivacyPreviewToken[];
  hits: Array<{ kind: string; original: string; masked: string }>;
  uniqueKinds: string[];
}

function previewTag(kind: string, value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const input = `${kind}\0${value}`;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
  }
  let code = "";
  let bits = h1;
  for (let i = 0; i < 8; i++) {
    if (i === 4) bits = h2;
    code += BASE32[(bits >>> ((i % 4) * 5)) & 31]!;
  }
  return `{{${kind}_${code}}}`;
}

export function previewPrivacyMask(text: string): PrivacyPreviewResult {
  if (!text) return { tokens: [], hits: [], uniqueKinds: [] };
  const placeholders = [...text.matchAll(PLACEHOLDER_RE)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length
  }));
  const spans = findRuleHits(text)
    .filter((span) => !placeholders.some((p) => span.start < p.end && span.end > p.start))
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const tokens: PrivacyPreviewToken[] = [];
  const hits: Array<{ kind: string; original: string; masked: string }> = [];
  const seenKinds = new Set<string>();
  let cursor = 0;

  for (const span of spans) {
    if (span.start < cursor) continue;
    if (span.start > cursor) {
      tokens.push({ type: "text", text: text.slice(cursor, span.start) });
    }
    const original = text.slice(span.start, span.end);
    const masked = previewTag(span.kind, original);
    tokens.push({ type: "masked", kind: span.kind, original, masked });
    hits.push({ kind: span.kind, original, masked });
    seenKinds.add(span.kind);
    cursor = span.end;
  }
  if (cursor < text.length) {
    tokens.push({ type: "text", text: text.slice(cursor) });
  }
  return { tokens, hits, uniqueKinds: [...seenKinds] };
}
