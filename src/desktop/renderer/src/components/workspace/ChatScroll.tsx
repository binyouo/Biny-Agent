import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ThinkingOrb } from "thinking-orbs";
import { Icon } from "../Icon.js";

const PIN_DISTANCE = 48;
const JUMP_BUTTON_DISTANCE = 160;

function distanceFromBottom(element: HTMLElement): number {
  return element.scrollHeight - element.scrollTop - element.clientHeight;
}

export function ChatScroll({ children, followBottom = false, scrollTrigger, sessionId, streaming }: { children: React.ReactNode; followBottom?: boolean; scrollTrigger?: string; sessionId?: string; streaming: boolean }): React.JSX.Element {
  const [scrollActive, setScrollActive] = useState(false);
  const [jumpVisible, setJumpVisible] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrollFrameRef = useRef<number | undefined>(undefined);
  const pinnedRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const scrollAnchorRef = useRef<{ element: HTMLElement; top: number; until: number } | undefined>(undefined);
  const anchorFrameRef = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    if (fadeTimerRef.current !== undefined) clearTimeout(fadeTimerRef.current);
    if (scrollFrameRef.current !== undefined) cancelAnimationFrame(scrollFrameRef.current);
  }, []);

  const scrollToPinnedBottom = (): void => {
    const container = containerRef.current;
    if (!container || !pinnedRef.current || scrollAnchorRef.current) return;
    const bottom = Math.max(0, container.scrollHeight - container.clientHeight);
    if (Math.abs(container.scrollTop - bottom) > 1) container.scrollTop = bottom;
    lastScrollTopRef.current = container.scrollTop;
  };

  useLayoutEffect(() => {
    pinnedRef.current = true;
    scrollAnchorRef.current = undefined;
    setJumpVisible(false);
    scrollToPinnedBottom();
    return () => {
      if (anchorFrameRef.current !== undefined) cancelAnimationFrame(anchorFrameRef.current);
      scrollAnchorRef.current = undefined;
    };
  }, [sessionId]);

  const prevTriggerRef = useRef(scrollTrigger);
  useLayoutEffect(() => {
    if (scrollTrigger === prevTriggerRef.current) return;
    prevTriggerRef.current = scrollTrigger;
    if (!scrollTrigger) return;
    if (anchorFrameRef.current !== undefined) cancelAnimationFrame(anchorFrameRef.current);
    anchorFrameRef.current = undefined;
    scrollAnchorRef.current = undefined;
    pinnedRef.current = true;
    setJumpVisible(false);
    scrollToPinnedBottom();
  }, [scrollTrigger]);

  useLayoutEffect(() => {
    if (!followBottom) return;
    if (anchorFrameRef.current !== undefined) cancelAnimationFrame(anchorFrameRef.current);
    anchorFrameRef.current = undefined;
    scrollAnchorRef.current = undefined;
    pinnedRef.current = true;
    setJumpVisible(false);
    scrollToPinnedBottom();
  }, [followBottom]);

  useEffect(() => {
    const container = containerRef.current;
    const content = contentRef.current;
    if (!container || !content) return;
    const schedulePinnedScroll = (): void => {
      if (scrollFrameRef.current !== undefined) return;
      scrollFrameRef.current = requestAnimationFrame(() => {
        scrollFrameRef.current = undefined;
        scrollToPinnedBottom();
        setJumpVisible(!pinnedRef.current && distanceFromBottom(container) > JUMP_BUTTON_DISTANCE);
      });
    };
    const observer = new ResizeObserver(schedulePinnedScroll);
    observer.observe(content);
    observer.observe(container);
    return () => {
      observer.disconnect();
      if (scrollFrameRef.current !== undefined) cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = undefined;
    };
  }, []);

  const anchorActivity = (event: React.MouseEvent<HTMLDivElement>): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const toggle = target.closest("[data-activity-toggle]:not(:disabled)");
    const element = toggle?.closest<HTMLElement>("[data-activity-anchor]");
    if (!element) return;
    if (anchorFrameRef.current !== undefined) cancelAnimationFrame(anchorFrameRef.current);
    pinnedRef.current = false;
    scrollAnchorRef.current = { element, top: element.getBoundingClientRect().top, until: performance.now() + 600 };
    const holdAnchor = (): void => {
      const anchor = scrollAnchorRef.current;
      const container = containerRef.current;
      if (!anchor || !container || !anchor.element.isConnected) {
        scrollAnchorRef.current = undefined;
        return;
      }
      const delta = anchor.element.getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) > 1) container.scrollTop += delta;
      if (performance.now() < anchor.until) anchorFrameRef.current = requestAnimationFrame(holdAnchor);
      else {
        scrollAnchorRef.current = undefined;
        anchorFrameRef.current = undefined;
        pinnedRef.current = distanceFromBottom(container) < PIN_DISTANCE;
      }
    };
    anchorFrameRef.current = requestAnimationFrame(holdAnchor);
  };

  const releaseAnchor = (): void => {
    if (anchorFrameRef.current !== undefined) cancelAnimationFrame(anchorFrameRef.current);
    anchorFrameRef.current = undefined;
    scrollAnchorRef.current = undefined;
  };

  const revealScrollbar = (): void => {
    setScrollActive(true);
    if (fadeTimerRef.current !== undefined) clearTimeout(fadeTimerRef.current);
    fadeTimerRef.current = setTimeout(() => {
      fadeTimerRef.current = undefined;
      setScrollActive(false);
    }, 1000);
  };

  const handleScroll = (): void => {
    revealScrollbar();
    const container = containerRef.current;
    if (!container) return;
    const distance = distanceFromBottom(container);
    if (!scrollAnchorRef.current) {
      if (container.scrollTop < lastScrollTopRef.current) pinnedRef.current = false;
      else if (distance < PIN_DISTANCE) pinnedRef.current = true;
    }
    lastScrollTopRef.current = container.scrollTop;
    if (pinnedRef.current) setJumpVisible(false);
    else if (distance > JUMP_BUTTON_DISTANCE) setJumpVisible(true);
    else if (distance < PIN_DISTANCE) setJumpVisible(false);
  };

  const jumpToBottom = (): void => {
    const container = containerRef.current;
    if (!container) return;
    releaseAnchor();
    pinnedRef.current = true;
    scrollToPinnedBottom();
    setJumpVisible(false);
  };

  return (
    <>
      <div
        className={`biny-chat-scroll${scrollActive ? " is-scroll-active" : ""}`}
        onClickCapture={anchorActivity}
        onKeyDownCapture={(event) => {
          if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) releaseAnchor();
        }}
        onScroll={handleScroll}
        onTouchStart={releaseAnchor}
        onWheel={() => { releaseAnchor(); revealScrollbar(); }}
        ref={containerRef}
      >
        <div className="biny-chat-scroll-content" ref={contentRef}>{children}</div>
      </div>
      <button
        aria-hidden={!jumpVisible}
        aria-label={streaming ? "正在生成，回到底部" : "回到底部"}
        className={`biny-jump-bottom${jumpVisible ? " is-visible" : ""}`}
        onClick={jumpToBottom}
        tabIndex={jumpVisible ? 0 : -1}
        title={streaming ? "正在生成，回到底部" : "回到底部"}
        type="button"
      >
        {streaming
          ? <ThinkingOrb aria-hidden="true" className="biny-jump-bottom-orb" paused={!jumpVisible} size={20} state="solving" theme="auto" />
          : <Icon name="arrow-down" size={16} />}
      </button>
    </>
  );
}
