import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserRelayTools } from "../src/tools/browserRelay.js";
import { normalizeToolParameters, openAiCompatibleToolParameters, validateJsonSchema } from "../src/tools/schema.js";
import { ToolRegistry } from "../src/tools/registry.js";

const tools = createBrowserRelayTools();
const registry = new ToolRegistry();
for (const tool of tools) registry.registerBuiltinTool(tool);
const target = { browserId: "e20e99ba-e7c6-48ee-9e8e-aa3f39391d91", tabId: 1 };
const download = { ...target, url: "https://example.com/fixture.txt", path: "fixture.txt" };
const projections = [
  ["catalog", (name: string) => registry.listDefinitions().find(tool => tool.name === name)!.parameters],
  ["normalized", (name: string) => normalizeToolParameters(name, registry.get(name).parameters)],
  ["compatible", (name: string) => openAiCompatibleToolParameters(name, registry.get(name).parameters)]
] as const;

for (const [label, parameters] of projections) {
  for (const timeoutSeconds of [undefined, 0, 1, 60, -1, 61, null, "1"]) {
    test(`${label}: wait timeout ${String(timeoutSeconds)} agrees with runtime`, () => {
      const input = timeoutSeconds === undefined ? { text: "Done" } : { text: "Done", timeoutSeconds };
      const expected = timeoutSeconds === undefined || timeoutSeconds === 1 || timeoutSeconds === 60;
      assert.equal(registry.get("ChromeRelayWait").schema.safeParse(input).success, expected, "runtime contract");
      assert.equal(validateJsonSchema(parameters("ChromeRelayWait"), input).ok, expected, "advertised contract");
    });
  }
  for (const [name, extra] of [
    ["ChromeRelayRead", {}],
    ["ChromeRelayNavigate", { url: "https://example.com/" }],
    ["ChromeRelayClick", { ref: "e1", element: "Save" }],
    ["ChromeRelayType", { ref: "e1", value: "text" }],
    ["ChromeRelayPress", { key: "Enter" }],
    ["ChromeRelaySelectOption", { ref: "e1", values: ["Blue"] }],
    ["ChromeRelayUpload", { ref: "e1", paths: ["fixture.txt"] }]
  ] as const) {
    test(`${label}: ${name} works in the current tab or a named one`, () => {
      for (const input of [extra, { ...target, ...extra }]) {
        assert.equal(registry.get(name).schema.safeParse(input).success, true);
        assert.equal(validateJsonSchema(parameters(name), input).ok, true);
      }
    });
  }
  test(`${label}: download still requires URL and path and forbids extras`, () => {
    for (const key of ["url", "path"] as const) {
      const input: Record<string, unknown> = { ...download };
      delete input[key];
      assert.equal(registry.get("ChromeRelayDownload").schema.safeParse(input).success, false);
      assert.equal(validateJsonSchema(parameters("ChromeRelayDownload"), input).ok, false);
    }
    const input = { ...download, unexpected: true };
    assert.equal(registry.get("ChromeRelayDownload").schema.safeParse(input).success, false);
    assert.equal(validateJsonSchema(parameters("ChromeRelayDownload"), input).ok, false);
  });
}
