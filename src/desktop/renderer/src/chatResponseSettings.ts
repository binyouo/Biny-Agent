import { createContext, useContext } from "react";
import type { ChatResponseSettings } from "../../../config/schema.js";

export const DEFAULT_CHAT_RESPONSE: Required<ChatResponseSettings> = {
  streaming: true, showTokenUsage: true, markdown: true, singleDollarMath: true,
  collapseThinking: true, toolDetailExpansion: "auto", showEditDiffPreview: true, openLinksInBrowser: false
};
export const ChatResponseContext = createContext<ChatResponseSettings | undefined>(undefined);
export function useChatResponseSettings(): Required<ChatResponseSettings> {
  const settings = useContext(ChatResponseContext);
  return {
    streaming: settings?.streaming ?? DEFAULT_CHAT_RESPONSE.streaming,
    showTokenUsage: settings?.showTokenUsage ?? DEFAULT_CHAT_RESPONSE.showTokenUsage,
    markdown: settings?.markdown ?? DEFAULT_CHAT_RESPONSE.markdown,
    singleDollarMath: settings?.singleDollarMath ?? DEFAULT_CHAT_RESPONSE.singleDollarMath,
    toolDetailExpansion: settings?.toolDetailExpansion ?? "auto",
    showEditDiffPreview: settings?.showEditDiffPreview ?? true,
    collapseThinking: settings?.collapseThinking ?? DEFAULT_CHAT_RESPONSE.collapseThinking,
    openLinksInBrowser: settings?.openLinksInBrowser ?? DEFAULT_CHAT_RESPONSE.openLinksInBrowser
  };
}
