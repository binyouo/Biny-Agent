import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";

/** 会话事件的校验用到的源文件。schema 里的规则函数多于这里找到的时，测试失败，要把它所在的文件加进来。 */
const files = ["src/session/events.ts", "src/session/contextSchema.ts", "src/session/toolOptimization.ts", "src/session/runtimeEvent.ts", "src/tools/file/fileChange.ts"] as const;
export type RuleSourceFile = typeof files[number];
/** 不是写在 schema 里的校验：快速路径和它的入口，以及 runtime。 */
const validators: [file: RuleSourceFile, name: string][] = [["src/session/events.ts", "validateSessionEvent"], ["src/session/runtimeEvent.ts", "validateRuntimeEventRecord"]];
/** 内容由 fields.json 代表，不取源码。 */
const describedByManifest = new Set(["sessionEventSchema"]);
const ruleMethods = new Set(["refine", "superRefine", "check"]);

export const ruleSource = (file: RuleSourceFile | SummarySourceFile | MessageSourceFile) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

/** 摘要里校验之外的部分：分行、逐行解析、挑选事件、汇总和两种消息的清理。同一个文件里被引用的函数和常量一起算。 */
const summaryEntries = {
  "src/session/events.ts": ["summarizeSessionLines", "summarizeSessionEvents", "parseSessionEventsWithPrefix"],
  "src/session/limits.ts": ["readSessionEventLines"],
  "src/session/publicMessage.ts": ["publicUserMessage", "publicAssistantMessage"]
} as const;
export type SummarySourceFile = keyof typeof summaryEntries;
/** 事件的校验另由 eventRuleHashes 和 fields.json 固定；一次读多少字节不影响结果。 */
const notInSummary = new Set(["validateSessionEvent", "sessionReadChunkBytes"]);

/** 上面那些函数的源码哈希，注释和空白不算。Go 的 session.summary 逐条照着它们实现。 */
export function summarySourceHashes(read: (file: SummarySourceFile) => string = ruleSource): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const file of Object.keys(summaryEntries) as SummarySourceFile[]) {
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    const printer = ts.createPrinter({ removeComments: true });
    const declarations = topLevelDeclarations(source);
    const add = (name: string): void => {
      const key = `${file} ${name}`;
      const node = declarations.get(name);
      if (!node) throw new Error(`${file} 里没有 ${name}`);
      if (Object.hasOwn(hashes, key)) return;
      hashes[key] = createHash("sha256").update(printer.printNode(ts.EmitHint.Unspecified, node, source)).digest("hex");
      const visit = (child: ts.Node): void => {
        if (isReference(child) && declarations.has(child.text) && !notInSummary.has(child.text)) add(child.text);
        ts.forEachChild(child, visit);
      };
      visit(node);
    };
    for (const name of summaryEntries[file]) add(name);
  }
  return Object.fromEntries(Object.entries(hashes).sort(([left], [right]) => left < right ? -1 : 1));
}

/** 会话消息分页里决定「有哪些消息、各由哪几行构成」的部分：历史检查、消息树、投影、逐行解析和页的起点。 */
const messageEntries = {
  "src/session/events.ts": ["parseSessionEventsWithPrefix", "readCompleteSessionEvents"],
  "src/session/inspection.ts": ["pageStart"],
  "src/session/limits.ts": ["readSessionEventLines", "maxSessionEvents"],
  "src/session/messageTree.ts": ["sessionMessageTree", "activeSessionEventsForPath"],
  "src/session/replay.ts": ["replaySessionEvents"],
  "src/session/runtimeEvent.ts": ["validateRuntimeEventStream"]
} as const;
export type MessageSourceFile = keyof typeof messageEntries;
/** 事件的校验另由 eventRuleHashes 固定；检查点、上下文状态和用量不影响分页；后三个只在 TypeScript 里由来源行拼消息。 */
const notInMessages = new Set([
  "validateSessionEvent", "sessionReadChunkBytes", "contextCheckpointPath", "latestContextCheckpoint", "applyContextCheckpoint", "latestContextState", "sessionUsage", "sessionModelRequests",
  "userTextMessage", "toolCallsMessage", "toolResultMessage"
]);

/** 上面那些函数的源码哈希。按记号计算，只改注释、空白或换行时不变。 */
export function messageSourceHashes(read: (file: MessageSourceFile) => string = ruleSource): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const file of Object.keys(messageEntries) as MessageSourceFile[]) {
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    const declarations = topLevelDeclarations(source);
    const add = (name: string): void => {
      const key = `${file} ${name}`;
      const node = declarations.get(name);
      if (!node) throw new Error(`${file} 里没有 ${name}`);
      if (Object.hasOwn(hashes, key)) return;
      hashes[key] = createHash("sha256").update(tokens(node, source).join("\n")).digest("hex");
      const visit = (child: ts.Node): void => {
        if (isReference(child) && declarations.has(child.text) && !notInMessages.has(child.text)) add(child.text);
        ts.forEachChild(child, visit);
      };
      visit(node);
    };
    for (const name of messageEntries[file]) add(name);
  }
  return Object.fromEntries(Object.entries(hashes).sort(([left], [right]) => left < right ? -1 : 1));
}

/** 语法树的叶子，不含注释和空白。 */
function tokens(node: ts.Node, source: ts.SourceFile): string[] {
  if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return [];
  const children = node.getChildren(source);
  return children.length ? children.flatMap(child => tokens(child, source)) : [node.getText(source)].filter(Boolean);
}

function topLevelDeclarations(source: ts.SourceFile): Map<string, ts.Node> {
  const declarations = new Map<string, ts.Node>();
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) declarations.set(statement.name.text, statement);
    if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name)) declarations.set(declaration.name.text, declaration);
  }
  return declarations;
}

/** 属性名不是引用。 */
function isReference(node: ts.Node): node is ts.Identifier {
  return ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node);
}

/**
 * 会话事件的每个规则函数和手写校验的源码哈希，写进契约目录的 schema/rules.json。
 * 清单只能看到规则的报错文字，函数的内容变了看不出来，所以另外固定源码。
 * 取自 TypeScript 的语法树而不是函数的 toString：后者是 esbuild 转换过的。注释不算，同一个文件里被引用的函数和常量一起算。
 */
export function eventRuleHashes(read: (file: RuleSourceFile) => string = ruleSource): { hashes: Record<string, string>; schemaRules: number } {
  const hashes: Record<string, string> = {};
  let schemaRules = 0;
  for (const file of files) {
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    const printer = ts.createPrinter({ removeComments: true });
    const declarations = topLevelDeclarations(source);
    const add = (name: string, node: ts.Node): void => {
      const key = `${file} ${name}`;
      if (Object.hasOwn(hashes, key)) throw new Error(`${key} 重复`);
      hashes[key] = createHash("sha256").update(printer.printNode(ts.EmitHint.Unspecified, node, source)).digest("hex");
      addReferences(node);
    };
    const addReferences = (node: ts.Node): void => {
      if (isReference(node)) {
        const target = declarations.get(node.text);
        if (target && !describedByManifest.has(node.text) && !Object.hasOwn(hashes, `${file} ${node.text}`)) add(node.text, target);
      }
      ts.forEachChild(node, addReferences);
    };
    const counts = new Map<string, number>();
    const findRules = (node: ts.Node, owner: string): void => {
      const name = ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.parent.parent.parent === source ? node.name.text : owner;
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ruleMethods.has(node.expression.name.text)) {
        const [rule] = node.arguments;
        // 传名字时看不到内容。
        if (!rule || !ts.isArrowFunction(rule) && !ts.isFunctionExpression(rule)) throw new Error(`${file}: ${name}.${node.expression.name.text} 的规则要直接写成函数`);
        const label = `${name}.${node.expression.name.text}`;
        const count = (counts.get(label) ?? 0) + 1;
        counts.set(label, count);
        schemaRules += 1;
        add(count === 1 ? label : `${label}#${String(count)}`, rule);
      }
      ts.forEachChild(node, child => { findRules(child, name); });
    };
    findRules(source, "");
    for (const [where, name] of validators) {
      if (where !== file) continue;
      const target = declarations.get(name);
      if (!target) throw new Error(`${file} 里没有 ${name}`);
      add(name, target);
    }
  }
  return { hashes: Object.fromEntries(Object.entries(hashes).sort(([left], [right]) => left < right ? -1 : 1)), schemaRules };
}
