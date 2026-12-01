import type { Dock, NativeImage } from "electron";

export function animateDockStartup(dock: Pick<Dock, "setIcon">, frames: { open: NativeImage; closed: NativeImage }, reducedMotion: () => boolean): () => void {
  dock.setIcon(frames.open);
  let finished = reducedMotion();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (closed) dock.setIcon(frames.open);
  };
  const blink = (): void => {
    if (finished) return;
    if (reducedMotion()) { finish(); return; }
    closed = !closed;
    dock.setIcon(closed ? frames.closed : frames.open);
    timer = setTimeout(blink, closed ? 130 : 1_600);
    timer.unref();
  };
  if (!finished) {
    timer = setTimeout(blink, 450);
    timer.unref();
  }
  return finish;
}
