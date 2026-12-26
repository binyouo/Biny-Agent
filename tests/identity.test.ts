import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { IdentityStorage } from "../src/agent/context/identityStorage.js";
import {
  identityDocumentFileNames,
  renderIdentityPrompt
} from "../src/agent/context/identityFormat.js";
import { identityDocumentKinds } from "../src/agent/context/identityTypes.js";
import { buildSystemPrompt } from "../src/agent/prompts.js";

async function main(): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-identity-test-"));
  const agent = path.join(root, "biny-agent");

  try {
    assert.deepEqual([...identityDocumentKinds], ["user"]);
    assert.deepEqual(identityDocumentFileNames, { user: "USER.md" });

    const storage = new IdentityStorage({ configDir: agent });
    assert.equal((await storage.overview()).revision, 0);
    await assert.rejects(fs.access(agent), /ENOENT/u);
    await storage.initialize();

    const savedUser = await storage.saveDocument("user", "# User\n\nPrefer small verified changes.\n", 0);
    assert.equal(savedUser.revision, 1);
    assert.equal(savedUser.documents.user?.content, "# User\n\nPrefer small verified changes.");
    assert.equal(await fs.readFile(path.join(agent, "USER.md"), "utf8"), "# User\n\nPrefer small verified changes.\n");

    await assert.rejects(
      storage.saveDocument("user", "# User\n\nA stale edit.\n", 0),
      /revision conflict/iu
    );

    const withUser = renderIdentityPrompt({ documents: savedUser.documents, includeUser: true });
    assert.ok(withUser);
    assert.match(withUser, /USER PROFILE \(the person you are working with/u);
    assert.match(withUser, /long-term goals/u);
    assert.match(withUser, /Prefer small verified changes/u);
    assert.equal(renderIdentityPrompt({ documents: savedUser.documents, includeUser: false }), undefined);

    assert.equal(renderIdentityPrompt({ documents: {}, includeUser: true }), undefined);

    const systemPrompt = buildSystemPrompt({ cwd: "/workspace" });
    assert.match(systemPrompt, /You are Biny — not an assistant/u);
    assert.match(systemPrompt, /LANGUAGE RULE \(CRITICAL\)/u);
    assert.match(systemPrompt, /If someone sincerely asks whether you're an AI or a human, say plainly/u);
    assert.match(systemPrompt, /Never fabricate file contents/u);
    assert.doesNotMatch(systemPrompt, /<biny_soul source="builtin">/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  console.log("identity tests passed");
}

void main();
