/**
 * 运行中的状态文字每秒最多换一次：挂载后的第一次变化立即显示（初始的「思考中」占位不被拖住），
 * 之后距上次切换不满一秒的变化只保留最新一条、到期再显示，快速切换的阶段或工具名不会一闪而过。
 * key 相同时直接返回最新值。
 */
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
