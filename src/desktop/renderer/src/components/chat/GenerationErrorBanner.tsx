/** 当前会话的生成失败提示，固定在输入框上方，不作为助手内容写入时间线。 */
import React, { useId, useState } from "react";
import { generationErrorSummary } from "../../chatModel.js";
import { Icon } from "../Icon.js";

export function GenerationErrorBanner({ error, model, title = "生成错误", onDismiss }: {
  error: string;
  model?: string;
  title?: string;
  onDismiss(): void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const textId = useId();
  const message = generationErrorSummary(error);
  // 收起时整段折成一行红色粗体、末尾截断；展开后同一段文字完整换行显示，可直接选中复制。
  return (
    <div className={`biny-generation-error${open ? " is-open" : ""}`} role="alert">
      <p className="biny-generation-error-text" id={textId} onClick={open ? undefined : () => setOpen(true)}>
        <strong className="biny-generation-error-title">{title}</strong> {message}{model ? `\n模型 ${model}` : ""}
      </p>
      <button aria-controls={textId} aria-expanded={open} aria-label={open ? "收起错误详情" : "展开错误详情"} className="biny-generation-error-toggle" onClick={() => setOpen((value) => !value)} title={open ? "收起" : "展开"} type="button">
        <Icon name="chevron" size={13} />
      </button>
      <button aria-label="关闭错误提示" onClick={onDismiss} title="关闭" type="button">
        <Icon name="close" size={13} />
      </button>
    </div>
  );
}
