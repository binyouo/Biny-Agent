export interface EmotionState {
  mood: string;
  valence: number;
  energy: number;
  updatedAt: string;
  trigger?: string;
}

export const BASE_DECAY_MS = 6 * 60 * 60 * 1_000;
export const EMOTION_RESTING_VALENCE = 6;

export const DEFAULT_EMOTION_STATE: EmotionState = {
  mood: "cheerful",
  valence: 7,
  energy: 7,
  updatedAt: "",
  trigger: "default personality — curious, slightly sassy, warm"
};

/** 现在的心情：全局的基础心情，6 小时内逐渐回到平静偏好的状态；没写过时用默认性格。不按会话打分。 */
export function currentEmotion(base: EmotionState | undefined, now: Date = new Date()): EmotionState {
  return decayState(base ?? DEFAULT_EMOTION_STATE, BASE_DECAY_MS, now);
}

function decayState(
  state: EmotionState,
  decayMs: number,
  now: Date
): EmotionState {
  const updatedAt = Date.parse(state.updatedAt);
  const currentTime = now.getTime();
  if (!state.updatedAt || !Number.isFinite(updatedAt) || !Number.isFinite(currentTime)) return normalizeState(state);
  const age = currentTime - updatedAt;
  if (age <= 0 || age > decayMs) {
    return {
      ...normalizeState(state),
      mood: DEFAULT_EMOTION_STATE.mood,
      valence: EMOTION_RESTING_VALENCE
    };
  }
  const normalized = normalizeState(state);
  return {
    ...normalized,
    valence: Math.round(normalized.valence + (EMOTION_RESTING_VALENCE - normalized.valence) * (age / decayMs))
  };
}

function normalizeState(state: EmotionState): EmotionState {
  return {
    mood: state.mood.trim() || DEFAULT_EMOTION_STATE.mood,
    valence: clamp(state.valence, 0, 10),
    energy: clamp(state.energy, 0, 10),
    updatedAt: state.updatedAt,
    trigger: state.trigger?.trim() || undefined
  };
}

function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.min(maximum, Math.max(minimum, value));
}
