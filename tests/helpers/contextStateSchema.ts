import type { z } from "zod";

/**
 * 把一个 zod schema 写成“路径 -> 规则”的清单，写法见 fixtures/go-contract/search-projection/README.txt 第十二节。
 * 只认识清单里已有的几种规则；遇到别的就抛出，不能把看不懂的规则当成没有规则。
 */
export function describeSchema(schema: z.core.$ZodType, path: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const visit = (type: z.core.$ZodType, at: string, optional: string): void => {
    const { def } = (type as z.core.$ZodTypes)._zod;
    if (def.type === "optional" || def.type === "default") return visit(def.innerType, at, "optional ");
    const checks = (def.checks ?? []).map(check => describeCheck(check, at)).join("");
    const add = (rule: string): void => { fields[at] = `${optional}${rule}${checks}`; };
    switch (def.type) {
      case "object": {
        // 不认识的键：passthrough 保留，缺省丢掉，两种都不影响校验结果。strict 和带规则的 catchall 会影响。
        const others = def.catchall && (def.catchall as z.core.$ZodTypes)._zod.def.type;
        if (others !== undefined && others !== "unknown") throw new Error(`${at}: unknown keys are validated as ${others}`);
        add("object");
        for (const [key, value] of Object.entries(def.shape)) visit(value, `${at}.${key}`, "");
        return;
      }
      case "array":
        add("array");
        return visit(def.element, `${at}[]`, "");
      case "enum": return add(`enum ${Object.values(def.entries).join("|")}`);
      case "literal": return add(`literal ${def.values.map(value => JSON.stringify(value)).join("|")}`);
      case "string": case "number": case "boolean": return add(def.type);
      default: throw new Error(`${at}: schema type ${def.type} is not described`);
    }
  };
  visit(schema, path, "");
  return fields;
}

function describeCheck(check: z.core.$ZodCheck<never>, at: string): string {
  const { def } = (check as unknown as z.core.$ZodChecks)._zod;
  switch (def.check) {
    case "greater_than": return `, ${def.inclusive ? ">=" : ">"} ${String(def.value)}`;
    case "less_than": return `, ${def.inclusive ? "<=" : "<"} ${String(def.value)}`;
    case "min_length": return `, length >= ${String(def.minimum)}`;
    case "number_format": return `, ${def.format}`;
    case "string_format": if (def.format === "regex") return `, ${String((def as z.core.$ZodCheckRegexDef).pattern)}`; break;
    // refine 的函数看不到内容，用它的报错文字代表；行为由样例核对。
    case "custom" as never: return `, refine "${String((def as { error?: (issue: unknown) => unknown }).error?.({}))}"`;
  }
  throw new Error(`${at}: check ${def.check} is not described`);
}
