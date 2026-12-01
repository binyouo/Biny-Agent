import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { privacyKinds } from "./privacyLabels.js";
import { PRIVACY_PREVIEW_PRESETS, previewPrivacyMask, type PrivacyPreviewToken } from "./privacyPreview.js";

interface PrivacyLensHeroProps {
  enabled: boolean;
  onToggle(enabled: boolean): void;
}

const clampSplit = (value: number): number => Math.min(95, Math.max(5, value));

function CurtainTokens({ tokens, maskedLayer }: { tokens: readonly PrivacyPreviewToken[]; maskedLayer: boolean }): React.JSX.Element {
  if (!tokens.length) {
    return <span className="privacy-lens-placeholder">输入含密钥、密码、手机号或邮箱的文本进行本地试测…</span>;
  }
  return <>
    {tokens.map((token, index) => {
      if (token.type === "text") return <span key={index}>{token.text}</span>;
      // 两层共用同一 inline-grid 槽位，占位符条铺满槽宽，拖动滑幕时零换行跳动、零留缝。
      return (
        <span key={index} className={`privacy-lens-slot ${maskedLayer ? "is-masked" : "is-original"}`} data-kind={token.kind}>
          <span className="privacy-lens-slot-ghost" aria-hidden="true">{maskedLayer ? token.original : token.masked}</span>
          <span
            className="privacy-lens-slot-visible"
            title={maskedLayer ? `${privacyKinds[token.kind] ?? token.kind} · 已遮蔽` : `${privacyKinds[token.kind] ?? token.kind} · 原文`}
          >
            {maskedLayer ? token.masked : token.original}
          </span>
        </span>
      );
    })}
  </>;
}

/**
 * 隐私脱敏主控台（方案 A）：精简总开关 + 视口内居中透视滑幕 + 本地规则试测。
 */
export function PrivacyLensHero({ enabled, onToggle }: PrivacyLensHeroProps): React.JSX.Element {
  const [presetId, setPresetId] = useState<string>(PRIVACY_PREVIEW_PRESETS[0]!.id);
  const [customMode, setCustomMode] = useState(false);
  const [customText, setCustomText] = useState("");
  const [split, setSplit] = useState<number>(() => (enabled ? 32 : 86));
  const [dragging, setDragging] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const prevEnabledRef = useRef(enabled);

  useEffect(() => {
    if (prevEnabledRef.current === enabled) return;
    prevEnabledRef.current = enabled;
    setSplit(enabled ? 30 : 86);
  }, [enabled]);

  const activePreset = PRIVACY_PREVIEW_PRESETS.find((preset) => preset.id === presetId) ?? PRIVACY_PREVIEW_PRESETS[0]!;
  const activeText = customMode ? customText : activePreset.text;
  const preview = useMemo(() => previewPrivacyMask(activeText), [activeText]);

  const updateSplitFromClientX = useCallback((clientX: number): void => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    setSplit(clampSplit(((clientX - rect.left) / rect.width) * 100));
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
    updateSplitFromClientX(event.clientX);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragging) return;
    updateSplitFromClientX(event.clientX);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragging) return;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const viewportStyle = { "--lens-split": `${split.toFixed(2)}%` } as CSSProperties;

  return (
    <section className={`privacy-hero${enabled ? " is-active" : ""}`}>
      <div className="privacy-hero-head">
        <div className="privacy-hero-copy">
          <div className="privacy-hero-title-row">
            <strong>发送前脱敏</strong>
            <span className={`privacy-status-dot${enabled ? " is-on" : ""}`}>
              {enabled ? "已开启" : "已关闭"}
            </span>
          </div>
          <p>发送前替换敏感内容，回复在本机还原。</p>
        </div>
        <input
          aria-checked={enabled}
          aria-label="发送前脱敏"
          checked={enabled}
          className="settings-switch"
          onChange={(event) => onToggle(event.target.checked)}
          role="switch"
          type="checkbox"
        />
      </div>

      <div className="privacy-lens-toolbar">
        <div className="privacy-lens-presets" role="group" aria-label="规则预览样例">
          {PRIVACY_PREVIEW_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={!customMode && presetId === preset.id ? "is-selected" : undefined}
              aria-pressed={!customMode && presetId === preset.id}
              onClick={() => { setCustomMode(false); setPresetId(preset.id); }}
            >
              {preset.label}
            </button>
          ))}
          <button
            type="button"
            className={customMode ? "is-selected" : undefined}
            aria-pressed={customMode}
            onClick={() => {
              const next = !customMode;
              setCustomMode(next);
              if (next && !customText) setCustomText(activePreset.text);
            }}
          >
            试测
          </button>
        </div>
        <span className="privacy-lens-hit-summary" aria-live="polite">
          {preview.hits.length > 0 ? `命中 ${preview.hits.length} 处` : "未命中"}
        </span>
      </div>

      <div className={`privacy-lens-stage${enabled ? " is-armed" : " is-off"}`}>
        <div className="privacy-lens-chrome" aria-hidden="true">
          <span className="privacy-lens-side is-left">原文</span>
          <span className="privacy-lens-side is-right">{enabled ? "已遮蔽" : "原样发送"}</span>
        </div>

        <div
          ref={viewportRef}
          className={`privacy-lens-viewport${dragging ? " is-dragging" : ""}`}
          style={viewportStyle}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          <pre className="privacy-lens-layer is-original" aria-hidden="true">
            <CurtainTokens tokens={preview.tokens} maskedLayer={false} />
          </pre>
          <pre className="privacy-lens-layer is-masked">
            <CurtainTokens tokens={preview.tokens} maskedLayer={true} />
          </pre>

          <div
            className="privacy-lens-divider"
            role="slider"
            tabIndex={0}
            aria-label="拖动对比脱敏前后效果"
            aria-valuemin={5}
            aria-valuemax={95}
            aria-valuenow={Math.round(split)}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") { event.preventDefault(); setSplit((value) => clampSplit(value - 6)); }
              else if (event.key === "ArrowRight") { event.preventDefault(); setSplit((value) => clampSplit(value + 6)); }
              else if (event.key === "Home") { event.preventDefault(); setSplit(5); }
              else if (event.key === "End") { event.preventDefault(); setSplit(95); }
            }}
          >
            <span className="privacy-lens-handle" aria-hidden="true">
              <span />
              <span />
            </span>
          </div>
        </div>
      </div>

      {customMode ? (
        <div className="privacy-lens-editor">
          <textarea
            rows={2}
            value={customText}
            aria-label="输入文本试测脱敏规则"
            placeholder="输入或粘贴文本，仅本地实时试测…"
            spellCheck={false}
            onChange={(event) => setCustomText(event.target.value)}
          />
        </div>
      ) : null}
    </section>
  );
}
