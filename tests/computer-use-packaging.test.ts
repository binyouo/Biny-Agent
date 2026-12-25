import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "yaml";

test("native computer-use daemon ships as an unpacked resource", async () => {
  const config = await readFile(new URL("../config/electron-builder.yml", import.meta.url), "utf8");
  assert.match(config, /from: out\/native\/computer-use\.app/);
  assert.match(config, /to: native\/computer-use\.app/);
  assert.doesNotMatch(config, /cuaProcess/);
  assert.doesNotMatch(config, /@trycua/);
  assert.doesNotMatch(config, /@ubjs/);
  assert.match(config, /from: THIRD_PARTY_NOTICES\.txt[\s\S]*to: THIRD_PARTY_NOTICES\.txt/);
});

test("signed builds may ask browsers for their window type", async () => {
  const { mac } = parse(await readFile(new URL("../config/electron-builder.yml", import.meta.url), "utf8")) as { mac: { entitlements?: string; entitlementsInherit?: string; extendInfo: Record<string, unknown> } };
  assert.ok(mac.extendInfo.NSAppleEventsUsageDescription);
  for (const file of [mac.entitlements, mac.entitlementsInherit]) {
    assert.ok(file, "应用和包内程序都要声明权限");
    const entitlements = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    for (const key of ["automation.apple-events", "cs.allow-jit", "cs.allow-unsigned-executable-memory", "cs.disable-library-validation"])
      assert.ok(entitlements.includes(`<key>com.apple.security.${key}</key><true/>`), key);
  }
});

test("third-party cua SDK is fully removed from the dependency manifest", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.dependencies["@trycua/cua-driver"], undefined);
  assert.equal(manifest.optionalDependencies?.["@trycua/cua-driver"], undefined);
});

test("build config no longer externalizes or bundles the cua process entry", async () => {
  const config = await readFile(new URL("../config/electron.vite.config.ts", import.meta.url), "utf8");
  assert.doesNotMatch(config, /@trycua/);
  assert.doesNotMatch(config, /cuaProcess/);
});

test("desktop commands use the grouped config files", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.scripts["build:desktop"], "node scripts/build-project.mjs desktop");
  const build = await readFile(new URL("../scripts/build-project.mjs", import.meta.url), "utf8");
  assert.match(build, /"electron-vite", "build", "--config", "config\/electron\.vite\.config\.ts"/);
  assert.match(manifest.scripts["desktop:dev"], /electron-vite dev --watch --config config\/electron\.vite\.config\.ts/);
  assert.match(manifest.scripts["desktop:preview"], /electron-vite preview --config config\/electron\.vite\.config\.ts/);
  assert.match(manifest.scripts["desktop:pack"], /electron-builder --config config\/electron-builder\.yml/);
  assert.match(manifest.scripts["desktop:dist"], /electron-builder --config config\/electron-builder\.yml/);
  assert.match(manifest.scripts.typecheck, /tsc -p config\/tsconfig\.desktop\.json/);
});
