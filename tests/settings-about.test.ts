import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { SettingsAbout } from "../src/desktop/renderer/src/components/settings/SettingsAbout.js";

test("SettingsAbout renders minimal brand info, opens biny.online and GitHub links, and copies version", async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const copiedTexts: string[] = [];
  const openedUrls: string[] = [];

  Object.defineProperty(dom.window.navigator, "clipboard", {
    value: { writeText: async (text: string) => { copiedTexts.push(text); } },
    configurable: true
  });

  for (const [key, value] of Object.entries({
    React,
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    IS_REACT_ACT_ENVIRONMENT: true
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }

  const root = createRoot(dom.window.document.getElementById("root")!);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  await act(async () => {
    root.render(React.createElement(SettingsAbout, {
      version: "0.1.3",
      onOpenExternal: async (url: string) => { openedUrls.push(url); }
    }));
  });

  const document = dom.window.document;
  assert.match(document.body.textContent!, /v0\.1\.3/);
  assert.equal(document.querySelector(".about-colophon"), null);

  const linkButtons = [...document.querySelectorAll(".about-link-button")];
  assert.equal(linkButtons.length, 2);

  const siteBtn = linkButtons.find((btn) => btn.textContent?.includes("biny.online")) as HTMLButtonElement | undefined;
  assert.ok(siteBtn);
  await act(async () => siteBtn.click());

  const githubBtn = linkButtons.find((btn) => btn.textContent?.includes("GitHub")) as HTMLButtonElement | undefined;
  assert.ok(githubBtn);
  assert.ok(githubBtn.querySelector("svg path"));
  await act(async () => githubBtn.click());

  assert.deepEqual(openedUrls, [
    "https://biny.online",
    "https://github.com/binyouo/Biny-Agent"
  ]);

  const versionBtn = document.querySelector(".about-version") as HTMLButtonElement | null;
  assert.ok(versionBtn);
  await act(async () => versionBtn.click());
  assert.deepEqual(copiedTexts, ["Biny v0.1.3"]);
  assert.match(versionBtn.textContent!, /已复制/);
});

test("SettingsAbout surfaces error notice when opening an external link fails", async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const saved = new Map<string, PropertyDescriptor | undefined>();

  for (const [key, value] of Object.entries({
    React,
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    IS_REACT_ACT_ENVIRONMENT: true
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }

  const root = createRoot(dom.window.document.getElementById("root")!);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  await act(async () => {
    root.render(React.createElement(SettingsAbout, {
      version: "0.1.3",
      onOpenExternal: async () => { throw new Error("failed"); }
    }));
  });

  const siteBtn = dom.window.document.querySelector(".about-link-button") as HTMLButtonElement;
  await act(async () => siteBtn.click());
  assert.match(dom.window.document.querySelector('[role="alert"]')?.textContent ?? "", /无法打开外部链接/);
});
