import type { TurnExtension, TurnExtensionHost, TurnInfo } from "../../agent/turnExtension.js";
import { readSessionEvents } from "../../session/events.js";
import type { SessionRecorder } from "../../session/recorder.js";
import { freshRecipeSuggestions, RecipeStateStore } from "../../session/recipes.js";

/** 回合完成后看看有没有值得存成食谱的做法，每条只提示一次。 */
export class RecipeExtension implements TurnExtension {
  private readonly pending = new Set<Promise<void>>();
  private closed = false;

  constructor(private readonly host: TurnExtensionHost) {}

  turnCompleted({ runId }: TurnInfo): void {
    if (this.closed) return;
    const task = this.suggest(this.host.recorder(), this.host.persistenceRoot(), runId)
      .catch(() => undefined).finally(() => this.pending.delete(task));
    this.pending.add(task);
  }

  async settle(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.settle();
  }

  private async suggest(recorder: SessionRecorder, persistenceRoot: string, runId?: string): Promise<void> {
    const { sessionId } = recorder;
    await recorder.flush();
    const events = await readSessionEvents(recorder.filePath);
    const store = new RecipeStateStore(persistenceRoot);
    const recipes = freshRecipeSuggestions(events, sessionId, await store.read(sessionId));
    for (const recipe of recipes) {
      await store.set(sessionId, recipe.id, "notified");
      try {
        this.host.notifyRecipe({ recipe, runId });
      } catch {}
    }
  }
}
