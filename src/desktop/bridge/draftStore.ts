import { promises as fs } from "node:fs";
import path from "node:path";
import { isNotFound, moveIntoPlace } from "../../utils/fs.js";
import { bridgeOperations, type BridgeDraft } from "./protocol.js";

/** 草稿按“项目:会话”保存，关窗、退出或适配器异常后都能取回。 */
export class BridgeDraftStore {
  private drafts = new Map<string, BridgeDraft>();
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  /** 读不到或内容损坏时把原文件留在旁边，之后的保存不会盖掉它。 */
  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await fs.readFile(this.filePath, "utf8")) as Record<string, unknown>;
      for (const [key, draft] of Object.entries(raw)) {
        const parsed = bridgeOperations["draft.save"].safeParse({ key, draft });
        if (parsed.success && parsed.data.draft) this.drafts.set(key, parsed.data.draft);
      }
    } catch (error) {
      if (!isNotFound(error)) await fs.rename(this.filePath, `${this.filePath}.corrupt-${String(Date.now())}`).catch(() => undefined);
    }
  }

  all(): Record<string, BridgeDraft> {
    return Object.fromEntries(this.drafts);
  }

  set(key: string, draft: BridgeDraft | undefined): void {
    if (draft && (draft.text || draft.attachments.length)) this.drafts.set(key, draft);
    else this.drafts.delete(key);
    this.dirty = true;
    this.timer ??= setTimeout(() => { void this.flush().catch(() => undefined); }, 200);
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty) return await this.tail;
    const content = JSON.stringify(this.all());
    const write = this.tail.then(async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const temporary = `${this.filePath}.tmp`;
      await fs.writeFile(temporary, content, { encoding: "utf8", mode: 0o600 });
      await moveIntoPlace(temporary, this.filePath);
    });
    this.dirty = false;
    this.tail = write.catch(() => { this.dirty = true; });
    await write;
  }
}
