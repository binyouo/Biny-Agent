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
  private lastCommitted: TranscriptState["committed"] | undefined;
  private committedOrdered: TranscriptItemComponent[] = [];
  private activeIds = new Set<string>();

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
    const previousCommitted = this.lastCommitted;
    this.lastCommitted = undefined;
    const committed = transcript.committed;
    const active = transcript.active;
    let changed = false;

    if (committed === previousCommitted && this.committedOrdered.length > 0) {
      const nextActiveIds = new Set<string>();
      const activeOrdered: TranscriptItemComponent[] = [];
      let prev: TranscriptItemComponent | undefined = this.committedOrdered.at(-1);
      for (const item of active) {
        nextActiveIds.add(item.id);
        const existing = this.components.get(item.id);
        if (existing) {
          if (existing instanceof ToolExecutionComponent) existing.setLeadingSpace(!(prev instanceof ToolExecutionComponent));
          if (this.lastItems.get(item.id) !== item) {
            existing.update(item);
            this.lastItems.set(item.id, item);
            changed = true;
          }
          activeOrdered.push(existing);
          prev = existing;
          continue;
        }
        const created = createItemComponent(item);
        if (!created) continue;
        if (created instanceof ToolExecutionComponent) created.setLeadingSpace(!(prev instanceof ToolExecutionComponent));
        this.components.set(item.id, created);
        this.lastItems.set(item.id, item);
        activeOrdered.push(created);
        prev = created;
        changed = true;
      }
      for (const id of this.activeIds) {
        if (nextActiveIds.has(id)) continue;
        this.components.delete(id);
        this.lastItems.delete(id);
        changed = true;
      }
      this.activeIds = nextActiveIds;
      const expectedLength = this.committedOrdered.length + activeOrdered.length;
      if (changed || this.children.length !== expectedLength
        || activeOrdered.some((component, index) => component !== this.children[this.committedOrdered.length + index])) {
        this.children = [...this.committedOrdered, ...activeOrdered];
        changed = true;
      }
      this.lastCommitted = committed;
      this.lastTranscript = transcript;
      return changed;
    }

    const seen = new Set<string>();
    const committedOrdered: TranscriptItemComponent[] = [];
    const activeOrdered: TranscriptItemComponent[] = [];
    const nextActiveIds = new Set<string>();
    let prev: TranscriptItemComponent | undefined;

    const appendItem = (item: TranscriptItem, target: TranscriptItemComponent[]): void => {
      seen.add(item.id);
      const existing = this.components.get(item.id);
      if (existing) {
        if (existing instanceof ToolExecutionComponent) existing.setLeadingSpace(!(prev instanceof ToolExecutionComponent));
        if (this.lastItems.get(item.id) !== item) {
          existing.update(item);
          this.lastItems.set(item.id, item);
          changed = true;
        }
        target.push(existing);
        prev = existing;
        return;
      }
      const created = createItemComponent(item);
      if (!created) return;
      if (created instanceof ToolExecutionComponent) created.setLeadingSpace(!(prev instanceof ToolExecutionComponent));
      this.components.set(item.id, created);
      this.lastItems.set(item.id, item);
      target.push(created);
      prev = created;
      changed = true;
    };

    for (const item of committed) appendItem(item, committedOrdered);
    for (const item of active) {
      nextActiveIds.add(item.id);
      appendItem(item, activeOrdered);
    }

    for (const id of [...this.components.keys()]) {
      if (seen.has(id)) continue;
      this.components.delete(id);
      this.lastItems.delete(id);
      changed = true;
    }

    this.committedOrdered = committedOrdered;
    this.activeIds = nextActiveIds;
    const ordered = [...committedOrdered, ...activeOrdered];
    if (changed || ordered.some((component, index) => component !== this.children[index]) || ordered.length !== this.children.length) {
      this.children = ordered;
      changed = true;
    }
    this.lastCommitted = committed;
    this.lastTranscript = transcript;
    return changed;
  }

  componentFor(itemId: string): TranscriptItemComponent | undefined {
    return this.components.get(itemId);
  }

  reset(): void {
    this.lastTranscript = undefined;
    this.lastCommitted = undefined;
    this.committedOrdered = [];
    this.activeIds.clear();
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
