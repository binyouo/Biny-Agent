/**
 * 聚焦的数字框随滚轮按 step 增减，并限制在 min/max 内。
 *
 * 只给当前聚焦的数字框挂非 passive 的 wheel 监听：未聚焦时滚轮照常滚动页面，
 * 也不会在整个文档上挂阻塞滚动的监听。
 */
export function installNumberInputWheel(root: Document): () => void {
  const view = root.defaultView;
  if (!view) return () => undefined;
  const { HTMLInputElement, Event } = view;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

  const onWheel = (event: WheelEvent): void => {
    const input = event.currentTarget as HTMLInputElement;
    if (input.disabled || input.readOnly || event.deltaY === 0 || root.activeElement !== input) return;
    event.preventDefault();
    const step = Number.parseFloat(input.step) > 0 ? Number.parseFloat(input.step) : 1;
    const min = input.min === "" ? -Infinity : Number.parseFloat(input.min);
    const max = input.max === "" ? Infinity : Number.parseFloat(input.max);
    const current = Number.parseFloat(input.value) || 0;
    // 按 step 的小数位取整，避免 0.1 + 0.2 这类浮点误差出现在输入框里。
    const decimals = String(step).split(".")[1]?.length ?? 0;
    const next = Number(Math.min(max, Math.max(min, current + (event.deltaY < 0 ? step : -step))).toFixed(decimals));
    if (String(next) === input.value) return;
    // 经原型上的 setter 写值，React 受控输入才能在随后的 input 事件里识别出变化并触发 onChange。
    setValue.call(input, String(next));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const numberInput = (target: EventTarget | null): HTMLInputElement | undefined =>
    target instanceof HTMLInputElement && target.type === "number" ? target : undefined;
  const onFocusIn = (event: FocusEvent): void => { numberInput(event.target)?.addEventListener("wheel", onWheel, { passive: false }); };
  const onFocusOut = (event: FocusEvent): void => { numberInput(event.target)?.removeEventListener("wheel", onWheel); };

  root.addEventListener("focusin", onFocusIn);
  root.addEventListener("focusout", onFocusOut);
  numberInput(root.activeElement)?.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    root.removeEventListener("focusin", onFocusIn);
    root.removeEventListener("focusout", onFocusOut);
    numberInput(root.activeElement)?.removeEventListener("wheel", onWheel);
  };
}
