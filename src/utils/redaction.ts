export function redactSecrets(value: string): string {
  if (!value) return value;
  if (value.includes("-----BEGIN ")) {
    const beginPattern = /-----BEGIN [^-\r\n]*PRIVATE KEY-----/g;
    const endPattern = /-----END [^-\r\n]*PRIVATE KEY-----/g;
    let parts: string[] | undefined;
    let offset = 0;
    let begin: RegExpExecArray | null;
    while ((begin = beginPattern.exec(value)) !== null) {
      endPattern.lastIndex = beginPattern.lastIndex;
      const end = endPattern.exec(value);
      if (end === null) break;
      parts ??= [];
      parts.push(value.slice(offset, begin.index), "[redacted private key]");
      offset = endPattern.lastIndex;
      beginPattern.lastIndex = offset;
    }
    if (parts) {
      parts.push(value.slice(offset));
      value = parts.join("");
    }
  }
  value = value
    .replace(/\b(?:sk|rk|pk|ghp|github_pat|AIza|AKIA)[-_A-Za-z0-9]{8,}\b/g, "[redacted]")
    .replace(/\bBearer\s+[^\s,;；，、]+/gi, "Bearer [redacted]")
    .replace(/((?:aws_secret_access_key|_authToken)\s*[:=]\s*)([^\s,;；，、]+)/gi, "$1[redacted]")
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password)\s*[:=]\s*)([^\s,;；，、]+)/gi, "$1[redacted]");

  if (!value.includes(":") || (!value.includes('"') && !value.includes("'"))) return value;
  const legacyQuotedPattern = /(["'](?:apiKey|api_key|accessToken|access_token|refreshToken|refresh_token|token|secret|password)["']\s*:\s*["'])([^"']*)(["'])/gi;
  const completeQuotedPattern = /(["'](?:apiKey|api_key|accessToken|access_token|refreshToken|refresh_token|token|secret|password)["']\s*:\s*)("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')/gi;
  const legacySpans: [number, number][] = [];
  const completeSpans: [number, number][] = [];
  let quoted: RegExpExecArray | null;
  while ((quoted = legacyQuotedPattern.exec(value)) !== null) {
    legacySpans.push([quoted.index + quoted[1]!.length, quoted.index + quoted[0].length - 1]);
  }
  while ((quoted = completeQuotedPattern.exec(value)) !== null) {
    completeSpans.push([quoted.index + quoted[1]!.length + 1, quoted.index + quoted[0].length - 1]);
  }
  if (legacySpans.length === 0 && completeSpans.length === 0) return value;
  const quotedParts: string[] = [];
  let legacyIndex = 0;
  let completeIndex = 0;
  let spanStart = -1;
  let spanEnd = 0;
  let offset = 0;
  while (legacyIndex < legacySpans.length || completeIndex < completeSpans.length) {
    const span = completeIndex >= completeSpans.length
      || legacyIndex < legacySpans.length && legacySpans[legacyIndex]![0] <= completeSpans[completeIndex]![0]
      ? legacySpans[legacyIndex++]! : completeSpans[completeIndex++]!;
    if (spanStart >= 0 && span[0] <= spanEnd) {
      if (span[1] > spanEnd) spanEnd = span[1];
    } else {
      if (spanStart >= 0) {
        quotedParts.push(value.slice(offset, spanStart), "[redacted]");
        offset = spanEnd;
      }
      [spanStart, spanEnd] = span;
    }
  }
  if (spanStart >= 0) {
    quotedParts.push(value.slice(offset, spanStart), "[redacted]");
    offset = spanEnd;
  }
  quotedParts.push(value.slice(offset));
  return quotedParts.join("");
}
