import { EmotionStorage } from "../../agent/context/emotionStorage.js";
import { FatigueService } from "../../agent/context/fatigue.js";

export async function emotionStatusCommand(): Promise<void> {
  const storage = new EmotionStorage();
  const fatigue = await new FatigueService().currentStatus();
  const base = await storage.readBase();
  const current = await storage.readCurrent();
  console.log("=== Emotion ===");
  console.log(`  Mood: ${current.mood} | Energy: ${String(current.energy)}/10 | Valence: ${String(current.valence)}/10`);
  if (current.trigger) console.log(`  ${current.trigger}`);
  console.log(`  Updated: ${base?.updatedAt ?? "never"}`);
  console.log("=== Fatigue ===");
  console.log(`  Fatigue: ${String(fatigue.fatigue)}/100 | Level: ${fatigue.level} | Messages: ${String(fatigue.messageCount)}`);
}

export async function emotionSetBaseCommand(
  mood: string | undefined,
  energy: string | undefined,
  valence: string | undefined,
  description: string[]
): Promise<void> {
  const state = {
    mood: normalizeMood(mood),
    energy: parseEmotionNumber(energy),
    valence: parseEmotionNumber(valence),
    updatedAt: new Date().toISOString(),
    trigger: description.join(" ").trim() || undefined
  };
  await new EmotionStorage().writeBase(state);
  console.log(`✅ Base emotion set: ${state.mood} (energy: ${String(state.energy)}, valence: ${String(state.valence)})`);
}

export async function emotionGetCommand(): Promise<void> {
  const storage = new EmotionStorage();
  console.log(JSON.stringify({
    base: await storage.readBase(),
    current: await storage.readCurrent(),
    fatigue: await new FatigueService().currentStatus()
  }, null, 2));
}

function normalizeMood(value: string | undefined): string {
  return value?.replace(/\s+/gu, " ").trim() || "neutral";
}

function parseEmotionNumber(value: string | undefined): number {
  const parsed = value === undefined ? Number.NaN : Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(10, Math.max(0, parsed)) : 5;
}
