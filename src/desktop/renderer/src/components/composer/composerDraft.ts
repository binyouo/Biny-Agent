import type { DesktopAttachment, DesktopChatPersonalizationOverride } from "../../../../protocol.js";
import type { PendingAttachment } from "./AttachmentList.js";
import type { ReferenceDraft, ReferenceDraftTransition } from "./referenceCompletion.js";

interface ComposerDraftContents {
  draft: ReferenceDraft;
  history: ReferenceDraftTransition[];
  attachments: DesktopAttachment[];
}

export interface ComposerDraftSnapshot extends ComposerDraftContents {
  pendingAttachments: PendingAttachment[];
  submitting: boolean;
  memoryOverride?: DesktopChatPersonalizationOverride;
  rejected: ComposerDraftContents[];
}

export function hasComposerDraftContent({ draft, attachments, pendingAttachments }: ComposerDraftSnapshot): boolean {
  return draft.value.length > 0 || attachments.length > 0 || pendingAttachments.length > 0;
}

export class ComposerDraftState {
  static forKey(drafts: Map<string, ComposerDraftState>, key: string): ComposerDraftState {
    let state = drafts.get(key);
    if (state) {
      drafts.delete(key);
      drafts.set(key, state);
      return state;
    }
    state = new ComposerDraftState();
    drafts.set(key, state);
    // 清理长期积累的空草稿，避免跨会话切换导致 Map 无限增长。
    if (drafts.size > 48) {
      for (const [candidateKey, candidate] of drafts) {
        if (candidateKey === key || candidate.listeners.size > 0) continue;
        const snap = candidate.snapshot;
        if (!hasComposerDraftContent(snap) && !snap.submitting && snap.memoryOverride === undefined && snap.rejected.length === 0) {
          drafts.delete(candidateKey);
          if (drafts.size <= 32) break;
        }
      }
    }
    return state;
  }
  private snapshot: ComposerDraftSnapshot = { draft: { value: "", tokens: [] }, history: [], attachments: [], pendingAttachments: [], submitting: false, rejected: [] };
  private readonly listeners = new Set<() => void>();
  readonly getSnapshot = (): ComposerDraftSnapshot => this.snapshot;
  readonly getMemoryOverride = (): DesktopChatPersonalizationOverride | undefined => this.snapshot.memoryOverride;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  update(change: Partial<ComposerDraftSnapshot> | ((current: ComposerDraftSnapshot) => Partial<ComposerDraftSnapshot>)): void {
    this.snapshot = { ...this.snapshot, ...(typeof change === "function" ? change(this.snapshot) : change) };
    for (const listener of this.listeners) listener();
  }
}
