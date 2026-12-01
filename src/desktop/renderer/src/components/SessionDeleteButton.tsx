import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "./Icon.js";

export function SessionDeleteButton({ title, onDelete }: { title: string; onDelete(): void }): React.JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    setConfirming(false);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <button
    className={`biny-session-delete${confirming ? " is-confirming" : ""}`}
    aria-label={`${confirming ? "确认删除" : "删除"} ${title}`}
    title={confirming ? "再次点击确认删除，此操作无法撤销" : "删除会话"}
    onClick={event => {
      event.stopPropagation();
      if (confirming) {
        // 忽略系统双击序列的第二次点击，防止一次误双击直接删掉会话。
        if (event.detail >= 2) return;
        cancel();
        onDelete();
      } else {
        setConfirming(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(cancel, 3500);
      }
    }}
    onBlur={cancel}
    onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); cancel(); } }}
    type="button"
  >
    <span aria-hidden={confirming}><Icon name="trash" size={13} /></span>
    <span aria-hidden={!confirming}><Icon name="trash" size={13} />删除</span>
  </button>;
}
