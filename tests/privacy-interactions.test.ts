import assert from "node:assert/strict";
import test from "node:test";
import { PRIVACY_PREVIEW_PRESETS, previewPrivacyMask } from "../src/presentation/privacyPreview.js";

test("live preview uses real redaction rules, skips placeholders, and preserves context boundaries", () => {
  const [credentials, context, infra] = PRIVACY_PREVIEW_PRESETS;
  const credResult = previewPrivacyMask(credentials!.text);
  assert.deepEqual(credResult.hits.map(hit => hit.kind), ["API_KEY", "PASSWORD"]);
  for (const hit of credResult.hits) assert.match(hit.masked, /^\{\{[A-Z0-9_]+_[a-z2-7]{8}\}\}$/u);

  const ctxResult = previewPrivacyMask(context!.text);
  assert.deepEqual(ctxResult.hits.map(hit => hit.kind), ["PHONE", "EMAIL"]);
  assert.equal(ctxResult.hits.filter(hit => hit.kind === "PHONE").length, 1, "order number must remain untouched");

  const infraResult = previewPrivacyMask(infra!.text);
  assert.deepEqual(infraResult.hits.map(hit => hit.kind), ["USERNAME", "IP", "BUCKET"]);

  const alreadyMasked = previewPrivacyMask("token={{API_KEY_abcd2345}}");
  assert.equal(alreadyMasked.hits.length, 0);
});
