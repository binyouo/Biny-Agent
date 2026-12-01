import type { SessionEvent } from "./recorder.js";

const maxCachedSessions = 32;
const maxCachedSourceBytes = 64 * 1024 * 1024;

export interface SessionFileFingerprint {
  size: number;
  mtimeMs: number;
  ctimeMs?: number;
  dev?: number;
  ino?: number;
}

interface SessionParseCacheEntry {
  fingerprint: SessionFileFingerprint;
  events: SessionEvent[];
  source?: SessionParseSource;
  weight: number;
}

export interface SessionParseSource {
  bytes: Buffer;
  newlineCount: number;
}

const cache = new Map<string, SessionParseCacheEntry>();
let cachedSourceBytes = 0;

export function previousSessionParse(filePath: string): Readonly<SessionParseCacheEntry> | undefined {
  return cache.get(filePath);
}

export function sessionFileFingerprint(stat: SessionFileFingerprint): SessionFileFingerprint {
  return { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, dev: stat.dev, ino: stat.ino };
}

export function lookupSessionEvents(filePath: string, fingerprint: SessionFileFingerprint): SessionEvent[] | undefined {
  const entry = cache.get(filePath);
  if (!entry) return undefined;
  if (!sameSessionFingerprint(entry.fingerprint, fingerprint)) {
    cache.delete(filePath);
    cachedSourceBytes -= entry.weight;
    return undefined;
  }
  cache.delete(filePath);
  cache.set(filePath, entry);
  return entry.events;
}

function store(filePath: string, fingerprint: SessionFileFingerprint, events: SessionEvent[], source?: SessionParseSource): void {
  const weight = Math.max(0, fingerprint.size) + (source?.bytes.length ?? 0);
  const existing = cache.get(filePath);
  if (existing) {
    cachedSourceBytes -= existing.weight;
    cache.delete(filePath);
  }
  if (weight > maxCachedSourceBytes) return;
  cache.set(filePath, { fingerprint, events, source, weight });
  cachedSourceBytes += weight;
  while (cache.size > maxCachedSessions || cachedSourceBytes > maxCachedSourceBytes) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    const evicted = cache.get(oldest.value);
    if (evicted) cachedSourceBytes -= evicted.weight;
    cache.delete(oldest.value);
  }
}

export function cachedSessionEvents(
  filePath: string,
  fingerprint: SessionFileFingerprint,
  load: () => { events: SessionEvent[]; complete: boolean; source?: SessionParseSource }
): SessionEvent[] {
  const cached = lookupSessionEvents(filePath, fingerprint);
  if (cached) return cached;
  const { events, complete, source } = load();
  if (complete) store(filePath, fingerprint, events, source);
  return events;
}

export function clearSessionParseCache(): void {
  cache.clear();
  cachedSourceBytes = 0;
}

export function sameSessionFingerprint(left: SessionFileFingerprint, right: SessionFileFingerprint): boolean {
  return left.size === right.size && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs && left.dev === right.dev && left.ino === right.ino;
}
