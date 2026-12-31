import assert from "node:assert/strict";
import { test } from "node:test";
import { commandOutputPreview, commandOutputText } from "../src/presentation/commandOutput.js";

test("命令预览不截断阈值内的输出，跨字符边界截断后复制仍保留全文", () => {
  const atLimit = `${"a".repeat(16_382)}😀`;
  assert.deepEqual(commandOutputPreview({ stdout: atLimit, stderr: "" }), { text: atLimit, truncated: false });
  const stdout = `前😀${"中".repeat(16_383)}`;
  const preview = commandOutputPreview({ stdout, stderr: "failure" });
  assert.equal(preview.truncated, true);
  assert.equal(preview.text, `…\n${"中".repeat(16_383)}\nfailure`);
  assert.equal(Buffer.from(preview.text).toString("utf8"), preview.text);
  assert.equal(commandOutputText({ stdout, stderr: "failure" }), `${stdout}\nfailure`);
  assert.equal(commandOutputText({ stdout: "stdout\n", stderr: "stderr\n" }), "stdout\nstderr\n");
});
