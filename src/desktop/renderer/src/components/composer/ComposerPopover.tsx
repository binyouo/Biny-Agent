import { autoUpdate } from "@floating-ui/dom";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CSSProperties, PointerEventHandler, ReactNode, RefObject } from "react";
import type { PresencePhase } from "../../useClosingPresence.js";

interface ComposerPopoverProps {
  anchorRef: RefObject<HTMLElement | null>;
  align?: "start" | "end";
  children: ReactNode;
  className: string;
  onPointerEnter?: PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: PointerEventHandler<HTMLDivElement>;
  phase: PresencePhase;
}

interface PopoverPosition {
  left: number;
  origin: "bottom-left" | "bottom-right" | "top-left" | "top-right";
  top: number;
}

export function ComposerPopover({
  anchorRef,
  align = "start",
  children,
  className,
  onPointerEnter,
  onPointerLeave,
  phase
}: ComposerPopoverProps): React.JSX.Element | null {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<PopoverPosition>();
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    setPortalTarget(anchorRef.current?.closest("dialog") ?? document.body);
  }, [anchorRef]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const surface = surfaceRef.current;
    if (!anchor || !surface) return;

    const measurePosition = (): void => {
      const anchorRect = anchor.getBoundingClientRect();
      const surfaceRect = surface.getBoundingClientRect();
      const gap = 8;
      const viewportPadding = 8;
      const width = surface.offsetWidth || surfaceRect.width;
      const height = surface.offsetHeight || surfaceRect.height;
      const roomAbove = anchorRect.top - gap;
      const roomBelow = window.innerHeight - anchorRect.bottom - gap;
      const placeAbove = roomAbove >= height || roomAbove >= roomBelow;
      const preferredLeft = align === "end" ? anchorRect.right - width : anchorRect.left;
      const left = clamp(preferredLeft, viewportPadding, Math.max(viewportPadding, window.innerWidth - width - viewportPadding));
      const preferredTop = placeAbove ? anchorRect.top - height - gap : anchorRect.bottom + gap;
      const top = clamp(preferredTop, viewportPadding, Math.max(viewportPadding, window.innerHeight - height - viewportPadding));
      const origin = `${placeAbove ? "bottom" : "top"}-${align === "end" ? "right" : "left"}` as PopoverPosition["origin"];
      setPosition((current) => current?.left === left && current.top === top && current.origin === origin
        ? current
        : { left, origin, top });
    };
    return autoUpdate(anchor, surface, measurePosition, {
      ancestorResize: true,
      ancestorScroll: true,
      elementResize: true,
      layoutShift: true
    });
  }, [align, anchorRef, portalTarget]);

  if (typeof document === "undefined") return null;

  const style: CSSProperties = {
    bottom: "auto",
    left: position?.left ?? -10000,
    maxHeight: "calc(100vh - 16px)",
    maxWidth: "calc(100vw - 16px)",
    position: "fixed",
    right: "auto",
    top: position?.top ?? -10000,
    visibility: position ? "visible" : "hidden",
    zIndex: 160
  };

  return createPortal(
    <div
      className={className}
      data-origin={position?.origin ?? (align === "end" ? "bottom-right" : "bottom-left")}
      data-popover-phase={phase}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      ref={surfaceRef}
      style={style}
    >
      {children}
    </div>,
    portalTarget ?? document.body
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
