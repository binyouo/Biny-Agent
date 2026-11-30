import { useEffect, useRef, useState } from "react";

export const STEADY_STATUS_INTERVAL_MS = 1000;

export function useSteadyValue<T>(value: T, key: string): T {
  const [shown, setShown] = useState({ key, value });
  const changedAtRef = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    if (key === shown.key) return;
    const show = (): void => { changedAtRef.current = Date.now(); setShown({ key, value }); };
    const wait = changedAtRef.current + STEADY_STATUS_INTERVAL_MS - Date.now();
    if (wait <= 0) { show(); return; }
    const timer = setTimeout(show, wait);
    return () => clearTimeout(timer);
  }, [key, shown.key, value]);
  return key === shown.key ? value : shown.value;
}
