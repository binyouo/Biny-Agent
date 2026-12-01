let finishActive: (() => void) | undefined;

export function speechSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function speak(text: string, onDone: () => void): () => void {
  stop();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = /[一-鿿]/.test(text) ? "zh-CN" : "en-US";
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    if (finishActive === finish) finishActive = undefined;
    onDone();
  };
  utterance.onend = finish;
  utterance.onerror = finish;
  finishActive = finish;
  window.speechSynthesis.speak(utterance);
  return () => {
    if (finishActive === finish) stop();
  };
}

function stop(): void {
  const finish = finishActive;
  finishActive = undefined;
  window.speechSynthesis.cancel();
  finish?.();
}
