import React, { useRef, useState } from "react";
import type { AttachmentReference } from "../../../attachmentReferences.js";
import { useInlineImage, useInlineImageState } from "../inlineImage.js";
import { attachmentSize } from "../attachmentPresentation.js";
import { FileTypeMarker } from "./workspace/FileTypeMarker.js";
import { Icon } from "./Icon.js";
import { canAnimate, coverFrame, prefersReducedMotion, visibleBox, zoomTiming } from "../imageZoom.js";

export function AttachmentCard({ attachment, projectId, onRemove }: {
  attachment: AttachmentReference;
  projectId: string;
  onRemove?(): void;
}): React.JSX.Element {
  const isImage = attachment.mimeType.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif|bmp)$/iu.test(attachment.name);
  const { source, loading } = useInlineImageState(projectId, isImage ? attachment.path : "", true);
  const [previewOpen, setPreviewOpen] = useState(false);
  const fullSource = useInlineImage(projectId, isImage && previewOpen ? attachment.path : "");
  const dialog = useRef<HTMLDialogElement>(null);
  const thumbnail = useRef<HTMLSpanElement>(null);
  const closing = useRef(false);
  const [error, setError] = useState<string>();
  const [opening, setOpening] = useState(false);
  const openFile = async (): Promise<void> => {
    setError(undefined);
    setOpening(true);
    try { await window.biny.openWorkspaceFile(projectId, attachment.path); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setOpening(false); }
  };
  // 预览弹窗从卡片缩略图放大展开：外框等比缩放并裁成缩略图的取景，标题在过半后淡入；关闭时缩回缩略图。
  const radius = (element: Element): number => parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
  const openPreview = (keyboard: boolean): void => {
    const box = dialog.current;
    if (!box) return;
    setPreviewOpen(true);
    box.showModal();
    const source = thumbnail.current;
    const from = visibleBox(source);
    if (!canAnimate() || !source || !from) return;
    if (prefersReducedMotion()) { box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease-out" }); return; }
    const timing = zoomTiming(keyboard);
    const start = coverFrame(box.getBoundingClientRect(), from, radius(source));
    source.style.visibility = "hidden";
    const grow = box.animate([start, { transform: "none", clipPath: `inset(0px round ${radius(box)}px)` }], timing);
    box.animate([{ opacity: 0 }, { opacity: 1 }], { ...timing, pseudoElement: "::backdrop" });
    box.querySelector("header")?.animate([{ opacity: 0 }, { opacity: 1 }], { delay: timing.duration * .5, duration: timing.duration * .4, easing: "ease-out", fill: "backwards" });
    const reveal = (): void => { if (!closing.current) source.style.visibility = ""; };
    grow.finished.then(reveal, reveal);
  };
  const closePreview = (): void => {
    const box = dialog.current;
    if (!box?.open || closing.current) return;
    const source = thumbnail.current;
    const to = visibleBox(source);
    if (!canAnimate()) { box.close(); return; }
    closing.current = true;
    // 从当前帧接管：展开途中关闭时沿当前外框与裁切缩回。
    const style = getComputedStyle(box);
    const current = { transform: style.transform, clipPath: style.clipPath === "none" ? `inset(0px round ${radius(box)}px)` : style.clipPath };
    for (const animation of box.getAnimations({ subtree: true })) animation.cancel();
    const finish = (): void => box.close();
    if (!source || !to || prefersReducedMotion()) {
      box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: "ease-out", fill: "forwards" }).finished.then(finish, finish);
      return;
    }
    const timing = zoomTiming(false);
    source.style.visibility = "hidden";
    const shrink = box.animate([current, coverFrame(box.getBoundingClientRect(), to, radius(source))], { ...timing, fill: "forwards" });
    box.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: "forwards", pseudoElement: "::backdrop" });
    box.querySelector("header")?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: timing.duration * .3, easing: "ease-out", fill: "forwards" });
    shrink.finished.then(finish, finish);
  };
  // 任何方式关闭（包括系统不允许拦截的 Escape）都回到静止状态：撤掉保持末帧的补间并显示缩略图。
  const settleClosed = (): void => {
    closing.current = false;
    setPreviewOpen(false);
    for (const animation of dialog.current?.getAnimations?.({ subtree: true }) ?? []) animation.cancel();
    if (thumbnail.current) thumbnail.current.style.visibility = "";
  };
  return <div className="attachment-card-wrap">
    <div className="attachment-card">
      <button className="attachment-card-main" type="button" disabled={opening || loading} title={attachment.name}
        aria-label={`${loading ? "正在加载" : source ? "预览" : "打开"} ${attachment.name}`}
        onClick={(event) => { if (source) openPreview(event.detail === 0); else void openFile(); }}>
        <span className="attachment-card-thumbnail" ref={thumbnail}>{source ? <img src={source} alt="" /> : <FileTypeMarker name={attachment.name} />}</span>
        <span className="attachment-card-copy"><span>{attachment.name}</span><small>{attachmentSize(attachment.size)} · {opening ? "正在打开…" : loading ? "正在加载图片…" : source ? "点击预览" : "系统应用打开"}</small></span>
      </button>
      {onRemove ? <button className="attachment-card-remove" type="button" aria-label={`移除 ${attachment.name}`} title="移除附件" onClick={onRemove}><Icon name="close" size={13} /></button> : null}
    </div>
    {error ? <small className="attachment-card-error" role="alert">{error}</small> : null}
    {source ? <dialog ref={dialog} className="attachment-image-dialog" aria-label={`预览 ${attachment.name}`} onClose={settleClosed}
      onCancel={(event) => { event.preventDefault(); closePreview(); }}
      onClick={(event) => { if (event.target === event.currentTarget) closePreview(); }}>
      <header><span>{attachment.name}</span><button type="button" aria-label="关闭图片预览" onClick={closePreview}><Icon name="close" size={18} /></button></header>
      <img src={fullSource ?? source} alt={attachment.name} />
    </dialog> : null}
  </div>;
}
