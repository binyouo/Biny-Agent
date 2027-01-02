import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = async (file: string) => await readFile(new URL(`../${file}`, import.meta.url), "utf8");

test("native computer-use daemon and its notices ship inside the desktop runtime", async () => {
  const build = await read("scripts/build-mygo-beta.mjs");
  assert.match(build, /for \(const name of \["computer-use\.app",[^\]]*\]\) \{\s*cpSync\(path\.join\(root, "out\/native", name\), path\.join\(runtime, "out\/native", name\)/u);
  assert.match(build, /cpSync\(path\.join\(root, "THIRD_PARTY_NOTICES\.txt"\), path\.join\(runtime, "THIRD_PARTY_NOTICES\.txt"\)\)/u);
});

test("signed builds may ask browsers for their window type", async () => {
  const { macos } = JSON.parse(await read("native/mygo-desktop/mygo.json")) as { macos: unknown };
  assert.match(JSON.stringify(macos), /NSAppleEventsUsageDescription/u);
  assert.match(await read("native/mygo-desktop/entitlements/automation.plist"), /<key>com\.apple\.security\.automation\.apple-events<\/key>\s*<true\/>/u);
});

test("third-party cua SDK is fully removed from the dependency manifest", async () => {
  const manifest = JSON.parse(await read("package.json"));
  assert.equal(manifest.dependencies["@trycua/cua-driver"], undefined);
  assert.equal(manifest.optionalDependencies?.["@trycua/cua-driver"], undefined);
});
