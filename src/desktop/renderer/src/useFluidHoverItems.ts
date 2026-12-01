import { useEffect, useRef, type RefObject } from "react";
import { useFluidHover, type UseFluidHoverOptions, type UseFluidHoverReturn } from "./useFluidHover.js";

export function useFluidHoverItems<T extends HTMLElement>(
  containerRef: RefObject<T | null>,
  itemSelector: string,
  options: UseFluidHoverOptions = {}
): UseFluidHoverReturn {
  const hover = useFluidHover(containerRef, {
    ...options,
    isItemDisabled:
      options.isItemDisabled ??
      ((element) =>
        element.getAttribute("aria-disabled") === "true" ||
        (element instanceof HTMLButtonElement && element.disabled))
  });
  const { registerItem } = hover;
  const registeredRef = useRef<HTMLElement[]>([]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const sync = (): void => {
      const items = [...container.querySelectorAll<HTMLElement>(itemSelector)];
      const previous = registeredRef.current;
      for (let index = 0; index < Math.max(previous.length, items.length); index++) {
        if (previous[index] !== items[index]) registerItem(index, items[index] ?? null);
      }
      registeredRef.current = items;
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      for (let index = 0; index < registeredRef.current.length; index++) registerItem(index, null);
      registeredRef.current = [];
    };
  }, [containerRef, itemSelector, registerItem]);

  return hover;
}
