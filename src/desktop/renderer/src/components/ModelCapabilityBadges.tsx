/**
 * 模型能力徽标：聊天模型面板、设置模型选择与服务商模型列表共用同一套顺序、图标和说明。
 *
 * 固定顺序为图片输入 → 工具调用 → 推理 → 上下文容量；缺失的能力不占位。悬停任一徽标
 * 显示名称与含义，读屏从 aria-label 获得同样信息。
 *
 * 说明浮层是每个文档一份的委托实现：徽标只是带 data 属性的 span，不在每行挂 Tooltip
 * 组件或监听器。服务商目录可能一次渲染上千个模型，逐个挂载会让监听器数量和挂载耗时
 * 随行数线性增长。
 */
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

/** 上下文容量缩写：百万位取 M、其余取 K。 */
function contextWindowLabel(contextWindow: number): string {
  return contextWindow >= 1e6 ? `${Math.round(contextWindow / 1e6)}M` : `${Math.round(contextWindow / 1e3)}K`;
}

interface TipState {
  element?: HTMLDivElement;
  target?: Element;
  timer?: number;
}

const tipStates = new WeakMap<Document, TipState>();

/** 每个文档只安装一次委托监听：指针进入徽标后延迟显示，离开、滚动或按下即隐藏。 */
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
  document.addEventListener("scroll", hide, true);
}

function show(document: Document, state: TipState, target: Element): void {
  const element = state.element ?? document.createElement("div");
  state.element = element;
  element.className = "model-capability-tooltip";
  element.setAttribute("aria-hidden", "true");
  element.textContent = target.getAttribute("data-capability-tip");
  element.style.visibility = "hidden";
  // 设置页在模态 <dialog> 的顶层里，挂到 body 会被盖住；跟随最近的 dialog 挂载。
  (target.closest("dialog") ?? document.body).append(element);
  void computePosition(target, element, {
    strategy: "fixed",
    placement: "top",
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })]
  }).then(({ x, y }) => {
    if (state.target !== target) return;
    Object.assign(element.style, { left: `${x}px`, top: `${y}px`, visibility: "visible" });
  }, () => {
    // 量测失败只影响这条说明的显示：收起浮层，徽标的 aria-label 仍可用。
    if (state.target === target) element.remove();
  });
}
