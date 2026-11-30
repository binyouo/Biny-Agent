export function readSetting(value: unknown, key?: string): unknown {
  if (key === undefined) return value;
  let current = value;
  for (const part of key.split(".")) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, part)) throw new Error(`Unknown setting: ${key}`);
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export function writeSetting<T extends object>(value: T, key: string, next: unknown): T {
  const result = structuredClone(value);
  const parts = key.split(".");
  if (!parts.length || parts.some((part) => !part || part === "__proto__" || part === "constructor" || part === "prototype")) {
    throw new Error(`Unknown setting: ${key}`);
  }
  const last = parts.pop()!;
  let current: Record<string, unknown> = result as Record<string, unknown>;
  for (const part of parts) {
    if (!Object.hasOwn(current, part) || current[part] === undefined) {
      // 允许为尚未物化的可选嵌套配置段创建中间对象，具体合法性由 configSchema 最终校验。
      Object.defineProperty(current, part, { value: {}, enumerable: true, writable: true, configurable: true });
    }
    const child = current[part];
    if (typeof child !== "object" || child === null || Array.isArray(child)) throw new Error(`Unknown setting: ${key}`);
    current = child as Record<string, unknown>;
  }
  Object.defineProperty(current, last, { value: next, enumerable: true, writable: true, configurable: true });
  return result;
}
