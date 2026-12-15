/**
 * 推理强度选择：与模型面板分开的独立一列档位。
 *
 * 触发器和面板挂同一组 useHoverMenu 处理，悬停即展开、离开两者后收起。
 * 悬停展开不抢输入框焦点；点击或键盘打开时焦点落到当前档位，方向键在档位间移动。
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import type { ThinkingSelection } from "../../../../../llm/modelThinking.js";
import { useDropdownPresence } from "../../useDropdownPresence.js";
import { Icon } from "../Icon.js";
import { ComposerPopover } from "./ComposerPopover.js";
import { thinkingLabel } from "./composerLabels.js";
import type { HoverMenuHandlers } from "./useHoverMenu.js";

const OPTION_SELECTOR = '[role="menuitemradio"]';

export function ThinkingPickerMenu({
  anchorRef,
  current,
  focusOnOpen,
  hover,
  levels,
  onClose,
  onSelect,
  open
}: {
  anchorRef: RefObject<HTMLElement | null>;
  current?: ThinkingSelection;
  /** 点击或键盘打开时为 true；悬停展开保持输入框焦点。 */
  focusOnOpen: boolean;
  hover: HoverMenuHandlers;
  levels: ThinkingSelection[];
  onClose(): void;
  onSelect(level: ThinkingSelection): void;
  open: boolean;
}): React.JSX.Element | null {
  const presence = useDropdownPresence(open);
  const listRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => { onCloseRef.current = onClose; });

  useEffect(() => {
    if (!open) return;
    const insideMenu = (target: EventTarget | null): boolean => target instanceof Node
      && Boolean(anchorRef.current?.contains(target) || listRef.current?.parentElement?.contains(target));
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      if (!insideMenu(event.target)) onCloseRef.current();
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      // 焦点在档位上时退回触发按钮，避免关闭后焦点掉到 body。
      if (listRef.current?.contains(document.activeElement)) anchorRef.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
      onCloseRef.current();
    };
    window.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      window.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [anchorRef, open]);

  useEffect(() => {
    if (!open || !focusOnOpen || presence.phase !== "open") return;
    const options = [...(listRef.current?.querySelectorAll<HTMLElement>(OPTION_SELECTOR) ?? [])];
    (options.find((option) => option.getAttribute("aria-checked") === "true") ?? options[0])?.focus({ preventScroll: true });
  }, [focusOnOpen, open, presence.phase]);

  if (!presence.present) return null;
  return (
    <ComposerPopover
      anchorRef={anchorRef}
      className={`t-dropdown composer-popover thinking-picker-panel ${presenceClass(presence.phase)}`}
      onPointerEnter={hover.onPointerEnter}
      onPointerLeave={hover.onPointerLeave}
      phase={presence.phase}
    >
      <div className="thinking-picker-heading">推理强度</div>
      <div aria-label="选择推理强度" className="thinking-picker-options" inert={!open} onKeyDown={moveFocus} ref={listRef} role="menu">
        {levels.map((level) => (
          <button
            aria-checked={level === current}
            className={`thinking-picker-option${level === current ? " is-selected" : ""}`}
            key={level}
            onClick={() => { if (open) onSelect(level); }}
            role="menuitemradio"
            type="button"
          >
            <span>{thinkingLabel(level)}</span>
            <span className="thinking-picker-option-check">{level === current ? <Icon name="check" size={14} /> : null}</span>
          </button>
        ))}
      </div>
    </ComposerPopover>
  );
}

function moveFocus(event: ReactKeyboardEvent<HTMLElement>): void {
  if (event.nativeEvent.isComposing || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(OPTION_SELECTOR)];
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : event.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
  items[next]?.focus();
}

function presenceClass(phase: "closed" | "opening" | "open" | "closing"): string {
  if (phase === "open") return "is-open";
  if (phase === "closing") return "is-closing";
  return "";
}
