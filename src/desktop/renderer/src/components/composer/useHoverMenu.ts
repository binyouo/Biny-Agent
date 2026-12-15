/**
 * 菜单的悬停开合：触发器与面板挂同一组处理，鼠标停在触发器上即展开，移进面板保持打开，
 * 离开两者后稍作延迟再收起，留出跨过两者间隙的时间。只响应鼠标，触控与笔仍靠点击打开。
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

const HOVER_OPEN_DELAY_MS = 80;
const HOVER_CLOSE_DELAY_MS = 180;

export interface HoverMenuHandlers {
  onPointerEnter(event: ReactPointerEvent<HTMLElement>): void;
  onPointerLeave(event: ReactPointerEvent<HTMLElement>): void;
}

/** 后到的指针事件取消先前的计时；`enabled` 为 false 时只放行关闭，禁用期间不会被悬停重新打开。 */
export function useHoverMenu(setOpen: (open: boolean) => void, enabled: boolean): HoverMenuHandlers {
  const timerRef = useRef<number>(undefined);
  const setOpenRef = useRef(setOpen);
  useLayoutEffect(() => { setOpenRef.current = setOpen; });
  useEffect(() => () => window.clearTimeout(timerRef.current), []);
  const schedule = (open: boolean, delay: number): void => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setOpenRef.current(open), delay);
  };
  return {
    onPointerEnter(event) {
      if (event.pointerType !== "mouse") return;
      if (enabled) schedule(true, HOVER_OPEN_DELAY_MS);
      else window.clearTimeout(timerRef.current);
    },
    onPointerLeave(event) {
      if (event.pointerType === "mouse") schedule(false, HOVER_CLOSE_DELAY_MS);
    }
  };
}
