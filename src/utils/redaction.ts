export function redactSecrets(value: string): string {
  if (!value) return value;
  if (value.length >= 256) {
    // 整串都是 base64 的是图片、推理签名和加密内容，不是文字。改动一个字符就会损坏，不能按文字替换。
    // 只找第一个别的字符，不用一条正则匹配整串，几兆的内容会让它回溯溢出。
    const end = value.search(/[^\w+/-]/);
    if (end < 0 || end >= value.length - 2 && value.endsWith("=")) return value;
  }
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
    // 前缀后必须有分隔符，否则 skipLibCheck、skill-creator 这类普通单词也会被抹掉。pk_order_items 这类全小写的标识符同理。
    .replace(/\b(?:(?:sk|rk|pk)(?:-|_(?=\w*[A-Z\d]))|ghp_|github_pat_|AIza|AKIA)[-\w]{8,}\b/g, "[redacted]")
    .replace(/\bBearer\s+(?!\$\{)[^\s,;；，、]+/gi, "Bearer [redacted]")
    .replace(/((?:aws_secret_access_key|_authToken)\s*[:=]\s*)([^\s,;；，、]+)/gi, "$1[redacted]")
    // 代码里的比较、箭头函数、类型、字面量和模板变量不是秘密，抹掉后保存下来的代码就读不懂了。
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password)\s*(?::(?!:)=?|=(?![=>]))\s*)(?!(?:string|str|number|boolean|bool|undefined|null|none|true|false|unknown|any|await|new)(?:[\s,;)\]}>|?[]|$)|process\.env\.|\$\{)([^\s,;；，、]+)/gi, "$1[redacted]");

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
