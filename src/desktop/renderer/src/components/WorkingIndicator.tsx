import { useSyncExternalStore } from "react";

const SPINNER_FRAMES = ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"];
const FRAME_MS = 80;

let frame = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  if (!timer) {
    timer = setInterval(() => {
      frame = (frame + 1) % SPINNER_FRAMES.length;
      listeners.forEach((listener) => listener());
    }, FRAME_MS);
  }
  return () => {
    listeners.delete(onChange);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = undefined;
      frame = 0;
    }
  };
}

function getSnapshot(): string {
  return SPINNER_FRAMES[frame]!;
}

export function WorkingIndicator({ waiting = false }: { waiting?: boolean }): React.JSX.Element {
  const glyph = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return (
    <span
      aria-label={waiting ? "等待确认" : "运行中"}
      role="img"
      className={`biny-working-indicator${waiting ? " is-waiting" : ""}`}
    >
      {glyph}
    </span>
  );
}
