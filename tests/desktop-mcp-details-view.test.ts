/** Real MCP details dialog interaction, async ownership, and error wrapping tests. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import React from "react";
import type { DesktopApi, DesktopMcpServerDetails, DesktopMcpServerSummary, DesktopMcpSnapshot } from "../src/desktop/protocol.js";

const dom = new JSDOM("<!doctype html><div id='root'></div><div id='details'></div>", { url: "https://localhost/" });
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const unexpected: string[] = [];
for (const [name, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  React, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: () => { unexpected.push("fetch"); throw new Error("No network in MCP details tests"); }
})) {
  savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, value });
}
const { createRoot } = await import("react-dom/client");
const { McpServersView } = await import("../src/desktop/renderer/src/components/McpServersView.js");
const { SettingsDetailHostContext } = await import("../src/desktop/renderer/src/components/settings/SettingsDetailHostContext.js");

after(() => {
  dom.window.close();
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  assert.deepEqual(unexpected, [], "No unexpected desktop or network calls");
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const initialServers: DesktopMcpServerSummary[] = [
  {
    name: "magpie-memory",
    description: "Magpie Memory shared across agents.",
    transport: "remote",
    remoteProtocol: "streamable-http",
    commandOrUrl: "http://127.0.0.1:3425/mcp/magpie/memory",
    args: [],
    enabled: true,
    state: "disconnected",
    toolNames: [],
    promptNames: [],
    hasResources: false,
    environmentKeys: [],
    headerNames: ["Authorization"],
    lastError: "Streamable HTTP error: Error POSTing to endpoint: gateway key required"
  },
  {
    name: "Context7",
    description: "Up-to-date code documentation.",
    transport: "stdio",
    commandOrUrl: "npx",
    args: ["-y", "@upstash/context7-mcp"],
    enabled: false,
    state: "disabled",
    toolNames: [],
    promptNames: [],
    hasResources: false,
    environmentKeys: ["CONTEXT7_API_KEY"],
    headerNames: []
  },
  {
    name: "computer-use",
    builtin: true,
    description: "内置桌面控制服务。",
    transport: "in-process",
    commandOrUrl: "Desktop control plane · in-process MCP",
    args: [],
    enabled: true,
    state: "connected",
    toolNames: ["ComputerList", "ComputerObserve"],
    promptNames: [],
    hasResources: false,
    environmentKeys: [],
    headerNames: []
  }
];

function makeSnapshot(servers: DesktopMcpServerSummary[] = initialServers): DesktopMcpSnapshot {
  return {
    configRevision: "synthetic-revision",
    servers: structuredClone(servers),
    catalog: { status: "ready", source: "synthetic-catalog", entries: [], categories: [] }
  };
}

async function fixture(
  t: TestContext,
  overrides: Partial<Pick<DesktopApi, "mcpSnapshot" | "mcpDetails" | "mcpReconnect">> = {},
  initialProjectId: string | undefined = "project-A"
) {
  const notices: Array<{ kind: "error" | "success"; message: string }> = [];
  const capabilities: Array<string | undefined> = [];
  const api = {
    mcpSnapshot: async () => makeSnapshot(),
    mcpRefreshCatalog: async () => makeSnapshot().catalog,
    ...overrides
  } satisfies Pick<DesktopApi, "mcpSnapshot" | "mcpRefreshCatalog">;
  Object.assign(dom.window, {
    biny: new Proxy(api, {
      get(target, key, receiver) {
        if (Object.hasOwn(target, key)) return Reflect.get(target, key, receiver);
        unexpected.push(String(key));
        throw new Error(`Unexpected desktop API ${String(key)}`);
      }
    })
  });
  const root = createRoot(document.getElementById("root")!);
  let mounted = true;
  const step = async (work: () => void) => { await React.act(async () => { work(); }); };
  const unmount = async () => {
    if (!mounted) return;
    await step(() => root.unmount());
    mounted = false;
  };
  t.after(async () => {
    await unmount();
    assert.equal(document.querySelector(".settings-detail-layer"), null);
  });
  const detailsDialog = () => document.querySelector<HTMLElement>(".biny-mcp-details-dialog");
  const button = (label: string) => {
    const scope = detailsDialog() ?? document.getElementById("root")!;
    const found = [...scope.querySelectorAll<HTMLButtonElement>("button")]
      .find(item => item.getAttribute("aria-label") === label || item.textContent?.trim() === label);
    assert.ok(found, `Visible button ${label}`);
    return found;
  };
  const click = async (label: string) => {
    const target = button(label);
    assert.equal(target.disabled, false, `${label} must be enabled`);
    await step(() => target.click());
  };
  const render = async (host: HTMLElement | null = document.getElementById("details"), projectId: string | undefined = initialProjectId) => {
    await step(() => root.render(React.createElement(
      SettingsDetailHostContext.Provider,
      { value: host },
      React.createElement(McpServersView, {
        projectId,
        onError: message => { notices.push({ kind: "error", message }); },
        onSuccess: message => { notices.push({ kind: "success", message }); },
        onCapabilitiesChanged: id => { capabilities.push(id); }
      })
    )));
  };
  await render();
  return { notices, capabilities, detailsDialog, button, click, render, step, unmount };
}

test("disabled and disconnected servers open details immediately in SettingsDetailLayer without failing RPCs", async t => {
  const h = await fixture(t);

  // Disabled server shows config & disabled notice without calling mcpDetails.
  await h.click("查看 Context7 详情");
  const disabledDialog = h.detailsDialog();
  assert.ok(disabledDialog);
  assert.ok(disabledDialog.closest(".settings-detail-layer"), "details render inside SettingsDetailLayer");
  assert.match(disabledDialog.textContent ?? "", /Context7/u);
  assert.match(disabledDialog.textContent ?? "", /已禁用/u);
  assert.match(disabledDialog.textContent ?? "", /npx -y @upstash\/context7-mcp/u);
  assert.match(disabledDialog.textContent ?? "", /CONTEXT7_API_KEY/u);
  assert.match(disabledDialog.textContent ?? "", /服务器已禁用/u);

  // Escape closes details layer cleanly.
  await h.step(() => {
    document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  assert.equal(h.detailsDialog(), null);

  // Disconnected server shows error and metadata immediately without blocking on reconnect.
  await h.click("查看 magpie-memory 详情");
  const disconnectedDialog = h.detailsDialog();
  assert.ok(disconnectedDialog);
  assert.match(disconnectedDialog.textContent ?? "", /magpie-memory/u);
  assert.match(disconnectedDialog.textContent ?? "", /未连接/u);
  assert.match(disconnectedDialog.textContent ?? "", /Streamable HTTP/u);
  assert.match(disconnectedDialog.textContent ?? "", /Authorization/u);
  const alerts = disconnectedDialog.querySelectorAll('[role="alert"]');
  assert.equal(alerts.length, 1, "error is shown once without duplication");
  assert.match(alerts[0]!.textContent ?? "", /gateway key required/u);
  assert.ok(h.button("重新连接"), "disconnected details dialog offers reconnect");

  await h.click("关闭");
  assert.equal(h.detailsDialog(), null);
  assert.deepEqual(h.notices, []);
});

test("connected details fetch tools, prompts and resources, and reconnect inside dialog refreshes them", async t => {
  const detailCalls: string[] = [];
  const reconnectCalls: string[] = [];
  const h = await fixture(t, {
    mcpDetails: async (_projectId, name) => {
      detailCalls.push(name);
      if (name === "computer-use") {
        return {
          server: { ...initialServers[2]!, toolNames: ["ComputerList", "ComputerObserve", "ComputerAction"] },
          resources: [{ uri: "desktop://screen", name: "Primary Screen", description: "Main display" }]
        };
      }
      return {
        server: {
          ...initialServers[0]!,
          state: "connected",
          lastError: undefined,
          toolNames: ["memory_search", "memory_save"],
          promptNames: ["recall"],
          hasResources: true
        },
        resources: [{ uri: "memory://shared", name: "Shared Memory", description: "Cross-agent store" }]
      };
    },
    mcpReconnect: async (_projectId, name) => {
      reconnectCalls.push(name);
      return {
        ...initialServers[0]!,
        state: "connected",
        lastError: undefined,
        toolNames: ["memory_search", "memory_save"],
        promptNames: ["recall"],
        hasResources: true
      };
    }
  });

  await h.click("查看 computer-use 详情");
  const computerDialog = h.detailsDialog();
  assert.ok(computerDialog);
  assert.match(computerDialog.textContent ?? "", /3 个工具/u);
  assert.match(computerDialog.textContent ?? "", /ComputerAction/u);
  assert.match(computerDialog.textContent ?? "", /Primary Screen/u);
  assert.match(computerDialog.textContent ?? "", /desktop:\/\/screen/u);
  assert.match(computerDialog.textContent ?? "", /Main display/u);
  await h.click("关闭详情");
  assert.equal(h.detailsDialog(), null);

  // Reconnect from disconnected server's details dialog refreshes details and card state.
  await h.click("查看 magpie-memory 详情");
  await h.click("重新连接");
  const reconnectedDialog = h.detailsDialog();
  assert.ok(reconnectedDialog);
  assert.match(reconnectedDialog.textContent ?? "", /已连接/u);
  assert.match(reconnectedDialog.textContent ?? "", /memory_search/u);
  assert.match(reconnectedDialog.textContent ?? "", /recall/u);
  assert.match(reconnectedDialog.textContent ?? "", /Shared Memory/u);
  assert.equal(reconnectedDialog.querySelector('[role="alert"]'), null);
  assert.deepEqual(reconnectCalls, ["magpie-memory"]);
  assert.deepEqual(detailCalls, ["computer-use", "magpie-memory"]);
  assert.deepEqual(h.capabilities, ["project-A"]);
});

test("stale or failed details fetches respect dialog ownership and keep errors visible", async t => {
  const first = deferred<DesktopMcpServerDetails>();
  const second = deferred<DesktopMcpServerDetails>();
  let calls = 0;
  const h = await fixture(t, {
    mcpDetails: async () => {
      calls += 1;
      return calls === 1 ? await first.promise : await second.promise;
    }
  });

  // Open details, close while still loading, then settle late: dialog stays closed.
  await h.click("查看 computer-use 详情");
  assert.ok(h.detailsDialog());
  assert.match(h.detailsDialog()!.textContent ?? "", /正在读取工具、提示和资源/u);
  await h.click("关闭");
  assert.equal(h.detailsDialog(), null);
  await React.act(async () => {
    first.resolve({ server: initialServers[2]!, resources: [] });
    await first.promise;
  });
  assert.equal(h.detailsDialog(), null, "late details response must not reopen closed dialog");

  // Failed details fetch keeps the dialog open and shows the error alert inline.
  await h.click("查看 computer-use 详情");
  await React.act(async () => {
    second.reject(new Error("runtime details unavailable"));
    await Promise.allSettled([second.promise]);
  });
  const dialog = h.detailsDialog();
  assert.ok(dialog, "failed details fetch keeps dialog open with inline feedback");
  assert.match(dialog.querySelector('[role="alert"]')?.textContent ?? "", /runtime details unavailable/u);
});

test("MCP card error uses word-preserving wrapping instead of break-all", () => {
  const css = readFileSync(new URL("../src/desktop/renderer/src/styles/biny.css", import.meta.url), "utf8");
  const errorBlock = css.match(/\.biny-mcp-card-error\s*\{[^}]*\}/u)?.[0] ?? "";
  assert.ok(errorBlock, "expected .biny-mcp-card-error rule");
  assert.doesNotMatch(errorBlock, /word-break\s*:\s*break-all/u);
  assert.match(errorBlock, /overflow-wrap\s*:\s*anywhere/u);
});
