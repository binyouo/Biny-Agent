export type BinyDeepLink =
  | { kind: "compose"; text: string }
  | { kind: "settings" }
  | { kind: "session"; sessionId: string };

export function parseBinyDeepLink(url: string): BinyDeepLink | undefined {
  if (!url.startsWith("biny://")) return undefined;
  const rest = url.slice("biny://".length);
  if (rest === "settings") return { kind: "settings" };
  const queryIndex = rest.indexOf("?");
  const path = queryIndex === -1 ? rest : rest.slice(0, queryIndex);
  const params = new URLSearchParams(queryIndex === -1 ? "" : rest.slice(queryIndex + 1));
  if (path === "compose") {
    const text = (params.get("text") ?? "").trim();
    return text ? { kind: "compose", text } : undefined;
  }
  if (path === "session") {
    const sessionId = params.get("s")?.trim();
    return sessionId ? { kind: "session", sessionId } : undefined;
  }
  return undefined;
}

type DeepLinkHandler = (url: string) => void;

let handler: DeepLinkHandler | undefined;

export function setDeepLinkHandler(value: DeepLinkHandler | undefined): void {
  handler = value;
}

export function openDeepLink(url: string): void {
  handler?.(url);
}
