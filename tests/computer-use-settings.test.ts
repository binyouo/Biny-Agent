import assert from "node:assert/strict";
import { test } from "node:test";

test("a live daemon reads as installed, not as an unavailable component", { skip: process.platform !== "darwin" || process.env.BINY_TEST_COMPUTER_UI !== "1" }, async () => {
  const { NativeProcessDriver } = await import("../src/computer/nativeDriver.js");
  const driver = new NativeProcessDriver(() => undefined, {
    binaryPath: new URL("../out/native/computer-use", import.meta.url).pathname
  });
  try {
    const reply = await driver.diagnostics();
    const data = reply.data as Record<string, unknown>;
    assert.equal(typeof data.version, "string", "doctor 必须给出 version");
    assert.equal(typeof data.uptime, "number", "doctor 必须给出 uptime");
    assert.ok(["granted", "denied"].includes(data.accessibility as string), "doctor 必须给出扁平的 accessibility");
    assert.ok(["granted", "denied"].includes(data.screenRecording as string), "doctor 必须给出扁平的 screenRecording");
    assert.equal(typeof data.focusGuard, "string", "doctor 必须给出 focusGuard");
  } finally {
    await driver.dispose();
  }
});
