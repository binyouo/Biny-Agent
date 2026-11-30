import path from "node:path";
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
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//, "");
  const segments = normalized.split("/").filter(Boolean);
  const fileName = path.posix.basename(normalized);
  return fileName === ".env"
    || fileName.startsWith(".env.")
    || fileName.startsWith("config.json.")
    || segments.some((segment) => protectedCredentialDirectories.has(segment))
    || protectedCredentialFiles.has(fileName);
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
