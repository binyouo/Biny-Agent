import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

/**
 * 消息操作菜单的开合与 fixed 定位：菜单通过 portal 挂到 document.body（脱离消息列表文档流，
 * 不会被滚动容器裁剪），打开时按锚点按钮的视口位置算坐标，下方放不下就向上弹；
 * 点击锚点/菜单以外、Esc、滚动或缩放窗口时收起。portal 不在组件 DOM 树内，
 * 外部点击判断必须显式比对锚点和菜单两个 ref。
 */
export function useAnchoredMenu({ width, estimatedHeight, align = "start" }: { width: number; estimatedHeight: number; align?: "start" | "end" }): {
  open: boolean;
  position: { direction: "up" | "down"; style: CSSProperties } | undefined;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  menuRef: React.RefObject<HTMLDivElement | null>;
  toggle(): void;
  close(): void;
} {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ direction: "up" | "down"; style: CSSProperties }>();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = useCallback((): void => setOpen(false), []);

  const toggle = useCallback((): void => {
    if (open) {
      setOpen(false);
      return;
    }
    const anchor = anchorRef.current?.getBoundingClientRect();
    if (!anchor) {
      setOpen(true);
      return;
    }
    const gap = 6;
    const spaceBelow = window.innerHeight - anchor.bottom - gap;
    const direction = spaceBelow >= estimatedHeight || spaceBelow >= anchor.top - gap ? "down" : "up";
    const menuWidth = Math.min(width, window.innerWidth - 16);
    const left = Math.max(8, Math.min(align === "end" ? anchor.right - menuWidth : anchor.left, window.innerWidth - menuWidth - 8));
    const maxHeight = Math.max(0, (direction === "down" ? spaceBelow : anchor.top - gap) - 8);
    const style: CSSProperties = { left, width: menuWidth, maxHeight, transformOrigin: `${align === "end" ? "right" : "left"} ${direction === "down" ? "top" : "bottom"}` };
    setPosition(direction === "down"
      ? { direction, style: { ...style, top: anchor.bottom + gap } }
      : { direction, style: { ...style, bottom: window.innerHeight - anchor.top + gap } });
    setOpen(true);
  }, [open, estimatedHeight, width, align]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (anchorRef.current?.contains(target) || menuRef.current?.contains(target) || (target instanceof Element && target.closest(".message-context-submenu"))) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(false);
    };
    const dismiss = (event: Event): void => {
      const target = event.target;
      // 菜单自身滚动或工具日志自动滚动不应把正在操作的消息菜单强行关掉。
      if (target instanceof Node && (menuRef.current?.contains(target) || (target instanceof Element && target.closest(".message-context-submenu, .tool-output-surface, .chat-activity")))) {
        return;
      }
      setOpen(false);
    };
    const dismissOnResize = (): void => setOpen(false);
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismissOnResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismissOnResize);
    };
  }, [open]);

  return { open, position, anchorRef, menuRef, toggle, close };
}
