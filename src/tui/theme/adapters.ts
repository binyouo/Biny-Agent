import type { EditorTheme, MarkdownTheme, SelectListTheme, SettingsListTheme } from "@earendil-works/pi-tui";
import { getTheme } from "./theme.js";
import type { ThemeBg, ThemeColor } from "./tokens.js";

export const theme = {
  fg: (token: ThemeColor, text: string): string => getTheme().fg(token, text),
  bg: (token: ThemeBg, text: string): string => getTheme().bg(token, text),
  bold: (text: string): string => getTheme().bold(text),
  italic: (text: string): string => getTheme().italic(text),
  underline: (text: string): string => getTheme().underline(text),
  strikethrough: (text: string): string => getTheme().strikethrough(text),
  inverse: (text: string): string => getTheme().inverse(text),
  color: (token: ThemeColor) => (text: string): string => getTheme().fg(token, text),
  background: (token: ThemeBg) => (text: string): string => getTheme().bg(token, text),
  thinkingBorder: (level: string | undefined) => getTheme().thinkingBorder(level)
};

export function markdownTheme(): MarkdownTheme {
  return {
    heading: (text) => theme.fg("mdHeading", text),
    link: (text) => theme.fg("mdLink", text),
    linkUrl: (text) => theme.fg("mdLinkUrl", text),
    code: (text) => theme.fg("mdCode", text),
    codeBlock: (text) => theme.fg("mdCodeBlock", text),
    codeBlockBorder: (text) => theme.fg("mdCodeBlockBorder", text),
    quote: (text) => theme.fg("mdQuote", text),
    quoteBorder: (text) => theme.fg("mdQuoteBorder", text),
    hr: (text) => theme.fg("mdHr", text),
    listBullet: (text) => theme.fg("mdListBullet", text),
    bold: (text) => theme.bold(text),
    italic: (text) => theme.italic(text),
    underline: (text) => theme.underline(text),
    strikethrough: (text) => theme.strikethrough(text),
    highlightCode: (code) => code.split("\n").map((line) => theme.fg("mdCodeBlock", line))
  };
}

export function selectListTheme(): SelectListTheme {
  return {
    selectedPrefix: (text) => theme.fg("accent", text),
    selectedText: (text) => theme.bg("selectedBg", theme.fg("text", theme.bold(text))),
    description: (text) => theme.fg("muted", text),
    scrollInfo: (text) => theme.fg("muted", text),
    noMatch: (text) => theme.fg("muted", text)
  };
}

export function editorTheme(): EditorTheme {
  return {
    borderColor: (text) => theme.fg("borderMuted", text),
    selectList: selectListTheme()
  };
}

export function settingsListTheme(): SettingsListTheme {
  return {
    label: (text, selected) => (selected ? theme.fg("accent", text) : text),
    value: (text, selected) => (selected ? theme.fg("accent", text) : theme.fg("muted", text)),
    description: (text) => theme.fg("dim", text),
    cursor: theme.fg("accent", "→ "),
    hint: (text) => theme.fg("dim", text)
  };
}
