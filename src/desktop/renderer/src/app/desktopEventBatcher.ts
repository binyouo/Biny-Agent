import type { DesktopAgentEventEnvelope } from "../../../protocol.js";
import { mergeLiveTimelineEvent } from "../sessionTimeline.js";

interface BufferedEvent {
  envelope: DesktopAgentEventEnvelope;
  bytes: number;
  contentBytes: number;
}

interface DesktopEventBatcherOptions {
  maxEvents?: number;
  maxBytes?: number;
  scheduleFlush?(flush: () => void): () => void;
}

const encoder = new TextEncoder();
const DELTA_ENVELOPE_BASE_BYTES = 384;

function estimateUtf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

export function createDesktopEventBatcher(onBatch: (batch: DesktopAgentEventEnvelope[]) => void, options: DesktopEventBatcherOptions = {}) {
  const maxEvents = options.maxEvents ?? 128;
  const maxBytes = options.maxBytes ?? 256 * 1024;
  const scheduleFlush = options.scheduleFlush ?? ((flush: () => void) => {
    const timer = setTimeout(flush, 16);
    return () => clearTimeout(timer);
  });
  let pending: BufferedEvent[] = [];
  let pendingBytes = 0;
  let cancelFlush: (() => void) | undefined;
  let disposed = false;

  const flush = (): void => {
    cancelFlush?.();
    cancelFlush = undefined;
    if (!pending.length) return;
    const batch = pending.map((entry) => entry.envelope);
    pending = [];
    pendingBytes = 0;
    onBatch(batch);
  };

  return {
    push(envelope: DesktopAgentEventEnvelope): void {
      if (disposed) return;
      const previous = pending.at(-1);
      const merged = previous?.envelope.projectId === envelope.projectId && previous.envelope.primary === envelope.primary && envelope.event
        ? mergeLiveTimelineEvent(previous.envelope.event, envelope.event)
        : undefined;
      const deltaContent = envelope.event?.type === "reasoning.delta" || envelope.event?.type === "assistant.delta"
        ? envelope.event.content
        : undefined;
      const contentBytes = deltaContent !== undefined ? estimateUtf8Bytes(deltaContent) : 0;
      // 文本增量走 O(n) 估算，避免每个 token 整包 JSON.stringify(envelope)。
      const bytes = deltaContent !== undefined ? DELTA_ENVELOPE_BASE_BYTES + contentBytes : encoder.encode(JSON.stringify(envelope)).byteLength;
      if (merged && previous) {
        const mergedBytes = previous.bytes + contentBytes;
        pendingBytes += contentBytes;
        pending[pending.length - 1] = { envelope: { ...envelope, event: merged }, bytes: mergedBytes, contentBytes: contentBytes + previous.contentBytes };
      } else {
        pending.push({ envelope, bytes, contentBytes });
        pendingBytes += bytes;
      }
      if (pending.length >= maxEvents || pendingBytes >= maxBytes) flush();
      else cancelFlush ??= scheduleFlush(flush);
    },
    flush,
    dispose(): void {
      disposed = true;
      cancelFlush?.();
      cancelFlush = undefined;
      pending = [];
      pendingBytes = 0;
    }
  };
}
