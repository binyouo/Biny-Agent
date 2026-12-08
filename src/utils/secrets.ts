import { redactSecrets } from "./redaction.js";

export { redactSecrets } from "./redaction.js";

const protectedCredentialFiles = new Set([
  "config.json",
  ".envrc",
  ".git-credentials",
  ".npmrc",
  ".pypirc",
  ".netrc"
]);

const protectedCredentialDirectories = new Set([
  ".biny",
  ".agent",
  ".ssh",
  ".aws",
  ".azure",
  ".direnv",
  ".gnupg"
]);

export function isProtectedCredentialPath(value: string): boolean {
  // 原地按 '/' 与 '\\' 扫描路径段，避免每次调用做正则替换、split 和 filter 分配。
  let start = 0;
  const length = value.length;
  if (length >= 2 && value.charCodeAt(0) === 46 && (value.charCodeAt(1) === 47 || value.charCodeAt(1) === 92)) {
    start = 2;
  }
  let lastSegment = "";
  let segStart = start;
  for (let index = start; index <= length; index += 1) {
    if (index === length || value.charCodeAt(index) === 47 || value.charCodeAt(index) === 92) {
      if (index > segStart) {
        const segment = value.slice(segStart, index);
        if (protectedCredentialDirectories.has(segment)) return true;
        lastSegment = segment;
      }
      segStart = index + 1;
    }
  }
  return lastSegment === ".env"
    || lastSegment.startsWith(".env.")
    || lastSegment.startsWith("config.json.")
    || protectedCredentialFiles.has(lastSegment);
}

export interface SensitiveValueRedactionOptions {
  context?: "mcp-result";
}

export function redactSensitiveValue(value: unknown, options: SensitiveValueRedactionOptions = {}): unknown {
  return redactSensitiveValueInternal(value, new WeakSet<object>(), options.context);
}

function redactSensitiveValueInternal(value: unknown, ancestors: WeakSet<object>, context?: "mcp-result"): unknown {
  if (typeof value === "string") return context ? value : redactSecrets(value);
  if (typeof value !== "object" || value === null) return value;
  if (ancestors.has(value)) return "[circular]";

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((entry) => redactSensitiveValueInternal(entry, ancestors, context));
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
      return [key, !context && isSensitiveFieldName(key) ? "[redacted]" : redactSensitiveValueInternal(entry, ancestors, context)];
    }));
  } finally {
    ancestors.delete(value);
  }
}

export function isSensitiveFieldName(value: string): boolean {
  const normalized = value.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
  return normalized === "authorization"
    || normalized === "proxyauthorization"
    || normalized === "cookie"
    || normalized === "setcookie"
    || normalized === "token"
    || normalized === "secret"
    || normalized === "password"
    || normalized === "passwd"
    || normalized === "credential"
    || normalized === "credentials"
    || normalized.endsWith("apikey")
    || normalized.endsWith("token")
    || normalized.endsWith("secret")
    || normalized.endsWith("secretkey")
    || normalized.endsWith("privatekey")
    || normalized.endsWith("password");
}
