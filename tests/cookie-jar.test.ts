import assert from "node:assert/strict";
import { access, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  cookieHeaderFor,
  parseCookieJar,
  readCookieJar,
  sharedCookieJar,
  summarizeCookieJar,
  writeCookieJar,
  type StoredCookie
} from "../src/tools/web/cookieJar.js";

async function main(): Promise<void> {
  testCookieEditorParsing();
  testCookieMatching();
  await testCookieJarPersistence();
  await testConcurrentWritesDoNotCorruptJar();
  await testJarIsSharedOnlyWhenAllowed();
  console.log("cookie jar tests passed");
}

function testCookieEditorParsing(): void {
  const cookies = parseCookieJar(JSON.stringify({ cookies: [cookie("session", "value", ".example.com")] }));
  assert.equal(cookies[0]?.domain, ".example.com");
  assert.equal(cookies[0]?.path, "/");
  assert.equal(cookies[0]?.session, true);
  assert.throws(() => parseCookieJar("[]"), /没有可用的 cookie/);
}

function testCookieMatching(): void {
  const cookies: StoredCookie[] = [
    cookie("root", "one", ".example.com"),
    cookie("private", "two", ".example.com", "/private"),
    { ...cookie("host", "three", "example.com"), hostOnly: true },
    { ...cookie("expired", "four", ".example.com"), expirationDate: 1 }
  ];
  assert.equal(
    cookieHeaderFor(cookies, new URL("https://app.example.com/private/document"), 2_000),
    "private=two; root=one"
  );
  assert.equal(
    cookieHeaderFor(cookies, new URL("https://example.com/private"), 2_000),
    "private=two; root=one; host=three"
  );
  assert.equal(cookieHeaderFor(cookies, new URL("http://example.com/private"), 2_000), undefined);
}

async function testCookieJarPersistence(): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "biny-cookie-jar-"));
  const jarPath = path.join(directory, "cookies.json");
  try {
    const expected = parseCookieJar(JSON.stringify([cookie("sid", "persisted", ".example.com")]));
    await writeCookieJar(jarPath, expected);
    assert.deepEqual(await readCookieJar(jarPath), expected);
    assert.equal((await stat(jarPath)).mode & 0o777, 0o600);
    assert.deepEqual(summarizeCookieJar(expected).domains, [{ domain: "example.com", count: 1 }]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function testConcurrentWritesDoNotCorruptJar(): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "biny-cookie-jar-race-"));
  const jarPath = path.join(directory, "cookies.json");
  try {
    const first = Array.from({ length: 50 }, (_, index) => cookie(`first-${String(index)}`, "a".repeat(200), ".example.com"));
    const second = Array.from({ length: 50 }, (_, index) => cookie(`second-${String(index)}`, "b".repeat(200), ".example.org"));
    await Promise.all([
      writeCookieJar(jarPath, first),
      writeCookieJar(jarPath, second),
      writeCookieJar(jarPath, first),
      writeCookieJar(jarPath, second)
    ]);
    const persisted = await readCookieJar(jarPath);
    assert.ok(persisted.length > 0, "concurrent writes must leave a parseable jar");
    assert.ok(
      persisted.every((entry) => entry.domain === ".example.com") || persisted.every((entry) => entry.domain === ".example.org"),
      "the persisted jar must be one complete write, not an interleaving"
    );
    assert.deepEqual((await readdir(directory)).filter((entry) => entry !== "cookies.json"), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function testJarIsSharedOnlyWhenAllowed(): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "biny-cookie-jar-share-"));
  const jarPath = path.join(directory, "cookies.json");
  const own = path.join(directory, "own.json");
  const exists = async (file: string): Promise<boolean> => await access(file).then(() => true, () => false);
  try {
    await writeFile(jarPath, "[]");
    await writeFile(own, "[]");
    assert.equal(await sharedCookieJar({ enabled: true }, jarPath), jarPath);
    assert.equal(await sharedCookieJar({ enabled: true, path: own }, jarPath), undefined, "the user's own jar is never overwritten");
    assert.equal(await exists(jarPath), true);
    assert.equal(await sharedCookieJar({ enabled: false, path: own }, jarPath), undefined);
    assert.equal(await exists(jarPath), false, "turning sharing off removes the plain-text copy");
    assert.equal(await exists(own), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function cookie(name: string, value: string, domain: string, cookiePath = "/"): StoredCookie {
  return { name, value, domain, path: cookiePath, secure: true, httpOnly: true };
}

await main();
