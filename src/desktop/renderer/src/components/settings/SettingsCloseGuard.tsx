import { useEffect, useRef } from "react";

export function SettingsCloseGuard({ busy, hasUnsavedChanges, onCancel, onDiscard }: {
  busy: boolean;
  hasUnsavedChanges: boolean;
  onCancel(): void;
  onDiscard(): void;
}): null {
  const prompted = useRef(false);
  useEffect(() => {
    if (busy || prompted.current) return;
    prompted.current = true;
    if (!hasUnsavedChanges || window.confirm("有未保存的更改，确定要关闭吗？未保存的更改将丢失。")) onDiscard();
    else onCancel();
  }, [busy, hasUnsavedChanges, onCancel, onDiscard]);
  return null;
}
