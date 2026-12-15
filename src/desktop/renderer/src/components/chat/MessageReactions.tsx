/** 消息下方只显示已有回应。笑脸入口与复制、重试等操作共用一行。 */
import React, { useContext, useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { messageReactionLimit, reactionLibrary } from "../../../../../session/reactions.js";
import { Icon } from "../Icon.js";
import { ReactionsContext, type ReactionsContextValue } from "./messageReactionsContext.js";
import { useAnchoredMenu } from "./useAnchoredMenu.js";

interface ReactionProps {
  messageId?: string;
  side: "user" | "assistant";
}

export function MessageReactions({ messageId, side }: ReactionProps): React.JSX.Element | null {
  const context = useContext(ReactionsContext);
  if (!context || !messageId) return null;
  const items = context.reactions.get(messageId);
  if (!items?.length) return null;
  return (
    <div className={`biny-reactions is-${side}`} role="group" aria-label="消息回应">
      {items.map(item => {
        const label = `${item.by === "assistant" ? "Biny" : "你"}加的，点击移除`;
        return (
          <button aria-label={`${item.emoji}，${label}`} className={`biny-reaction${item.by === "user" ? " is-mine" : ""}`}
            key={item.emoji} onClick={() => context.react(messageId, item.emoji, true)} title={label} type="button">
            {item.emoji}
          </button>
        );
      })}
    </div>
  );
}

export function ReactionButton({ messageId, side }: ReactionProps): React.JSX.Element | null {
  const context = useContext(ReactionsContext);
  if (!context || !messageId) return null;
  return <Picker key={messageId} context={context} messageId={messageId} side={side} />;
}

function Picker({ context, messageId, side }: Required<ReactionProps> & { context: ReactionsContextValue }): React.JSX.Element {
  const id = useId();
  const { open, position, anchorRef, menuRef, toggle, close } = useAnchoredMenu({
    width: 334, estimatedHeight: 106, align: side === "user" ? "end" : "start"
  });
  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [menuRef, open]);
  const dismiss = (): void => {
    close();
    anchorRef.current?.focus({ preventScroll: true });
  };
  const items = context.reactions.get(messageId) ?? [];
  const full = items.length >= messageReactionLimit;
  return (
    <>
      <button type="button" ref={anchorRef} aria-label="添加表情回应" title="添加表情回应" aria-expanded={open}
        aria-controls={open ? id : undefined} aria-haspopup="dialog" className={side === "user" ? "user-message-action" : "assistant-action"} onClick={toggle}>
        <Icon name="smile" size={16} />
      </button>
      {open && position ? createPortal(
        <div id={id} aria-label="表情回应" className="biny-reaction-picker" role="dialog" ref={menuRef} style={position.style}
          onKeyDown={event => {
            if (event.key === "Escape") { event.stopPropagation(); dismiss(); }
          }}
          onBlur={event => {
            if (event.relatedTarget && event.relatedTarget !== anchorRef.current && !event.currentTarget.contains(event.relatedTarget)) close();
          }}>
          <div className="biny-reaction-grid">
            {reactionLibrary.map(item => {
              const selected = items.some(reaction => reaction.emoji === item.emoji);
              const label = `${selected ? "移除" : "添加"} ${item.emoji}${item.meaning ? " " + item.meaning : ""}`;
              return (
                <button aria-label={label} aria-pressed={selected} key={item.emoji} disabled={full && !selected}
                  onClick={() => { context.react(messageId, item.emoji, selected); dismiss(); }} title={label} type="button">
                  {item.emoji}
                </button>
              );
            })}
          </div>
          {full ? <small>最多添加 {messageReactionLimit} 个表情，点击已有表情可移除</small> : null}
        </div>, document.body
      ) : null}
    </>
  );
}
