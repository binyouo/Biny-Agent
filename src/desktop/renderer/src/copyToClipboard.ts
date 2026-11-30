export async function copyToClipboard(text: string, options: { preserveNonBreakingSpaces?: boolean } = {}): Promise<boolean> {
  const value = options.preserveNonBreakingSpaces ? text : text.replace(/\u00a0/g, " ");
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {}
  try {
    const el = document.createElement("textarea");
    el.value = value;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.top = "0";
    el.style.left = "0";
    el.style.width = "1px";
    el.style.height = "1px";
    el.style.padding = "0";
    el.style.border = "0";
    el.style.opacity = "0";
    document.body.appendChild(el);
    const previousFocus = document.activeElement as HTMLElement | null;
    let ok: boolean;
    try {
      el.focus();
      el.select();
      el.setSelectionRange(0, value.length);
      ok = document.execCommand("copy");
    } finally {
      try {
        if (document.activeElement === el && previousFocus?.isConnected && typeof previousFocus.focus === "function") {
          previousFocus.focus({ preventScroll: true });
        }
      } catch {}
      document.body.removeChild(el);
    }
    return ok;
  } catch {
    return false;
  }
}
