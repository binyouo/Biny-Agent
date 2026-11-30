/**
 * Composer 的模型与推理强度选择器。
 *
 * 单个面板：顶部搜索，中间按服务商分组的模型列表（内部滚动），底部推理强度分段。
 * 打开即可选择，不再经过一级入口；面板贴着触发器定位，列表长度变化只影响内部滚动。
 * 列表顺序沿用配置顺序，不随选择变化；行内依次是名称、能力徽标（与设置页共用）和选中勾，
 * 徽标逐个悬停说明含义，名称悬停显示服务商、模型 ID 与显示名。
 * 悬停只用 CSS，不做逐帧量测的跟随高亮，避免指针移动时整块面板重渲染。
 */
import { autoUpdate } from "@floating-ui/dom";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CSSProperties, RefObject } from "react";
import type { ModelChoice } from "../../../../../llm/ModelManager.js";
import type { ThinkingSelection } from "../../../../../llm/modelThinking.js";
import { catalogForConnection } from "../../providerCatalog.js";
import { providerTypeLabel } from "../../../../../ai/providerAccess.js";
import { modelFamilyIconId, resolveProviderIconId } from "../../providerIconIds.js";
import { useDropdownPresence } from "../../useDropdownPresence.js";
import { Icon } from "../Icon.js";
import { ModelCapabilityBadges } from "../ModelCapabilityBadges.js";
import { modelChoiceCapabilities } from "../modelCapabilities.js";
import { ProviderBrandGlyph } from "../ProviderBrandGlyph.js";
import { ProviderBrandIcon } from "../ProviderBrandIcon.js";
import { thinkingLabel } from "./composerLabels.js";

interface ModelGroup {
  key: string;
  label: string;
  providerAlias: string;
  /** 服务商目录给出的品牌图标；自定义连接回退到 iconTone 字母标。 */
  iconId?: string;
  iconTone: string;
  /** 连接 baseUrl 的 host，展示在组头右侧帮助区分同服务商的不同端点。 */
  host?: string;
  /** 分组内混有多个模型家族（中转、聚合服务）时，每行单独标出模型品牌。 */
  mixedFamilies: boolean;
  models: ModelChoice[];
}

interface PanelPosition {
  left: number;
  top: number;
  origin: "bottom-left" | "top-left";
}

const VIEWPORT_PADDING = 8;
const ANCHOR_GAP = 8;
const OPTION_SELECTOR = '[role="menuitemradio"]';

export function ModelPickerMenu({
  anchorRef,
  currentAlias,
  currentThinking,
  models,
  onClose,
  onOpenModelSettings,
  onSelectModel,
  onSelectThinking,
  open,
  thinkingLevels,
  unsetLabel
}: {
  anchorRef: RefObject<HTMLElement | null>;
  currentAlias?: string;
  currentThinking?: ThinkingSelection;
  models: ModelChoice[];
  onClose(): void;
  onOpenModelSettings?(): void;
  onSelectModel(alias: string): void;
  onSelectThinking(thinking: ThinkingSelection): void;
  open: boolean;
  thinkingLevels: ThinkingSelection[];
  unsetLabel?: string;
}): React.JSX.Element | null {
  const presence = useDropdownPresence(open);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState<PanelPosition>();
  const [query, setQuery] = useState("");
  const surfaceRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const thinkingId = useId();
  const groups = useMemo(() => groupModels(models), [models]);
  const filteredGroups = useMemo(() => filterModelGroups(groups, query), [groups, query]);
  const duplicateLabels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const group of groups) counts.set(group.label, (counts.get(group.label) ?? 0) + 1);
    return new Set([...counts].filter(([, count]) => count > 1).map(([label]) => label));
  }, [groups]);
  const positioned = Boolean(position);

  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    setPortalTarget(anchorRef.current?.closest("dialog") ?? document.body);
  }, [anchorRef]);

  useLayoutEffect(() => {
    if (!open) return;
    // 每次打开都从完整列表开始；在绘制前清空旧坐标，避免先闪到上次的位置。
    setQuery("");
    setPosition(undefined);
  }, [open]);

  useEffect(() => {
    if (!open || !positioned) return;
    const trigger = anchorRef.current;
    const surface = surfaceRef.current;
    const selected = listRef.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    selected?.scrollIntoView?.({ block: "nearest" });
    searchRef.current?.focus({ preventScroll: true });
    return () => {
      if (trigger?.isConnected && (surface?.contains(document.activeElement) || document.activeElement === document.body)) {
        // anchorRef 常指向外层非聚焦 div 容器；退回其内部的触发按钮避免焦点掉回 body。
        const focusTarget = trigger.matches("button, [tabindex]") ? trigger : trigger.querySelector<HTMLElement>("button, [tabindex]");
        (focusTarget ?? trigger).focus({ preventScroll: true });
      }
    };
  }, [anchorRef, open, positioned]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (anchorRef.current?.contains(target) || surfaceRef.current?.contains(target)) return;
      onClose();
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      window.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [anchorRef, onClose, open]);

  useLayoutEffect(() => {
    if (!presence.present) {
      setPosition(undefined);
      return;
    }
    const measurePosition = (): void => {
      const anchor = anchorRef.current;
      const surface = surfaceRef.current;
      if (!anchor || !surface) return;
      const anchorRect = anchor.getBoundingClientRect();
      // 首帧还没完成布局时用 CSS 的稳定尺寸做参照；定位完成前面板保持隐藏。
      const width = surface.offsetWidth || 340;
      const height = surface.offsetHeight || 320;
      const roomAbove = anchorRect.top - ANCHOR_GAP;
      const roomBelow = window.innerHeight - anchorRect.bottom - ANCHOR_GAP;
      const placeAbove = roomAbove >= height || roomAbove >= roomBelow;
      const maxLeft = Math.max(VIEWPORT_PADDING, window.innerWidth - width - VIEWPORT_PADDING);
      const maxTop = Math.max(VIEWPORT_PADDING, window.innerHeight - height - VIEWPORT_PADDING);
      const next: PanelPosition = {
        left: clamp(anchorRect.left, VIEWPORT_PADDING, maxLeft),
        origin: placeAbove ? "bottom-left" : "top-left",
        top: clamp(placeAbove ? anchorRect.top - height - ANCHOR_GAP : anchorRect.bottom + ANCHOR_GAP, VIEWPORT_PADDING, maxTop)
      };
      setPosition((current) => current?.left === next.left && current.origin === next.origin && current.top === next.top ? current : next);
    };
    const anchor = anchorRef.current;
    const surface = surfaceRef.current;
    if (!anchor || !surface) return;
    // 队列、附件和状态区的高度变化只会移动按钮，layoutShift 让面板持续跟随锚点。
    return autoUpdate(anchor, surface, measurePosition, {
      ancestorResize: true,
      ancestorScroll: true,
      elementResize: true,
      layoutShift: true
    });
  }, [anchorRef, open, portalTarget, presence.present]);

  if (typeof document === "undefined" || !presence.present) return null;

  // 面板沿用 .composer-popover 的外观，但那条规则带 absolute 时代的 bottom；fixed 定位必须显式
  // 清掉 bottom/right，否则 top 与 bottom 同时生效会把面板高度压成 0，看起来就是点了打不开。
  const style: CSSProperties = {
    bottom: "auto",
    left: position?.left,
    position: "fixed",
    right: "auto",
    top: position?.top,
    visibility: position ? "visible" : "hidden",
    zIndex: 160
  };
  const select = (alias: string): void => { if (open) onSelectModel(alias); };

  return createPortal(
    <div
      aria-label="模型与推理强度"
      className={`composer-popover t-dropdown model-picker-panel ${presenceClass(presence.phase)}`}
      data-origin={position?.origin ?? "bottom-left"}
      data-popover-phase={presence.phase}
      inert={!open}
      onKeyDown={(event) => { if (!event.nativeEvent.isComposing) moveFocus(event, listRef.current, searchRef.current); }}
      ref={surfaceRef}
      role="dialog"
      style={style}
    >
      <label className="model-picker-search">
        <Icon name="search" size={14} />
        <input
          aria-label="搜索模型"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            const options = [...(listRef.current?.querySelectorAll<HTMLButtonElement>(OPTION_SELECTOR) ?? [])];
            const candidate = query.trim() ? options.find((option) => !option.classList.contains("is-unset"))
              : options.find((option) => option.getAttribute("aria-checked") === "true") ?? options[0];
            candidate?.click();
          }}
          placeholder="搜索模型或服务商"
          ref={searchRef}
          type="search"
          value={query}
        />
      </label>
      {/* 选项单独一层：滚动只发生在这里。 */}
      <div aria-label="选择模型" className="model-picker-options" ref={listRef} role="menu">
        {unsetLabel ? (
          <button
            aria-checked={currentAlias === undefined}
            className={`model-picker-option is-unset${currentAlias === undefined ? " is-selected" : ""}`}
            onClick={() => select("")}
            role="menuitemradio"
            type="button"
          >
            <span className="model-picker-option-label"><strong>{unsetLabel}</strong></span>
            <span className="model-picker-option-check">{currentAlias === undefined ? <Icon name="check" size={14} /> : null}</span>
          </button>
        ) : null}
        {filteredGroups.map((group) => (
          <div className="model-picker-group" key={group.key} role="group" aria-label={group.label}>
            <div className="model-picker-group-heading">
              <span className="model-picker-group-brand">
                <ProviderBrandIcon className="provider-logo" fallback={<ProviderBrandGlyph type={group.iconTone} />} iconId={group.iconId} />
                <span>{group.label}</span>
              </span>
              <small>{duplicateLabels.has(group.label) ? group.providerAlias : group.host}</small>
            </div>
            {group.models.map((model) => {
              const selected = model.alias === currentAlias;
              return (
                <button
                  aria-checked={selected}
                  className={`model-picker-option${selected ? " is-selected" : ""}`}
                  key={model.alias}
                  onClick={() => select(model.alias)}
                  role="menuitemradio"
                  type="button"
                >
                  {group.mixedFamilies ? <ModelFamilyMark model={model.model} /> : null}
                  <span className="model-picker-option-label" title={modelOptionTitle(group.label, model)}><strong>{model.model}</strong></span>
                  <ModelCapabilityBadges capabilities={modelChoiceCapabilities(model)} />
                  <span className="model-picker-option-check">{selected ? <Icon name="check" size={14} /> : null}</span>
                </button>
              );
            })}
          </div>
        ))}
        {!filteredGroups.length ? (
          <div className="model-picker-empty">
            <span>{groups.length ? "没有匹配的模型" : "没有可用模型"}</span>
            {!groups.length && onOpenModelSettings ? (
              <button
                className="model-picker-settings-link"
                onClick={() => { onClose(); onOpenModelSettings(); }}
                type="button"
              >前往配置模型供应商…</button>
            ) : null}
          </div>
        ) : null}
      </div>
      {thinkingLevels.length ? (
        <div className="model-picker-thinking">
          <span id={thinkingId}>推理强度</span>
          <div aria-label="选择推理强度" className="model-picker-thinking-options" role="menu">
            {thinkingLevels.map((level) => (
              <button
                aria-checked={level === currentThinking}
                className={level === currentThinking ? "is-selected" : undefined}
                key={level}
                onClick={() => { if (open) onSelectThinking(level); }}
                role="menuitemradio"
                type="button"
              >
                {thinkingLabel(level)}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>,
    portalTarget ?? document.body
  );
}

/**
 * 面板内方向键：上下在搜索框与模型选项之间移动，左右在推理强度档位之间移动。
 * Tab 保持浏览器默认顺序。
 */
function moveFocus(event: React.KeyboardEvent<HTMLElement>, list: HTMLElement | null, search: HTMLInputElement | null): void {
  const active = document.activeElement as HTMLElement | null;
  const thinking = active?.closest(".model-picker-thinking-options");
  if (thinking && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    const items = [...thinking.querySelectorAll<HTMLElement>(OPTION_SELECTOR)];
    const current = items.indexOf(active!);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : event.key === "ArrowRight" ? (current + 1) % items.length : (current - 1 + items.length) % items.length;
    event.preventDefault();
    items[next]?.focus();
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(event.key) && !(active !== search && ["Home", "End"].includes(event.key))) return;
  const items = [...(list?.querySelectorAll<HTMLElement>(`${OPTION_SELECTOR}:not(:disabled)`) ?? [])];
  if (thinking) {
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      (items.at(-1) ?? search)?.focus();
      items.at(-1)?.scrollIntoView?.({ block: "nearest" });
    }
    return;
  }
  if (!items.length) return;
  event.preventDefault();
  event.stopPropagation();
  const current = items.indexOf(active!);
  if (event.key === "Home") items[0]?.focus();
  else if (event.key === "End") items[items.length - 1]?.focus();
  else if (event.key === "ArrowDown") {
    if (current === items.length - 1) {
      const thinkingGroup = list?.parentElement?.querySelector<HTMLElement>(".model-picker-thinking-options");
      const targetThinking = thinkingGroup?.querySelector<HTMLElement>('[aria-checked="true"]')
        ?? thinkingGroup?.querySelector<HTMLElement>(OPTION_SELECTOR);
      if (targetThinking) { targetThinking.focus(); return; }
    }
    items[current < 0 ? 0 : Math.min(current + 1, items.length - 1)]?.focus();
  }
  else if (current <= 0) search?.focus();
  else items[current - 1]?.focus();
  items.find((item) => item === document.activeElement)?.scrollIntoView?.({ block: "nearest" });
}

/** 名称悬停：服务商、模型 ID 与不同于 ID 的显示名；能力由徽标各自说明。 */
function modelOptionTitle(provider: string, model: ModelChoice): string {
  return [provider, model.model, model.displayName !== model.model ? model.displayName : undefined].filter(Boolean).join(" · ");
}

/** 混合分组的行首品牌位：认不出家族时留空占位，保持模型名对齐。 */
function ModelFamilyMark({ model }: { model: string }): React.JSX.Element {
  const iconId = modelFamilyIconId(model);
  return <span aria-hidden="true" className="model-picker-option-brand">{iconId ? <ProviderBrandIcon className="provider-logo" iconId={iconId} /> : null}</span>;
}

function groupModels(models: ModelChoice[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const model of models) {
    if (model.showInPicker === false) continue;
    const catalog = catalogForConnection(
      { provider: model.provider, providerType: model.providerType },
      model.baseUrl
    );
    const key = `${model.providerType}:${model.provider}:${model.baseUrl ?? ""}`;
    const group = groups.get(key) ?? {
      key,
      label: catalog?.label ?? providerTypeLabel(model.providerType) ?? model.provider,
      providerAlias: model.provider,
      iconId: resolveProviderIconId(undefined, catalog?.id),
      iconTone: catalog?.iconTone ?? model.providerType,
      host: hostLabel(model.baseUrl ?? catalog?.baseUrl),
      mixedFamilies: false,
      models: []
    };
    group.models.push(model);
    groups.set(key, group);
  }
  // 品牌按模型家族补齐：自定义连接只有一个家族时，组头直接用该家族图标；
  // 混有多个家族时组头保留服务商标识，改由每行标出模型品牌。
  return [...groups.values()].map((group) => {
    const families = new Set(group.models.map((model) => modelFamilyIconId(model.model)));
    const [onlyFamily] = families;
    if (families.size > 1) return { ...group, mixedFamilies: true };
    return group.iconId === undefined && onlyFamily ? { ...group, iconId: onlyFamily } : group;
  });
}

/** baseUrl 只留 host（去协议与路径），区分同服务商的不同端点；无法解析时不展示。 */
function hostLabel(baseUrl: string | undefined): string | undefined {
  if (!baseUrl) return undefined;
  try {
    return new URL(baseUrl).host;
  } catch {
    return undefined;
  }
}

function filterModelGroups(groups: ModelGroup[], query: string): ModelGroup[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return groups;
  return groups.flatMap((group) => {
    const providerText = `${group.label} ${group.providerAlias}`.toLocaleLowerCase();
    if (providerText.includes(normalized)) return [group];
    const filteredModels = group.models.filter((model) => (
      `${model.displayName} ${model.alias} ${model.model}`.toLocaleLowerCase().includes(normalized)
    ));
    return filteredModels.length ? [{ ...group, models: filteredModels }] : [];
  });
}


function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function presenceClass(phase: "closed" | "opening" | "open" | "closing"): string {
  if (phase === "open") return "is-open";
  if (phase === "closing") return "is-closing";
  return "";
}
