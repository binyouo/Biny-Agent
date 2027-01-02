import type { z } from "zod";

/**
 * 把一个 zod schema 写成“路径 -> 规则”的清单，写法见 fixtures/go-contract/search-projection/README.txt 第十二节。
 * 整个会话事件还用到另外几种，写法见 session-summary/README.txt 第九节：交集的两边是 /1 和 /2，联合的每一种是 <值>，record 的值是 {}。
 * 只认识这些规则；遇到别的就抛出，不能把看不懂的规则当成没有规则。
 * customChecks 收集遇到的 refine 和 superRefine，用来核对它们的源码都已登记。
 */
export function describeSchema(schema: z.core.$ZodType, path: string, customChecks = new Set<unknown>()): Record<string, string> {
  const fields: Record<string, string> = {};
  const visit = (type: z.core.$ZodType, at: string, optional: string): void => {
    const { def } = (type as z.core.$ZodTypes)._zod;
    if (def.type === "optional" || def.type === "default") return visit(def.innerType, at, "optional ");
    for (const check of def.checks ?? []) if (check._zod.def.check === "custom") customChecks.add(check);
    const checks = (def.checks ?? []).map(check => describeCheck(check, at)).join("");
    const add = (rule: string): void => { fields[at] = `${optional}${rule}${checks}`; };
    switch (def.type) {
      case "object": {
        // 不认识的键：passthrough 保留，缺省丢掉，两种都不影响校验结果。strict 和带规则的 catchall 会影响。
        const others = def.catchall && (def.catchall as z.core.$ZodTypes)._zod.def.type;
        if (others !== undefined && others !== "unknown" && others !== "never") throw new Error(`${at}: unknown keys are validated as ${others}`);
        add(others === "never" ? "strict object" : "object");
        for (const [key, value] of Object.entries(def.shape)) visit(value, `${at}.${key}`, "");
        return;
      }
      case "array":
        add("array");
        return visit(def.element, `${at}[]`, "");
      case "enum": return add(`enum ${Object.values(def.entries).join("|")}`);
      case "literal": return add(`literal ${def.values.map(value => JSON.stringify(value)).join("|")}`);
      case "union": {
        const { discriminator } = def as z.core.$ZodDiscriminatedUnionDef;
        if (discriminator === undefined) throw new Error(`${at}: schema type union is not described`);
        const options = def.options.map(option => {
          const tag = ((option as z.core.$ZodObject)._zod.def.shape[discriminator] as z.core.$ZodTypes | undefined)?._zod.def;
          if (tag?.type !== "literal" || tag.values.length !== 1) throw new Error(`${at}: union option without a single literal ${discriminator}`);
          return [String(tag.values[0]), option] as const;
        });
        add(`union by ${discriminator} ${options.map(([value]) => value).join("|")}`);
        for (const [value, option] of options) visit(option, `${at}<${value}>`, "");
        return;
      }
      case "intersection":
        add("intersection");
        visit(def.left, `${at}/1`, "");
        return visit(def.right, `${at}/2`, "");
      case "record": {
        const key = (def.keyType as z.core.$ZodTypes)._zod.def;
        if (key.type !== "string" || key.checks?.length) throw new Error(`${at}: record keys are validated`);
        add("record");
        return visit(def.valueType, `${at}{}`, "");
      }
      case "unknown": case "string": case "number": case "boolean": return add(def.type);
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
    case "custom" as never: {
      const { error } = def as { error?: (issue: unknown) => unknown };
      return error ? `, refine "${String(error({}))}"` : ", refine";
    }
  }
  throw new Error(`${at}: check ${def.check} is not described`);
}
