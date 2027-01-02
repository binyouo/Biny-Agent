import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";
import { settingsSaveInputSchema } from "../src/desktop/electron/main/settingsSaveInputSchema.js";
import type { DesktopAppearanceSnapshot } from "../src/desktop/protocol.js";
import { AppearancePreviewCoordinator } from "../src/desktop/appearanceCoordinator.js";
import { highlightFencedCode } from "../src/presentation/syntaxHighlight.js";

test("preview is transient, clone-safe and released only by its current owner", () => {
  const saved: DesktopAppearanceSnapshot = { themePreference: "system", fontPreference: { family: "system", size: 14 } };
  const published: DesktopAppearanceSnapshot[] = [];
  const coordinator = new AppearancePreviewCoordinator({ read: () => saved, publish: snapshot => published.push(snapshot) });
  const first = { ...saved, themePreference: "light" as const, fontPreference: { family: "PingFang SC", size: 17 } };
  coordinator.preview(1, first);
  first.fontPreference.size = 20;
  assert.equal(coordinator.snapshot().fontPreference.size, 17);
  coordinator.preview(2, { ...saved, themePreference: "dark" });
  coordinator.release(1);
  assert.equal(coordinator.snapshot().themePreference, "dark");
  coordinator.release(2);
  assert.deepEqual(coordinator.snapshot(), saved);
  assert.equal(saved.fontPreference.size, 14);
  coordinator.preview(3, first);
  coordinator.committed();
  assert.deepEqual(published.at(-1), saved);
});

test("default Markdown quote highlighting uses readable foregrounds instead of comment colors", async () => {
  const highlighted = await highlightFencedCode("> quoted text", "markdown");
  assert.match(highlighted.html, /--shiki-light:#383a42/iu);
  assert.match(highlighted.html, /--shiki-dark:#abb2bf/iu);
  assert.doesNotMatch(highlighted.html, /--shiki-light-font-style:italic/iu);
});


test("legacy palettes are dropped without losing mode, font, sessions or preference revision", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-legacy-theme-"));
  try {
    const file = path.join(root, "state.json");
    await writeFile(file, JSON.stringify({ version: 2, themePreference: "dark", fontPreference: { family: "PingFang SC", size: 18 },
      preferenceRevision: 7, selectedSessionIds: { project: "session" }, sidebarWidth: 300,
      appearancePreference: { darkTheme: "custom:old", lightTheme: "win98", customThemes: [{ name: "old" }], win98Trail: true } }));
    const state = new DesktopStateStore(file);
    await state.load();
    assert.deepEqual(state.settingsPreferences(), { revision: 7, themePreference: "dark", fontPreference: { family: "PingFang SC", size: 18 } });
    assert.equal(state.selectedSessionId("project"), "session");
    assert.equal(state.sidebarWidth(), 300);
    await state.setFontPreference({ family: "PingFang SC", size: 19 });
    const stored = JSON.parse(await readFile(file, "utf8"));
    assert.equal(Object.hasOwn(stored, "appearancePreference"), false);
    assert.equal(stored.themePreference, "dark");
    assert.equal(stored.fontPreference.size, 19);
    assert.equal(stored.preferenceRevision, 8);
    assert.deepEqual(stored.selectedSessionIds, { project: "session" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("settings rejects removed palette inputs before any write", () => {
  assert.equal(settingsSaveInputSchema.safeParse({ expectedPreferenceRevision: 0, expectedConfigRevision: "missing",
    appearancePreference: { darkTheme: "tokyonight", lightTheme: null, customThemes: [], win98Trail: true } }).success, false);
});
