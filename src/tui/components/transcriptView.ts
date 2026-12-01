import { Container } from "@earendil-works/pi-tui";
import { CardComponent } from "./cards.js";
import {
  AssistantMessageComponent,
  ActivitySummaryComponent,
  NoticeComponent,
  ThinkingComponent,
  ToolExecutionComponent,
  UserMessageComponent,
  type TranscriptItemComponent
} from "./messages.js";
import type { TranscriptItem, TranscriptState } from "../types.js";

export class TranscriptView extends Container {
  private readonly components = new Map<string, TranscriptItemComponent>();
  private readonly lastItems = new Map<string, TranscriptItem>();
  private lastTranscript: TranscriptState | undefined;

  override invalidate(): void {
    for (const [id, component] of this.components) {
      const item = this.lastItems.get(id);
      if (item) component.update(item);
    }
    super.invalidate();
  }

  sync(transcript: TranscriptState): boolean {
    if (transcript === this.lastTranscript) return false;
    this.lastTranscript = undefined;
    const items = [...transcript.committed, ...transcript.active];
    const seen = new Set<string>();
    let changed = false;

    const ordered: TranscriptItemComponent[] = [];
    for (const item of items) {
      seen.add(item.id);
      const existing = this.components.get(item.id);
      if (existing) {
        if (existing instanceof ToolExecutionComponent) existing.setLeadingSpace(!(ordered.at(-1) instanceof ToolExecutionComponent));
        if (this.lastItems.get(item.id) !== item) {
          existing.update(item);
          this.lastItems.set(item.id, item);
          changed = true;
        }
        ordered.push(existing);
        continue;
      }
      const created = createItemComponent(item);
      if (!created) continue;
      if (created instanceof ToolExecutionComponent) created.setLeadingSpace(!(ordered.at(-1) instanceof ToolExecutionComponent));
      this.components.set(item.id, created);
      this.lastItems.set(item.id, item);
      ordered.push(created);
      changed = true;
    }

    for (const id of [...this.components.keys()]) {
      if (seen.has(id)) continue;
      this.components.delete(id);
      this.lastItems.delete(id);
      changed = true;
    }

    if (changed || ordered.some((component, index) => component !== this.children[index]) || ordered.length !== this.children.length) {
      this.children = ordered;
      changed = true;
    }
    this.lastTranscript = transcript;
    return changed;
  }

  componentFor(itemId: string): TranscriptItemComponent | undefined {
    return this.components.get(itemId);
  }

  reset(): void {
    this.lastTranscript = undefined;
    this.components.clear();
    this.lastItems.clear();
    this.children = [];
  }
}

function createItemComponent(item: TranscriptItem): TranscriptItemComponent | undefined {
  if (item.kind === "user") return new UserMessageComponent(item);
  if (item.kind === "assistant") return new AssistantMessageComponent(item);
  if (item.kind === "activity") return new ActivitySummaryComponent(item);
  if (item.kind === "reasoning") return new ThinkingComponent(item);
  if (item.kind === "tool") return new ToolExecutionComponent(item);
  if (item.kind === "card") return new CardComponent(item);
  return new NoticeComponent(item);
}
