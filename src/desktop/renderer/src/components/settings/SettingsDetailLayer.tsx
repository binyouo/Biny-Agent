import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { SettingsDetailHostContext } from "./SettingsDetailHostContext.js";

const detailLayerStack: symbol[] = [];

export function SettingsDetailLayer({ busy = false, children, dirty = false, onClose }: {
  busy?: boolean;
  children: React.ReactNode;
  dirty?: boolean;
  onClose(): void;
}): React.ReactPortal | null {
  const host = useContext(SettingsDetailHostContext);
  const backdropRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  const dirtyRef = useRef(dirty);
  const layerIdRef = useRef(Symbol("settings-detail-layer"));

  useEffect(() => {
    onCloseRef.current = onClose;
    busyRef.current = busy;
    dirtyRef.current = dirty;
  }, [busy, dirty, onClose]);

  useLayoutEffect(() => {
    if (!host) return;
    const layerId = layerIdRef.current;
    detailLayerStack.push(layerId);
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const controls = detailControls(backdropRef.current);
    const focusTarget = controls.find(element => element.matches("[data-settings-detail-autofocus], [data-model-dialog-autofocus]"))
      ?? controls.find(element => element.matches("input:not([type='checkbox']):not([type='radio']):not([type='button']):not([type='submit']), textarea, select"))
      ?? controls[0]
      ?? backdropRef.current;
    focusTarget?.focus({ preventScroll: true });

    const handleLayerKeys = (event: KeyboardEvent): void => {
      if (detailLayerStack.at(-1) !== layerId) return;
      if (event.isComposing || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (!busyRef.current) onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = detailControls(backdropRef.current);
      if (!focusable.length) { event.preventDefault(); backdropRef.current?.focus(); return; }
      const current = focusable.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey
        ? current <= 0 ? focusable.length - 1 : current - 1
        : current < 0 || current === focusable.length - 1 ? 0 : current + 1;
      event.preventDefault();
      focusable[next]?.focus();
    };
    document.addEventListener("keydown", handleLayerKeys, true);
    return () => {
      document.removeEventListener("keydown", handleLayerKeys, true);
      const stackIndex = detailLayerStack.lastIndexOf(layerId);
      if (stackIndex >= 0) detailLayerStack.splice(stackIndex, 1);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [host]);

  return host ? createPortal(
    <div
      className="model-dialog-backdrop settings-detail-layer"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !busyRef.current && !dirtyRef.current) onCloseRef.current(); }}
      ref={backdropRef}
      tabIndex={-1}
    >
      {children}
    </div>,
    host
  ) : null;
}

function detailControls(root: HTMLElement | null): HTMLElement[] {
  return [...(root?.querySelectorAll<HTMLElement>(
    "button, input:not([type='hidden']), textarea, select, a[href], summary, [tabindex]"
  ) ?? [])].filter(element => {
    if (element.matches(":disabled, [tabindex='-1'], [aria-disabled='true']") || element.closest("[hidden], [inert], [aria-hidden='true']")) return false;
    for (let ancestor: HTMLElement | null = element; ancestor && ancestor !== root; ancestor = ancestor.parentElement) {
      const style = element.ownerDocument.defaultView?.getComputedStyle(ancestor);
      if (style?.display === "none" || style?.visibility === "hidden") return false;
      if (ancestor.matches("details:not([open])") && !ancestor.querySelector("summary")?.contains(element)) return false;
    }
    return true;
  });
}
