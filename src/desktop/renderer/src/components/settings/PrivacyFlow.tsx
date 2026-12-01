import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { DesktopMaskRecordSummary } from "../../../../protocol.js";
import { AppIcon } from "../AppIcon.js";
import { Icon } from "../Icon.js";
import { ProviderBrandGlyph } from "../ProviderBrandGlyph.js";
import { privacyFlowNodes, type PrivacyFlowNode } from "./privacyFlowData.js";
import { providerBrandType } from "./providerBrand.js";

interface Props {
  records: readonly DesktopMaskRecordSummary[];
  enabled: boolean;
  session: string;
  provider: string;
  onSessionChange(value: string): void;
  onProviderChange(value: string): void;
}

const formatCount = (count: number): string =>
  new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(count);

const ROW_HEIGHT = 36;

export function PrivacyFlow({ records, enabled, session, provider, onSessionChange, onProviderChange }: Props): React.JSX.Element {
  const middle = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [motionAllowed, setMotionAllowed] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = middle.current;
    if (!element) return;
    const size = new ResizeObserver(([entry]) => { if (entry) setWidth(Math.round(entry.contentRect.width)); });
    const visibility = new IntersectionObserver(([entry]) => { setVisible(entry?.isIntersecting ?? false); });
    size.observe(element);
    visibility.observe(element);
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = (): void => setMotionAllowed(!media.matches && !document.hidden);
    update();
    media.addEventListener("change", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      size.disconnect();
      visibility.disconnect();
      media.removeEventListener("change", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  const nodes = privacyFlowNodes(records);
  const hasRecords = records.length > 0;
  const sources = nodes.sessions.length ? nodes.sessions : [{ id: "", label: "会话", count: 0 }];
  const targets = nodes.providers.length ? nodes.providers : [{ id: "", label: "供应商", count: 0 }];
  const height = Math.max(3, sources.length, targets.length) * ROW_HEIGHT;
  const moving = enabled && hasRecords && motionAllowed && visible;
  const maxCount = Math.max(1, ...sources.map((node) => node.count), ...targets.map((node) => node.count));

  const lines: Array<{ path: string; outgoing: boolean; opacity: number; particle: boolean; duration: number; delay: number }> = [];
  for (const [outgoing, rows] of [[false, sources], [true, targets]] as const) {
    const strands = rows.map((node) => (hasRecords ? Math.max(2, Math.round(12 * node.count / maxCount)) : 6));
    const total = strands.reduce((sum, n) => sum + n, 0);
    let ordinal = 0;
    rows.forEach((_node, row) => {
      const count = strands[row]!;
      const rowY = (height - rows.length * ROW_HEIGHT) / 2 + (row + 0.5) * ROW_HEIGHT;
      for (let strand = 0; strand < count; strand++, ordinal++) {
        const atCenter = total === 1 ? height / 2 : height * (0.2 + 0.6 * ordinal / (total - 1));
        const atEdge = rowY + (strand - (count - 1) / 2) * 1.3 + (outgoing ? 0 : Math.sin(ordinal * 2.1) * 1.4);
        const startX = outgoing ? width / 2 : 0;
        const endX = outgoing ? width : width / 2;
        const startY = outgoing ? atCenter : atEdge;
        const endY = outgoing ? atEdge : atCenter;
        const controlX = (startX + endX) / 2;
        lines.push({
          path: `M${startX} ${startY} C${controlX} ${startY} ${controlX} ${endY} ${endX} ${endY}`,
          outgoing,
          opacity: outgoing ? (enabled ? 0.55 : 0.25) : 0.14 + (ordinal % 4) * 0.05,
          particle: strand === Math.floor(count / 2),
          duration: 2.1 + row * 0.4,
          delay: outgoing ? 2.1 + row * 0.4 : row * 0.32
        });
      }
    });
  }

  const column = (rows: PrivacyFlowNode[], outgoing: boolean): React.JSX.Element => (
    <div className={`privacy-flow-nodes ${outgoing ? "is-outgoing" : "is-incoming"}`}>
      {rows.map((node, i) => {
        const active = Boolean(node.id) && node.id === (outgoing ? provider : session);
        return (
          <button
            key={`${node.id}:${i}`}
            type="button"
            className={`privacy-flow-node${active ? " is-selected" : ""}`}
            disabled={!node.id}
            title={node.id || undefined}
            aria-pressed={node.id ? active : undefined}
            onClick={() => (outgoing ? onProviderChange : onSessionChange)(active ? "" : node.id)}
          >
            <span className="privacy-flow-node-icon">
              {outgoing ? <ProviderBrandGlyph type={providerBrandType(node.label)} /> : <Icon name="message" size={12} />}
            </span>
            <span className="privacy-flow-node-text">
              <span>{node.label}</span>
              <small>{hasRecords ? formatCount(node.count) : "—"}</small>
            </span>
          </button>
        );
      })}
    </div>
  );

  return (
    <figure className={`privacy-flow${enabled ? " is-armed" : " is-idle"}`} aria-label="会话经本机脱敏后发送至供应商">
      <div className="privacy-flow-layout" style={{ height }}>
        {column(sources, false)}
        <div className="privacy-flow-middle" ref={middle}>
          {width > 0 ? (
            <svg
              key={`${width}:${records[0]?.id ?? "empty"}:${moving}:${enabled}`}
              viewBox={`0 0 ${width} ${height}`}
              className={moving ? "is-animated" : undefined}
              aria-hidden="true"
            >
              {lines.map((line, i) => (
                <g key={i} className={line.outgoing ? "is-outgoing" : "is-incoming"}>
                  <path
                    className="privacy-flow-thread"
                    d={line.path}
                    pathLength={1}
                    strokeOpacity={line.opacity}
                    style={{ "--flow-delay": line.outgoing ? "520ms" : "0ms" } as CSSProperties}
                  />
                  {moving && line.particle ? (
                    <rect
                      className="privacy-flow-particle"
                      x={line.outgoing ? -3 : -1.7}
                      y={-1.7}
                      width={line.outgoing ? 6 : 3.4}
                      height={3.4}
                      rx={line.outgoing ? 1 : 1.7}
                    >
                      <animateMotion path={line.path} dur={`${line.duration}s`} begin={`${line.delay}s`} repeatCount={2} />
                      <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;.12;.85;1" dur={`${line.duration}s`} begin={`${line.delay}s`} repeatCount={2} />
                    </rect>
                  ) : null}
                </g>
              ))}
              <line className="privacy-flow-divider" x1={width / 2} x2={width / 2} y1={4} y2={height - 4} />
              {moving ? (
                <rect
                  className="privacy-flow-scan"
                  x={width / 2 - 1}
                  width={2}
                  height={16}
                  rx={1}
                  style={{ "--flow-height": `${Math.max(0, height - 20)}px` } as CSSProperties}
                />
              ) : null}
            </svg>
          ) : null}
          <span className="privacy-flow-hub">
            <AppIcon size={19} />
          </span>
        </div>
        {column(targets, true)}
      </div>
      <figcaption>{enabled ? "在本机脱敏" : "脱敏已关闭"}</figcaption>
    </figure>
  );
}
