import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useHighlightedCode } from "../useHighlightedCode.js";
import { copyToClipboard } from "../copyToClipboard.js";
import { Icon } from "./Icon.js";

export function MarkdownCodeBlock({ code, language, dashed, isStreaming = false }: { code: string; language?: string; dashed?: boolean; isStreaming?: boolean }): React.JSX.Element {
  const highlighted = useHighlightedCode(code, language, undefined, isStreaming);
  const container = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [sticky, setSticky] = useState<{ top: number; right: number; unit: string }>();
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const copyRequest = useRef<object | undefined>(undefined);
  useLayoutEffect(() => {
    setCopied(false);
    setCopyFailed(false);
    return () => {
      copyRequest.current = undefined;
      window.clearTimeout(copyTimer.current);
    };
  }, [code]);
  useEffect(() => {
    const block = container.current;
    const scroll = block?.closest(".biny-chat-scroll, .inspector-result-scroll, .rendering-preview-source");
    if (!block || !scroll) return;
    interface StickyEntry {
      block: HTMLDivElement;
      update(viewport: DOMRect): void;
      clear(): void;
    }
    interface ScrollCoordinator {
      entries: Set<StickyEntry>;
      visible: Set<StickyEntry>;
      observer?: IntersectionObserver;
      frame?: number;
      schedule(): void;
      destroy(): void;
    }
    const key = Symbol.for("biny.markdownCodeStickyCoordinator");
    const host = scroll as Element & { [key]?: ScrollCoordinator };
    let coordinator = host[key];
    if (!coordinator) {
      const entries = new Set<StickyEntry>();
      const visible = new Set<StickyEntry>();
      const byBlock = new WeakMap<Element, StickyEntry>();
      const run = (): void => {
        if (!coordinator) return;
        coordinator.frame = undefined;
        const viewport = scroll.getBoundingClientRect();
        const targets = coordinator.observer ? visible : entries;
        for (const item of targets) item.update(viewport);
      };
      const schedule = (): void => {
        if (!coordinator || coordinator.frame !== undefined) return;
        coordinator.frame = window.requestAnimationFrame(run);
      };
      // 真实浏览器中用 IntersectionObserver 跳过屏幕外的代码块，避免触发 content-visibility: auto 布局。
      const observer = typeof IntersectionObserver === "function"
        ? new IntersectionObserver((records) => {
          let changed = false;
          for (const record of records) {
            const item = byBlock.get(record.target);
            if (!item) continue;
            if (record.isIntersecting) {
              visible.add(item);
              changed = true;
            } else {
              visible.delete(item);
              item.clear();
            }
          }
          if (changed) schedule();
        }, { root: scroll, rootMargin: "120px 0px" })
        : undefined;
      scroll.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("resize", schedule, { passive: true });
      coordinator = {
        entries,
        visible,
        observer,
        schedule,
        destroy() {
          if (coordinator?.frame !== undefined) window.cancelAnimationFrame(coordinator.frame);
          scroll.removeEventListener("scroll", schedule);
          window.removeEventListener("resize", schedule);
          observer?.disconnect();
          delete host[key];
        }
      };
      (coordinator as ScrollCoordinator & { byBlock?: WeakMap<Element, StickyEntry> }).byBlock = byBlock;
      host[key] = coordinator;
    }
    let isSticky = false;
    const clear = (): void => {
      if (!isSticky) return;
      isSticky = false;
      setSticky(undefined);
    };
    const entry: StickyEntry = {
      block,
      clear,
      update(viewport) {
        const rect = block.getBoundingClientRect();
        const delta = rect.top - viewport.top;
        const next = rect.height > viewport.height && delta < (isSticky ? 4 : -12) && rect.bottom > viewport.top + 50;
        isSticky = next;
        const copyRect = next ? toolbar.current?.querySelector("button")?.getBoundingClientRect() : undefined;
        setSticky(previous => {
          if (!next || !copyRect) return undefined;
          const position = { top: Math.round(viewport.top + 12), right: Math.round(window.innerWidth - copyRect.right), unit: `${copyRect.width / 1.5}px` };
          return previous?.top === position.top && previous.right === position.right && previous.unit === position.unit ? previous : position;
        });
      }
    };
    coordinator.entries.add(entry);
    (coordinator as ScrollCoordinator & { byBlock?: WeakMap<Element, StickyEntry> }).byBlock?.set(block, entry);
    if (coordinator.observer) coordinator.observer.observe(block);
    else coordinator.schedule();
    return () => {
      coordinator.entries.delete(entry);
      coordinator.visible.delete(entry);
      coordinator.observer?.unobserve(block);
      if (coordinator.entries.size === 0) coordinator.destroy();
    };
  }, []);
  const label = copied ? "已复制" : copyFailed ? "复制失败，点击重试" : "复制代码";
  const copy = <button className={`copy-button markdown-code-copy${copied ? " is-copied" : ""}`} type="button" aria-label={label} title={label} onClick={async () => {
    const request = {};
    copyRequest.current = request;
    window.clearTimeout(copyTimer.current);
    setCopied(false);
    setCopyFailed(false);
    const ok = await copyToClipboard(code, { preserveNonBreakingSpaces: true });
    if (copyRequest.current !== request) return;
    setCopied(ok);
    setCopyFailed(!ok);
    copyTimer.current = window.setTimeout(() => {
      if (copyRequest.current !== request) return;
      setCopied(false);
      setCopyFailed(false);
    }, 2_000);
  }}><Icon name={copied ? "check" : "copy"} size={14} /></button>;
  return (
    <div ref={container} className={`markdown-code-block${dashed ? " is-dashed" : ""}${!language && !dashed ? " is-plain" : ""}`} data-language={language}>
      <div ref={toolbar} className={language || dashed ? "markdown-code-header" : "markdown-code-corner"}>
        {language || dashed ? <span className="markdown-code-language">
          <Icon name={dashed ? "terminal" : "code"} size={12} />
          {language ?? "代码"}
        </span> : null}
        <span className="markdown-code-copy-slot" style={{ visibility: sticky ? "hidden" : undefined }}>{copy}</span>
      </div>
      {sticky ? createPortal(<div className="markdown-code-sticky" style={{ top: sticky.top, right: sticky.right, "--markdown-code-unit": sticky.unit } as React.CSSProperties}>{copy}</div>, document.body) : null}
      <pre><code className="shiki" dangerouslySetInnerHTML={{ __html: highlighted.html }} /></pre>
    </div>
  );
}
