import { useEffect, useRef, useState } from "react";
import { escapeHtml, highlightFencedCode, highlightWorkspaceFile, languageForFence, languageForPath, type HighlightedCode } from "./syntaxHighlight.js";

const HIGHLIGHT_DEBOUNCE_MS = 300;

export function useHighlightedCode(code: string, language?: string, filePath?: string, isStreaming?: boolean): HighlightedCode {
  const [state, setState] = useState<{ code: string; language?: string; filePath?: string; highlighted: HighlightedCode } | undefined>();
  const lastRequest = useRef(0);

  useEffect(() => {
    let active = true;
    const run = (): void => {
      lastRequest.current = Date.now();
      const request = filePath
        ? highlightWorkspaceFile(filePath, code)
        : highlightFencedCode(code, language);
      request
        .then((highlighted) => {
          if (active) setState({ code, language, filePath, highlighted });
        })
        .catch(() => {});
    };
    const delay = isStreaming === undefined ? HIGHLIGHT_DEBOUNCE_MS : isStreaming ? Math.max(0, 250 - (Date.now() - lastRequest.current)) : 0;
    const timer = delay ? window.setTimeout(run, delay) : undefined;
    if (!delay) run();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [code, language, filePath, isStreaming]);

  if (state && state.code === code && state.language === language && state.filePath === filePath) return state.highlighted;
  if (isStreaming && state && state.language === language && state.filePath === filePath) {
    const previous = state.code.split("\n");
    const current = code.split("\n");
    const colored = state.highlighted.html.split("\n");
    let common = 0;
    while (common < Math.min(previous.length, current.length, colored.length) && previous[common] === current[common]) common++;
    return { html: [...colored.slice(0, common), ...current.slice(common).map(escapeHtml)].join("\n"), language: state.highlighted.language };
  }
  return { html: escapeHtml(code), language: filePath ? languageForPath(filePath) : languageForFence(language) };
}
