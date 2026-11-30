import { Toast, ToastViewport } from "@astryxdesign/core/Toast";
import type { ToastType } from "@astryxdesign/core/Toast";
import { Icon } from "../Icon.js";

interface DesktopToastProps {
  message?: string;
  onClose(): void;
  type?: ToastType;
}

const TOAST_VIEWPORT_INSET = { bottom: 88, end: 20 } as const;

export function DesktopToast({ message, onClose, type = "info" }: DesktopToastProps): React.JSX.Element | null {
  if (!message) return null;

  const displayMessage = compactToastMessage(message);
  return (
    <ToastViewport inset={TOAST_VIEWPORT_INSET} maxVisible={1} position="bottomEnd">
      <Toast
        autoHideDuration={type === "error" ? 6_000 : 2_000}
        body={(
          <span className="desktop-toast-body">
            {type === "error" ? <Icon className="desktop-toast-icon" name="warning" size={14} /> : null}
            <span className="desktop-toast-message" title={message}>{displayMessage}</span>
          </span>
        )}
        isAutoHide
        key={`${type}:${message}`}
        onDismiss={onClose}
        type={type}
      />
    </ToastViewport>
  );
}

function compactToastMessage(message: string): string {
  const normalized = message.replace(/\s+/g, " ").trim();
  const withoutRemoteErrorPrefix = normalized.replace(/^Error invoking remote method '[^']+':\s*Error:\s*/i, "");
  const compact = withoutRemoteErrorPrefix.replace(/^Error:\s*/i, "");
  return compact || normalized;
}
