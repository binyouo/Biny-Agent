/** 设置页内的破坏性操作确认：挂在设置详情层里，Esc 和取消只关闭这一层，不会连带关闭设置。 */
import { useId } from "react";
import { SettingsDetailLayer } from "./SettingsDetailLayer.js";

export function SettingsConfirmDialog({ actionLabel, busy = false, description, onCancel, onConfirm, title }: {
  actionLabel: string;
  busy?: boolean;
  description: string;
  onCancel(): void;
  onConfirm(): void;
  title: string;
}): React.JSX.Element {
  const titleId = useId();
  const descriptionId = useId();
  return (
    <SettingsDetailLayer busy={busy} onClose={onCancel}>
      <section aria-describedby={descriptionId} aria-labelledby={titleId} aria-modal="true" className="settings-confirm-panel" role="alertdialog">
        <h3 id={titleId}>{title}</h3>
        <p id={descriptionId}>{description}</p>
        <div className="settings-confirm-actions">
          {/* 初始焦点落在取消上，回车不会直接执行破坏性操作。 */}
          <button className="settings-action settings-secondary-button ghost-button" data-settings-detail-autofocus disabled={busy} onClick={onCancel} type="button">取消</button>
          <button aria-busy={busy} className="settings-action settings-secondary-button ghost-button is-danger" disabled={busy} onClick={onConfirm} type="button">{actionLabel}</button>
        </div>
      </section>
    </SettingsDetailLayer>
  );
}
