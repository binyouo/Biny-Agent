import { computePosition, flip, offset, shift } from "@floating-ui/dom";
import { useLayoutEffect, useRef } from "react";
import { Icon } from "./Icon.js";
import type { ModelCapabilities } from "./modelCapabilities.js";

const TRAITS = [
  { key: "vision", icon: "eye", label: "图片输入", detail: "可以直接读取图片" },
  { key: "tools", icon: "wrench", label: "工具调用", detail: "可以调用工具与 MCP" },
  { key: "reasoning", icon: "brain-spark", label: "推理", detail: "支持深度思考，可在输入框选择推理强度" }
] as const;

const TIP_SELECTOR = "[data-capability-tip]";
const CAPABILITY_TIP_DELAY_MS = 150;

export function ModelCapabilityBadges({ capabilities }: { capabilities: ModelCapabilities }): React.JSX.Element | null {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const document = ref.current?.ownerDocument;
    if (document) installCapabilityTooltip(document);
  }, []);
  const traits = TRAITS.filter((trait) => capabilities[trait.key]);
  const context = capabilities.contextWindow;
  if (!traits.length && context === undefined) return null;
  return (
    <span className="model-capability-badges" ref={ref}>
      {traits.map((trait) => (
        <span aria-label={trait.label} className="model-capability-badge" data-capability={trait.key}
          data-capability-tip={`${trait.label} · ${trait.detail}`} key={trait.key} role="img">
          <Icon name={trait.icon} size={12} />
        </span>
      ))}
      {context !== undefined ? (
        <span aria-label={`上下文窗口 ${contextWindowLabel(context)}`} className="model-capability-context"
          data-capability-tip={`上下文窗口 · ${context.toLocaleString("zh-CN")} token`}>{contextWindowLabel(context)}</span>
      ) : null}
    </span>
  );
}

function contextWindowLabel(contextWindow: number): string {
  return contextWindow >= 1e6 ? `${Math.round(contextWindow / 1e6)}M` : `${Math.round(contextWindow / 1e3)}K`;
}

interface TipState {
  element?: HTMLDivElement;
  target?: Element;
  timer?: number;
}

const tipStates = new WeakMap<Document, TipState>();

function installCapabilityTooltip(document: Document): void {
  if (tipStates.has(document)) return;
  const state: TipState = {};
  tipStates.set(document, state);
  const view = document.defaultView;
  if (!view) return;
  const hide = (): void => {
    if (state.timer !== undefined) view.clearTimeout(state.timer);
    state.timer = undefined;
    state.target = undefined;
    state.element?.remove();
  };
  document.addEventListener("pointerover", (event) => {
    const target = event.target instanceof view.Element ? event.target.closest(TIP_SELECTOR) : null;
    if (target === state.target) return;
    hide();
    if (!target) return;
    state.target = target;
    state.timer = view.setTimeout(() => {
      state.timer = undefined;
      if (state.target === target && target.isConnected) show(document, state, target);
    }, CAPABILITY_TIP_DELAY_MS);
  }, true);
  document.addEventListener("pointerout", (event) => {
    if (!state.target) return;
    const next = event.relatedTarget;
    if (next instanceof view.Node && state.target.contains(next)) return;
    hide();
  }, true);
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("scroll", hide, { capture: true, passive: true });
}

function show(document: Document, state: TipState, target: Element): void {
  const element = state.element ?? document.createElement("div");
  state.element = element;
  element.className = "model-capability-tooltip";
  element.setAttribute("aria-hidden", "true");
  element.textContent = target.getAttribute("data-capability-tip");
  element.style.visibility = "hidden";
  (target.closest("dialog") ?? document.body).append(element);
  void computePosition(target, element, {
    strategy: "fixed",
    placement: "top",
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })]
  }).then(({ x, y }) => {
    if (state.target !== target) return;
    Object.assign(element.style, { left: `${x}px`, top: `${y}px`, visibility: "visible" });
  }, () => {
    if (state.target === target) element.remove();
  });
}
