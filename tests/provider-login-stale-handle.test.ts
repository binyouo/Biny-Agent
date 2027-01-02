import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
function between(text: string, from: string, until: string): string {
  assert.equal(text.split(from).length, 2, `unique source start: ${from}`);
  const start = text.indexOf(from);
  const end = text.indexOf(until, start + from.length);
  assert.ok(end > start, `source end: ${until}`);
  return text.slice(start, end);
}
test("source contracts: staging ownership, idempotent release and lazy TTL, not backend integration", () => {
  const manager = readFileSync(new URL("../src/desktop/electron/main/DesktopAgentManager.ts", import.meta.url), "utf8");
  const stage = between(manager, "  async completeModelLoginForSettings(", "  releaseSettingsCredentials(");
  assert.match(stage, /stagedSettingsCredentials\.set\(handle,[\s\S]*?return \{[\s\S]*?handle,[\s\S]*?finally \{\s*this\.modelLoginOperations\.delete\(authRequestId\);/u);
  const release = between(manager, "  releaseSettingsCredentials(", "  consumeSettingsCredentials(");
  assert.match(release, /\{\s*for \(const handle of handles\) this\.stagedSettingsCredentials\.delete\(handle\);\s*\}/u);
  const cancel = between(manager, "  async cancelModelLogin(", "  async personalizationOverview(");
  assert.doesNotMatch(cancel, /stagedSettingsCredentials|releaseSettingsCredentials/u);
  assert.match(manager, /const SETTINGS_CREDENTIAL_TTL_MS = 30 \* 60 \* 1000;/u);
  assert.equal(manager.split("this.pruneStagedSettingsCredentials();").length - 1, 2);
  const requireHandle = between(manager, "  private requireStagedCredential(", "  private requireApiKeyHandle(");
  assert.match(requireHandle, /this\.pruneStagedSettingsCredentials\(\);[\s\S]*?stagedSettingsCredentials\.get\(handle\)/u);
  const prune = between(manager, "  private pruneStagedSettingsCredentials(", "  private buildConfigWithCustomProvider(");
  assert.match(prune, /if \(staged\.expiresAt <= now\) this\.stagedSettingsCredentials\.delete\(handle\);/u);
});
