import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createFileConfigStore } from "../src/config/store.js";
import type { CredentialStore } from "../src/config/credentials.js";

test("loading settings before the config directory exists returns defaults instead of failing", async t => {
  const parent = await mkdtemp(path.join(tmpdir(), "biny-config-first-run-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, "agent");
  const credentials = new Map<string, string>();
  const credentialStore: CredentialStore = {
    persistent: true,
    get: async account => credentials.get(account),
    set: async (account, value) => { credentials.set(account, value); },
    delete: async account => { credentials.delete(account); }
  };
  const store = createFileConfigStore(root, { globalDir: root, credentialStore });

  const config = await store.load();

  assert.equal(config.defaultModel, "deepseek-v4-flash");
  assert.ok((await stat(root)).isDirectory(), "the first load prepares the config directory");
});
