/**
 * Source-selected pure redaction/schema regression, not a storage integration test.
 * Never imports recorder/events/secrets modules or constructs a recorder/Host.
 * Trusted host bindings are node:util.isDeepStrictEqual and the installed Zod library;
 * VM deadlines and the reviewed AST closure are guardrails, not a security sandbox.
 * Run under an outer process watchdog as well (including source parsing/type stripping).
 * Candidate-only safety policy checks for the NEW optional field: the baseline has no
 * toolCallPersistence helper, so this fixture must not run against that baseline or
 * be described as demonstrating a preexisting privacy leak. The separate conversion
 * fixture demonstrates the original metadata loss. No baseline overlay/fallback/skip.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { createContext, Script } from "node:vm";
import ts from "typescript";
import { z } from "zod";

// This optional harness selector is a repository path, never credential/config data.
const root = process.env.BINY_TOOL_METADATA_SOURCE_ROOT ?? process.cwd();
const directCalls = new Set(["matchesWireArguments", "keys", "redactSensitiveValueInternal", "redactSecrets", "isSensitiveFieldName", "redactSensitiveValue", "isDeepStrictEqual", "redactToolCallForPersistence", "redactBrowserToolCall", "redactBrowserToolArguments"]);
const methods: Readonly<Record<string, readonly string[]>> = {
  JSON: ["parse", "stringify"], json: ["replace"], message: ["map", "every"], messages: ["map"], value: ["map", "replace", "slice"], normalized: ["endsWith"],
  ancestors: ["has", "add", "delete"], Array: ["isArray"],
  Object: ["entries", "fromEntries", "map"],
  beginPattern: ["exec"], endPattern: ["exec"], legacyQuotedPattern: ["exec"], completeQuotedPattern: ["exec"],
  parts: ["push", "join"], legacySpans: ["push"], completeSpans: ["push"], quotedParts: ["push", "join"],
  z: ["object", "literal", "string", "unknown", "record", "boolean", "optional", "passthrough"],
};
function receiverRoot(expression: ts.Expression): string {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)
    || ts.isCallExpression(expression)) return receiverRoot(expression.expression);
  return "<unreviewed>";
}
function select(relative: string, names: readonly string[]): string {
  const file = path.join(root, relative);
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  return names.map(name => {
    const matches = source.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name
      || ts.isVariableStatement(node) && node.declarationList.declarations.length === 1
        && node.declarationList.declarations[0]!.name.getText(source) === name);
    assert.equal(matches.length, 1, `unique selected declaration: ${name}`);
    const declaration = matches[0]!;
    let regexCount = 0;
    function audit(node: ts.Node): void {
      assert.ok(!ts.isImportDeclaration(node) && !ts.isImportEqualsDeclaration(node)
        && !ts.isAwaitExpression(node) && !ts.isYieldExpression(node)
        && !ts.isTaggedTemplateExpression(node) && !ts.isClassDeclaration(node));
      if (ts.isIdentifier(node)) assert.ok(!["process", "globalThis", "require", "eval", "Function", "fetch", "constructor", "__proto__", "prototype"].includes(node.text));
      if (ts.isRegularExpressionLiteral(node)) {
        regexCount++;
        assert.ok(name === "redactSecrets" || name === "isSensitiveFieldName" || name === "matchesWireArguments", "regex literals only in actual pure redactors");
      }
      if (ts.isNewExpression(node)) assert.ok(ts.isIdentifier(node.expression)
        && node.expression.text === "WeakSet" && name === "redactSensitiveValue", "only reviewed WeakSet constructor");
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isIdentifier(callee)) assert.ok(directCalls.has(callee.text), `unreviewed direct call: ${callee.text}`);
        else {
          assert.ok(ts.isPropertyAccessExpression(callee), "computed or dynamic call rejected");
          const receiver = receiverRoot(callee.expression);
          // isSensitiveFieldName's string normalization is the only toLowerCase chain.
          assert.ok(methods[receiver]?.includes(callee.name.text)
            || name === "isSensitiveFieldName" && receiver === "value" && callee.name.text === "toLowerCase",
          `unreviewed method: ${receiver}.${callee.name.text}`);
        }
      }
      ts.forEachChild(node, audit);
    }
    audit(declaration);
    assert.equal(regexCount, name === "redactSecrets" ? 8 : name === "isSensitiveFieldName" || name === "matchesWireArguments" ? 1 : 0);
    return declaration.getText(source).replace(/^export\s+/u, "");
  }).join("\n");
}
const selected = [
  select("src/utils/redaction.ts", ["redactSecrets"]),
  select("src/utils/secrets.ts", ["redactSensitiveValue", "redactSensitiveValueInternal", "isSensitiveFieldName"]),
  select("src/session/toolCallPersistence.ts", ["matchesWireArguments", "redactToolCallForPersistence"]),
  select("src/session/toolArgumentRedaction.ts", ["redactBrowserToolArguments", "redactBrowserToolCall"]),
  select("src/session/recorder.ts", ["redactAgentMessage"]),
  select("src/session/events.ts", ["agentToolCallContentSchema"]),
].join("\n");
const context = createContext({ isDeepStrictEqual, z }, { codeGeneration: { strings: false, wasm: false } });
new Script(stripTypeScriptTypes(selected, { mode: "strip" })).runInContext(context, { timeout: 1000 });

interface Part {
  type: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  invalid?: boolean;
  geminiArgumentsJson?: string;
  text?: string;
  providerMetadata?: Record<string, unknown>;
}
interface Message {
  role: string;
  content: Part[];
  toolCallId?: string;
  toolName?: string;
  details?: unknown;
  isError?: boolean;
  timestamp?: number;
  stopReason?: string;
}
interface Redacted {
  output: Message[];
  unchangedInput: boolean;
  ownMetadata: boolean[][];
}
function invoke<T>(body: string, input: unknown): T {
  // JSON construction inside the realm keeps strict structural equality meaningful.
  // Only synthetic data crosses this boundary, never callbacks/host object prototypes.
  Object.assign(context, { inputJSON: JSON.stringify(input) });
  const encoded: unknown = new Script(`(() => { const input = JSON.parse(inputJSON); ${body} })()`)
    .runInContext(context, { timeout: 1000 });
  assert.equal(typeof encoded, "string");
  return JSON.parse(encoded as string) as T;
}
function redact(messages: Message[]): Redacted {
  const before = structuredClone(messages);
  const result = invoke<Redacted>(`
    const before = JSON.stringify(input);
    const output = input.map(message => redactAgentMessage(message));
    return JSON.stringify({output, unchangedInput: before === JSON.stringify(input),
      ownMetadata: output.map(message => message.content.map(part => Object.hasOwn(part, 'providerMetadata')))
    });`, messages);
  assert.equal(result.unchangedInput, true, "actual selected functions must not mutate VM input");
  assert.deepEqual(messages, before, "host fixture remains unchanged");
  return result;
}
const metadata = { google: { thoughtSignature: "fixture-opaque-signature" }, fixtureVendor: { nested: ["safe", { marker: 3 }] } };
function call(args: Record<string, unknown>, extra: Partial<Part> = {}): Part {
  return { type: "toolCall", id: "fixture-call", name: "inspect", arguments: args, invalid: true, ...extra };
}
function history(part: Part): Message[] {
  return [
    { role: "assistant", content: [part], timestamp: 123, stopReason: "tool-calls" },
    { role: "toolResult", toolCallId: "fixture-call", toolName: "inspect", content: [{ type: "text", text: "fixture done" }], details: { count: 1 }, isError: false },
  ];
}
function assertPair(result: Redacted, expectedArguments: Record<string, unknown>): void {
  assert.deepEqual(result.output.map(message => message.role), ["assistant", "toolResult"]);
  const part = result.output[0]!.content[0]!;
  assert.equal(part.id, "fixture-call");
  assert.equal(part.name, "inspect");
  assert.equal(part.invalid, true);
  assert.deepEqual(part.arguments, expectedArguments);
  assert.equal(result.output[0]!.timestamp, 123);
  assert.equal(result.output[0]!.stopReason, "tool-calls");
  assert.deepEqual(result.output[1], history(call({}))[1]);
  assert.equal(result.output[1]!.toolCallId, part.id);
}

test("unchanged metadata survives structural comparison with real default-redactor copies", () => {
  const args = { nested: { values: [1, false, null, "ordinary"] } };
  const result = redact(history(call(args, { providerMetadata: metadata })));
  assertPair(result, args);
  assert.deepEqual(result.output[0]!.content[0]!.providerMetadata, metadata);
  assert.deepEqual(result.ownMetadata[0], [true]);
});

test("redacted arguments omit metadata but preserve sanitized call and matching result", () => {
  const result = redact(history(call({ nested: { password: "fixture-value", count: 2 } }, { providerMetadata: metadata })));
  assertPair(result, { nested: { password: "[redacted]", count: 2 } });
  assert.deepEqual(result.ownMetadata[0], [false]);
  assert.equal(result.output[0]!.content[0]!.providerMetadata, undefined);
});

test("redacted metadata omits the entire record, not merely the changed provider field", () => {
  const result = redact(history(call({ count: 2 }, {
    providerMetadata: { ...metadata, fixtureVendor: { apiKey: "fixture-value", marker: "safe" } },
  })));
  assertPair(result, { count: 2 });
  assert.deepEqual(result.ownMetadata[0], [false]);
  assert.equal(result.output[0]!.content[0]!.providerMetadata, undefined);
});

test("opaque signature values still pass through real default text redaction", () => {
  const result = redact(history(call({}, {
    providerMetadata: { fixtureVendor: { signature: "password=fixture-value" } },
  })));
  assertPair(result, {});
  assert.deepEqual(result.ownMetadata[0], [false]);
});

test("old missing metadata preserves exact old call shape, while empty record stays present", () => {
  const old = history(call({ path: "fixture.txt" }));
  const absent = redact(old);
  assert.deepEqual(absent.output, old);
  assert.deepEqual(absent.ownMetadata[0], [false]);
  const empty = redact(history(call({}, { providerMetadata: {} })));
  assert.deepEqual(empty.output[0]!.content[0]!.providerMetadata, {});
  assert.deepEqual(empty.ownMetadata[0], [true]);
});

test("actual tool-call schema accepts old/record JSON shapes and rejects malformed metadata", () => {
  const parse = (value: unknown) => invoke<{ success: boolean; data?: Part }>(`
    const result = agentToolCallContentSchema.safeParse(input);
    return JSON.stringify(result.success ? {success:true,data:result.data} : {success:false});`, value);
  const old = call({});
  assert.deepEqual(parse(old), { success: true, data: old });
  for (const providerMetadata of [{}, metadata, { arbitraryNamespace: { marker: "safe" } }]) {
    const part = call({}, { providerMetadata });
    assert.deepEqual(parse(part), { success: true, data: part });
  }
  for (const providerMetadata of [null, [], [metadata], "fixture", 7, true]) {
    assert.equal(parse({ ...old, providerMetadata }).success, false);
  }
});

test("existing reasoning policy remains text-sensitive and retains redacted metadata on unchanged text", () => {
  const result = redact([{ role: "assistant", content: [
    { type: "reasoning", text: "ordinary", providerMetadata: metadata },
    { type: "reasoning", text: "password=fixture-value", providerMetadata: metadata },
    { type: "reasoning", text: "ordinary", providerMetadata: { fixtureVendor: { apiKey: "fixture-value" } } },
  ] }]);
  assert.deepEqual(result.output[0]!.content, [
    { type: "reasoning", text: "ordinary", providerMetadata: metadata },
    { type: "reasoning", text: "password=[redacted]" },
    { type: "reasoning", text: "ordinary", providerMetadata: { fixtureVendor: { apiKey: "[redacted]" } } },
  ]);
  // Existing reasoning keeps an own undefined field until JSON serialization; do not change it here.
  assert.deepEqual(result.ownMetadata[0], [true, true, true]);
});

test("Gemini signed argument text follows browser and credential redaction", () => {
  for (const [name, args, raw] of [
    ["Inspect", { password: "fixture-value" }, '{ "password": "fixture-value" }'],
    ["BrowserClipboardWrite", { text: "fixture-value" }, '{ "text": "fixture-value" }'],
    ["Inspect", { path: "safe" }, '{"path":{"password":"fixture-value"},"path":"safe"}']
  ] as const) {
    const input = history(call(args, { name, geminiArgumentsJson: raw, providerMetadata: metadata }));
    const part = redact(input).output[0]!.content[0]!;
    assert.ok(!Object.hasOwn(part, "geminiArgumentsJson"));
    assert.ok(!Object.hasOwn(part, "providerMetadata"));
    assert.doesNotMatch(JSON.stringify(part), /fixture-value/u);
  }
});
