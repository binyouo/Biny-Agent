// 从 src/desktop/protocol.ts 和 src/desktop/bridge/nativeIpc.ts 生成 MyGo 使用的接口定义：
//   internal/desk/protocol_gen.go        各页面共用的 Go 结构
//   internal/desk/testdata/protocol.json 全部请求、推送和类型，Go 测试据此核对每一处调用
// 加 --check 时只比较，不写文件。
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const goFile = "native/mygo-desktop/internal/desk/protocol_gen.go";
const schemaFile = "native/mygo-desktop/internal/desk/testdata/protocol.json";

/**
 * 要生成的 Go 结构。from 是 TS 类型名，可以接字段名和 [] 指向内层类型。
 * 字段类型由 TS 决定；fields 只用来改 Go 名称，或指定 TS 表达不了的 Go 类型（整数、区分未设置的布尔值、保留原文的 JSON、缺少时按零值处理的结构）。
 * 引用了未列出的对象类型的字段不会生成，需要时在这里加上那个类型。
 */
const raw = { type: "json.RawMessage" };
const integer = { type: "int" };
const optionalBool = { type: "*bool" };
const structs = [
  { go: "Project", from: "DesktopProject" },
  { go: "Session", from: "DesktopSessionSummary", doc: "是侧栏和搜索里的一条会话摘要。",
    fields: { hasChildren: optionalBool, fastMode: optionalBool, background: raw, toolSelection: raw } },
  { go: "Personalization", from: "DesktopChatPersonalizationOverride", doc: "是一个会话对记忆的覆盖设置。",
    fields: { useMemories: { type: "Choice" }, contributeMemories: { type: "Choice" } } },
  { go: "MemoryPolicy", from: "MemoryPolicyOutput", doc: "是全局记忆设置。" },
  { go: "SessionRef", from: "DesktopSessionTarget", doc: "唯一指定一个会话。新会话还没有 SessionID，写出时省略。", fields: { sessionId: { omitEmpty: true } } },
  { go: "SessionPage", from: "DesktopSessionTreePage" },
  { go: "PageOptions", from: "DesktopSessionTreePageOptions", doc: "是读取会话分页的条件。", fields: { limit: integer } },
  { go: "DeleteFailure", from: "DesktopSessionDeleteResult.failures[]", embed: "SessionRef" },
  { go: "DeleteResult", from: "DesktopSessionDeleteResult" },
  { go: "MetadataReceipt", from: "DesktopSessionMetadataReceipt", doc: "是重命名、置顶、归档等操作写入后的结果，未提到的字段保持原值。",
    embed: "SessionRef", fields: { metadata: raw } },
  { go: "RuntimeError", from: "DesktopRuntimeError" },
  { go: "ModelCapabilities", from: "ModelCapabilities", fields: { tools: optionalBool } },
  { go: "Model", from: "ModelChoice", doc: "是模型选择器里的一项。",
    fields: { supportsTools: optionalBool, showInPicker: optionalBool, contextWindow: integer, capabilities: { type: "ModelCapabilities" } } },
  { go: "ModelSelection", from: "ModelRuntimeInfo", doc: "是当前生效的模型和推理强度。",
    fields: { modelAlias: { name: "Alias" }, modelLabel: { name: "Label" }, contextWindow: integer } },
  { go: "Connection", from: "DesktopModelConnection" },
  { go: "CapabilityDefaults", from: "DesktopCapabilityDefaults" },
  { go: "Workspace", from: "DesktopWorkspaceSnapshot", doc: "是一个项目的完整快照。",
    fields: { requiresModelConfiguration: { name: "RequiresModel" } } },
  { go: "FontPreference", from: "DesktopFontPreference", fields: { size: { type: "float32" } } },
  { go: "Appearance", from: "DesktopAppearanceSnapshot", doc: "是主题和字体偏好，设置页预览时也用它推送。",
    fields: { themePreference: { name: "Theme" }, fontPreference: { name: "Font" } } },
  { go: "Bootstrap", from: "DesktopBootstrap", doc: "是启动时的全部界面数据。", embed: "Appearance",
    fields: { sidebarWidth: { type: "float32" }, filePanelWidth: { type: "float32" }, personalMain: { type: "*SessionRef" }, chatResponse: raw } },
  { go: "Reference", from: "LocalReferenceResult", doc: "是 @ 引用解析后的内容。" },
  { go: "RemoteDirectoryEntry", from: "DesktopRemoteDirectory.entries[]" },
  { go: "RemoteDirectory", from: "DesktopRemoteDirectory", doc: "是远程主机上的一个目录。" }
];

/** 读出全部请求、推送和它们用到的类型。 */
export function readProtocol(projectRoot = root) {
  const config = path.join(projectRoot, "config", "tsconfig.bridge.json");
  const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config, ts.sys, path.dirname(config));
  const entry = path.join(projectRoot, "src", "desktop", "bridge", "nativeIpc.ts");
  const program = ts.createProgram([entry], options);
  const checker = program.getTypeChecker();
  const exported = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(entry)));
  const declared = (name) => checker.getDeclaredTypeOfSymbol(exported.find((symbol) => symbol.name === name));
  const flags = ts.TypeFlags;
  const types = new Map();
  const owners = new Map();

  const nameOf = (type) => {
    const alias = type.aliasSymbol && !type.aliasTypeArguments?.length ? type.aliasSymbol : undefined;
    const declaredInterface = type.symbol && type.symbol.flags & ts.SymbolFlags.Interface && !checker.getTypeArguments(type).length ? type.symbol : undefined;
    return (alias ?? declaredInterface)?.name;
  };
  const optional = (symbol, flagged) => flagged || checker.getTypeOfSymbol(symbol).types?.some((part) => part.flags & flags.Undefined) ? "?" : "";
  const shape = (type) => {
    if (type.flags & (flags.Any | flags.Unknown)) return "unknown";
    if (type.flags & (flags.Void | flags.Undefined)) return "void";
    if (type.flags & flags.Null) return "null";
    if (type.flags & flags.StringLiteral) return { enum: [type.value] };
    if (type.flags & flags.StringLike) return "string";
    if (type.flags & flags.NumberLike) return "number";
    if (type.flags & flags.BooleanLike) return "boolean";
    if (type.symbol?.name === "Uint8Array") return "bytes";
    const name = nameOf(type);
    if (!name) return structure(type);
    let key = name;
    for (let suffix = 2; types.has(key) && owners.get(key) !== type; suffix += 1) key = `${name}${suffix}`;
    if (!types.has(key)) {
      // 先占位，自引用的类型才不会无限展开。
      owners.set(key, type);
      types.set(key, null);
      types.set(key, structure(type));
    }
    return `#${key}`;
  };
  const structure = (type) => {
    if (type.isUnion()) {
      const parts = type.types.filter((part) => !(part.flags & flags.Undefined));
      const literals = parts.filter((part) => part.flags & flags.StringLiteral).map((part) => part.value);
      const shapes = literals.length ? [{ enum: literals }] : [];
      for (const part of parts) {
        if (part.flags & flags.StringLiteral) continue;
        const next = shape(part);
        if (!shapes.some((known) => JSON.stringify(known) === JSON.stringify(next))) shapes.push(next);
      }
      return shapes.length === 1 ? shapes[0] : { union: shapes };
    }
    if (checker.isArrayType(type) || checker.isTupleType(type)) return { array: shape(checker.getTypeArguments(type)[0] ?? checker.getUnknownType()) };
    const index = checker.getIndexTypeOfType(type, ts.IndexKind.String);
    const properties = checker.getPropertiesOfType(type);
    if (index && !properties.length) return { map: shape(index) };
    const fields = {};
    for (const property of properties) fields[`${property.name}${optional(property, property.flags & ts.SymbolFlags.Optional)}`] = shape(checker.getTypeOfSymbol(property));
    return { fields };
  };

  const requests = {};
  for (const property of checker.getPropertiesOfType(declared("BridgeRequests"))) {
    const signature = checker.getTypeOfSymbol(property).getCallSignatures()[0];
    const result = signature.getReturnType();
    requests[property.name] = {
      params: signature.parameters.map((parameter) => [`${parameter.name}${optional(parameter, checker.isOptionalParameter(parameter.valueDeclaration))}`, shape(checker.getTypeOfSymbol(parameter))]),
      result: shape(checker.getAwaitedType(result) ?? result)
    };
  }
  const events = {};
  for (const property of checker.getPropertiesOfType(declared("BridgeEvents"))) events[property.name] = shape(checker.getTypeOfSymbol(property));
  return { requests, events, types: Object.fromEntries([...types].sort(([left], [right]) => (left < right ? -1 : 1))) };
}

/** 每个请求、推送和类型占一行，改一处只动一行。 */
export function renderSchema(protocol) {
  const lines = (entries) => Object.entries(entries).map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(",\n");
  return `{\n${Object.entries(protocol).map(([section, entries]) => `  ${JSON.stringify(section)}: {\n${lines(entries)}\n  }`).join(",\n")}\n}\n`;
}

export function renderGo(protocol, definitions = structs) {
  const goNames = new Map(definitions.map(({ go, from }) => [`#${from}`, go]));
  const resolve = (shape) => (typeof shape === "string" && shape.startsWith("#") ? resolve(protocol.types[shape.slice(1)]) : shape);
  const locate = (from) => {
    const [name, ...steps] = from.split(".");
    let shape = protocol.types[name];
    if (!shape) throw new Error(`接口定义里没有类型 ${name}。`);
    for (const step of steps) {
      const key = step.replace("[]", "");
      shape = shape.fields[key] ?? shape.fields[`${key}?`];
      if (!shape) throw new Error(`${from} 指向的字段不存在。`);
      if (step.endsWith("[]")) shape = shape.array;
    }
    return shape;
  };
  // 内层匿名对象按来源路径找到对应的 Go 结构。
  const inline = new Map(definitions.filter(({ from }) => from.includes(".")).map(({ go, from }) => [locate(from), go]));
  const goType = (shape) => {
    if (goNames.has(shape)) return goNames.get(shape);
    const plain = resolve(shape);
    if (inline.has(plain)) return inline.get(plain);
    if (plain === "string" || plain?.enum) return "string";
    if (plain === "boolean") return "bool";
    if (plain === "number") return "float64";
    if (plain?.array) return prefixed("[]", plain.array);
    if (plain?.map) return prefixed("map[string]", plain.map);
    if (plain?.union) {
      const rest = plain.union.filter((part) => part !== "null");
      if (rest.length < plain.union.length && rest.length === 1) return prefixed("*", rest[0]);
      if (rest.every((part) => part === "string" || part.enum)) return "string";
    }
    return undefined;
  };
  const prefixed = (prefix, shape) => {
    const inner = goType(shape);
    return inner && `${prefix}${inner}`;
  };

  const blocks = definitions.map(({ go, from, doc, embed, fields: overrides = {} }) => {
    const source = locate(from);
    if (!source.fields) throw new Error(`${from} 不是对象类型。`);
    const embedded = new Set(embed ? Object.keys(locate(definitions.find((definition) => definition.go === embed).from).fields) : []);
    const unused = new Set(Object.keys(overrides));
    const rows = [];
    for (const [key, shape] of Object.entries(source.fields)) {
      if (embedded.has(key)) continue;
      const name = key.replace("?", "");
      const optional = name !== key;
      const override = overrides[name] ?? {};
      unused.delete(name);
      let type = override.type ?? goType(shape);
      if (!type) continue;
      if (optional && !override.type && definitions.some((definition) => definition.go === type)) type = `*${type}`;
      rows.push([override.name ?? goName(name), type, `\`json:"${name}${optional || override.omitEmpty ? ",omitempty" : ""}"\``]);
    }
    if (unused.size) throw new Error(`${from} 没有字段 ${[...unused].join("、")}。`);
    const width = (column) => Math.max(...rows.map((row) => row[column].length));
    const body = rows.map(([name, type, tag]) => `\t${name.padEnd(width(0))} ${type.padEnd(width(1))} ${tag}`);
    return `${doc ? `// ${go} ${doc}\n` : ""}type ${go} struct {\n${embed ? `\t${embed}\n` : ""}${body.join("\n")}\n}\n`;
  });
  return `// Code generated by scripts/generate-mygo-protocol.mjs from src/desktop/protocol.ts; DO NOT EDIT.\n\npackage desk\n\nimport "encoding/json"\n\n${blocks.join("\n")}`;
}

function goName(name) {
  return name.replace(/^./u, (letter) => letter.toUpperCase()).replace(/(Id|Url|Uri|Api)(s?)(?=[A-Z]|$)/gu, (_match, word, plural) => word.toUpperCase() + plural);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const protocol = readProtocol();
  const outputs = [[goFile, renderGo(protocol)], [schemaFile, renderSchema(protocol)]];
  if (process.argv.includes("--check")) {
    const stale = outputs.filter(([file, content]) => {
      try { return readFileSync(path.join(root, file), "utf8") !== content; } catch { return true; }
    });
    if (stale.length) {
      console.error(`${stale.map(([file]) => file).join("、")} 与桌面接口定义不一致，请运行 node scripts/generate-mygo-protocol.mjs。`);
      process.exitCode = 1;
    }
  } else {
    for (const [file, content] of outputs) writeFileSync(path.join(root, file), content);
  }
}
