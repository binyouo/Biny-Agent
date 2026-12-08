import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { DownloadButton } from "./MarkdownDownload.js";
import { Icon } from "./Icon.js";
import { boxTransform, canAnimate, layoutBox, prefersReducedMotion, visibleBox, zoomTiming } from "../imageZoom.js";

type Dimensions = { width: number; height: number };
const dimensionCache = new Map<string, Dimensions>();
const dimensionCacheLimit = 512;

export function MarkdownImage({ src, alt, title, local = false }: {
  src: string; alt: string; title?: string; local?: boolean;
}): React.JSX.Element {
  const [state, setState] = useState<{ source: string; status: "loading" | "ready" | "error"; dimensions?: Dimensions }>({ source: src, status: "loading" });
  const [revision, setRevision] = useState(0);
  // 记录打开方式：键盘打开时放大过程更短。
  const [lightbox, setLightbox] = useState<{ keyboard: boolean }>();
  const [menu, setMenu] = useState<{ left: number; top: number }>();
  const image = useRef<HTMLImageElement>(null);
  const menuPanel = useRef<HTMLDivElement>(null);
  const status = state.source === src ? state.status : "loading";
  const dimensions = state.source === src ? state.dimensions ?? dimensionCache.get(src) : dimensionCache.get(src);
  const previewable = status === "ready" && (local || Boolean(dimensions && dimensions.width >= 100 && dimensions.height >= 100));
  const filename = imageFilename(src, alt);
  const download = async (): Promise<Blob> => {
    const response = await fetch(src);
    if (!response.ok) throw new Error("Image download failed");
    return response.blob();
  };
  const closeLightbox = useCallback(() => setLightbox(undefined), []);
  const closeMenu = useCallback(() => { setMenu(undefined); image.current?.focus(); }, []);
  const openImage = (keyboard = false): void => { setMenu(undefined); setLightbox({ keyboard }); };
  useEffect(() => {
    setState({ source: src, status: "loading" });
    setMenu(undefined);
    setLightbox(undefined);
  }, [src]);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent): void => {
      if (!menuPanel.current?.contains(event.target as Node)) closeMenu();
    };
    const close = (): void => closeMenu();
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape") { event.preventDefault(); closeMenu(); }
    };
    menuPanel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [menu, closeMenu]);
  const showMenu = (event: React.MouseEvent<HTMLImageElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    const unit = 13 * ((parseFloat(window.getComputedStyle(document.body).fontSize) || 13) / 13);
    const height = Math.max(120, unit * (status === "ready" ? 5 : 2.75) + 2);
    const top = event.clientY + height + 20 > window.innerHeight ? event.clientY - height - 8 : event.clientY + 8;
    setMenu({
      left: Math.max(12, Math.min(event.clientX, window.innerWidth - 232)),
      top: Math.max(12, Math.min(top, window.innerHeight - height - 12))
    });
  };
  const menuKeys = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Tab") { event.preventDefault(); closeMenu(); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };
  return <>
    <span className={`markdown-image-frame is-${status}`}>
      {status === "error" ? <span role="alert" className="markdown-image-error">{alt || "图片"}加载失败 <button type="button" onClick={() => {
        setState({ source: src, status: "loading" }); setRevision(value => value + 1);
      }}>重试</button></span> : <>
        {status === "loading" ? <span role="status" aria-label="正在加载图片" className="markdown-image-skeleton" style={dimensions ? {
          aspectRatio: `${dimensions.width} / ${dimensions.height}`,
          width: `min(100%, ${dimensions.width}px, calc(60vh * ${(dimensions.width / dimensions.height).toFixed(5)}))`
        } : { width: 200, height: 150 }} /> : null}
        <img key={`${src}:${revision}`} ref={image} alt={alt} src={src} title={title}
          className={`markdown-image${local ? " is-local" : ""}${previewable ? " is-previewable" : ""}`}
          role={previewable ? "button" : undefined} tabIndex={previewable ? 0 : undefined}
          aria-label={previewable ? `打开图片 ${alt || filename}` : undefined}
          loading="lazy" decoding="async"
          onClick={previewable ? (event) => { event.preventDefault(); event.stopPropagation(); openImage(); } : undefined}
          onKeyDown={previewable ? (event) => {
            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); openImage(true); }
          } : undefined}
          onContextMenu={showMenu}
          onLoad={(event) => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            const measured = width > 0 && height > 0 ? { width, height } : undefined;
            if (measured) {
              if (dimensionCache.size >= dimensionCacheLimit) dimensionCache.delete(dimensionCache.keys().next().value ?? "");
              dimensionCache.set(src, measured);
            }
            setState({ source: src, status: "ready", dimensions: measured });
          }}
          onError={() => { setMenu(undefined); setState({ source: src, status: "error" }); }} />
      </>}
      {status !== "error" ? <span className="markdown-image-actions"><DownloadButton label="下载图片" filename={filename} getContent={download} /></span> : null}
    </span>
    {menu ? createPortal(<div ref={menuPanel} role="menu" aria-label="图片操作" className="markdown-image-menu"
      style={{ left: menu.left, top: menu.top }} onKeyDown={menuKeys} onContextMenu={(event) => event.preventDefault()}>
      {status === "ready" ? <button type="button" role="menuitem" onClick={() => openImage()}><Icon name="external" size={14} />打开图片</button> : null}
      <DownloadButton label="下载图片" filename={filename} getContent={download} showLabel />
    </div>, document.body) : null}
    {lightbox ? createPortal(<ImageLightbox src={src} alt={alt} filename={filename} getContent={download} keyboard={lightbox.keyboard} thumbnailRef={image} onClose={closeLightbox} />, document.body) : null}
  </>;
}

/**
 * 原图预览从消息里的同一张图放大展开，关闭时从当前帧（含缩放与拖动）缩回原图位置；
 * 原图滚出窗口或开启减少动态效果时只淡入淡出。
 */
function ImageLightbox({ src, alt, filename, getContent, keyboard, thumbnailRef, onClose }: {
  src: string; alt: string; filename: string; getContent(): Promise<Blob>; keyboard: boolean;
  thumbnailRef: RefObject<HTMLImageElement | null>; onClose(): void;
}): React.JSX.Element {
  const [transform, setTransform] = useState({ scale: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const toolbar = useRef<HTMLElement>(null);
  const closing = useRef(false);
  const drag = useRef<{ pointerId: number; clientX: number; clientY: number; x: number; y: number } | undefined>(undefined);
  const zoom = useCallback((factor: number) => setTransform(previous => ({ ...previous, scale: Math.min(5, Math.max(.5, previous.scale * factor)) })), []);
  const reset = (): void => setTransform({ scale: 1, x: 0, y: 0 });
  useLayoutEffect(() => {
    const source = thumbnailRef.current;
    const image = picture.current;
    const frame = panel.current;
    if (!image || !frame || !canAnimate()) return;
    const timing = zoomTiming(keyboard);
    const from = visibleBox(source);
    const start = (): void => {
      const layout = layoutBox(image);
      if (!source || !from || !layout.width || prefersReducedMotion()) {
        frame.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
        return;
      }
      // 移动期间隐藏原图，避免同一张图在两处同时出现；落位后再显示。
      source.style.visibility = "hidden";
      const move = image.animate([{ transform: boxTransform(layout, from, "fill") }, { transform: image.style.transform || "none" }], timing);
      frame.animate([{ backgroundColor: "rgba(0, 0, 0, 0)" }, { backgroundColor: getComputedStyle(frame).backgroundColor }], timing);
      toolbar.current?.animate([{ opacity: 0 }, { opacity: 1 }], { delay: timing.duration * .5, duration: timing.duration * .4, easing: "ease-out", fill: "backwards" });
      const reveal = (): void => { if (!closing.current) source.style.visibility = ""; };
      move.finished.then(reveal, reveal);
    };
    // 原图已在消息里加载过，通常同步可用；尚未解码时等加载完成再从原图位置展开。
    if (image.complete && image.naturalWidth) start();
    else image.addEventListener("load", start, { once: true });
    return () => {
      image.removeEventListener("load", start);
      if (source) source.style.visibility = "";
    };
  }, [keyboard, thumbnailRef]);
  const requestClose = useCallback(() => {
    if (closing.current) return;
    const image = picture.current;
    const frame = panel.current;
    if (!image || !frame || !canAnimate()) { onClose(); return; }
    closing.current = true;
    frame.style.pointerEvents = "none";
    const timing = zoomTiming(false);
    const source = thumbnailRef.current;
    const to = visibleBox(source);
    // 从当前帧接管：先读出展开途中或缩放后的样子，再取消仍在跑的展开。
    const current = getComputedStyle(image).transform;
    const background = getComputedStyle(frame).backgroundColor;
    for (const element of [image, frame, toolbar.current]) for (const animation of element?.getAnimations() ?? []) animation.cancel();
    if (!source || !to || prefersReducedMotion()) {
      frame.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: "ease-out", fill: "forwards" }).finished.then(onClose, onClose);
      return;
    }
    source.style.visibility = "hidden";
    const move = image.animate([{ transform: current }, { transform: boxTransform(layoutBox(image), to, "fill") }], { ...timing, fill: "forwards" });
    frame.animate([{ backgroundColor: background }, { backgroundColor: "rgba(0, 0, 0, 0)" }], { ...timing, fill: "forwards" });
    toolbar.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: timing.duration * .3, easing: "ease-out", fill: "forwards" });
    move.finished.then(onClose, onClose);
  }, [onClose, thumbnailRef]);
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const app = document.getElementById("root");
    const previousInert = app?.inert;
    if (app) app.inert = true;
    panel.current?.querySelector<HTMLButtonElement>('[aria-label="关闭图片预览"]')?.focus();
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); requestClose(); return; }
      if (event.key !== "Tab") return;
      const controls = [...panel.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []];
      if (!controls.length) return;
      const current = controls.indexOf(document.activeElement as HTMLButtonElement);
      if (current < 0 || (event.shiftKey && current === 0) || (!event.shiftKey && current === controls.length - 1)) {
        event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
      }
    };
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      if (app) app.inert = previousInert ?? false;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [requestClose]);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const wheel = (event: WheelEvent): void => { event.preventDefault(); zoom(event.deltaY > 0 ? .9 : 1.1); };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [zoom]);
  const stopDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = undefined; setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return <div ref={panel} className="markdown-image-lightbox" role="dialog" aria-modal="true" aria-label={`预览 ${alt || filename}`}>
    <header className="markdown-image-lightbox-toolbar" ref={toolbar}>
      <span className="markdown-image-lightbox-name">{filename}</span>
      <div className="markdown-image-lightbox-controls">
        <button type="button" aria-label="缩小图片" disabled={transform.scale <= .5} onClick={() => zoom(.9)}><Icon name="minus" size={16} /></button>
        <span aria-live="polite">{Math.round(transform.scale * 100)}%</span>
        <button type="button" aria-label="放大图片" disabled={transform.scale >= 5} onClick={() => zoom(1.1)}><Icon name="add" size={16} /></button>
        <button type="button" aria-label="适应窗口" onClick={reset}><Icon name="expand" size={16} /></button>
        <DownloadButton label="下载图片" filename={filename} getContent={getContent} />
        <button type="button" aria-label="关闭图片预览" onClick={requestClose}><Icon name="close" size={16} /></button>
      </div>
    </header>
    <div ref={viewport} className={`markdown-image-lightbox-viewport${dragging ? " is-dragging" : ""}`}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, x: transform.x, y: transform.y }; setDragging(true);
      }}
      onPointerMove={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        const { clientX, clientY, x, y } = drag.current;
        setTransform(previous => ({ ...previous, x: x + event.clientX - clientX, y: y + event.clientY - clientY }));
      }}
      onPointerUp={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}
      onDoubleClick={() => setTransform(previous => previous.scale > 1 ? { scale: 1, x: 0, y: 0 } : { ...previous, scale: 2 })}>
      <img ref={picture} src={src} alt={alt} draggable={false} style={{ transform: `scale(${transform.scale}) translate(${transform.x / transform.scale}px, ${transform.y / transform.scale}px)` }} />
    </div>
  </div>;
}

function imageFilename(src: string, alt: string): string {
  let pathname = "";
  try { pathname = decodeURIComponent(new URL(src, "https://localhost/").pathname.split("/").pop() ?? ""); } catch {}
  if (/\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(pathname)) return pathname.replace(/[/\\:*?"<>|]/g, "_");
  const mime = /^data:image\/([\w+.-]+)/i.exec(src)?.[1]?.replace("svg+xml", "svg").replace("jpeg", "jpg");
  const extension = mime === "x-icon" ? "ico" : mime ?? "png";
  const name = (alt || "image").replace(/[/\\:*?"<>|]/g, "_");
  const suffix = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.exec(name);
  if (suffix && suffix[1]!.toLowerCase().replace(/^jpeg$/, "jpg") === extension.toLowerCase().replace(/^jpeg$/, "jpg")) {
    return `${name.slice(0, -suffix[0].length).slice(0, 80)}${suffix[0]}`;
  }
  return `${name.slice(0, 80)}.${extension}`;
}
