import assert from "node:assert/strict";
import { test } from "node:test";
import { pairingCode } from "../src/desktop/bridge/pairingCode.js";

test("配对二维码只为当前连接生成，换码时丢弃旧结果", async () => {
  const url = "biny://connect?v=1&e2e=1&u=https%3A%2F%2Frelay.example.com&k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const ready = { state: "connected", pairingUrl: url } as const;
  const png = Buffer.from(await pairingCode(() => ready, url), "base64");
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.equal(png.readUInt32BE(16), 560);
  await assert.rejects(pairingCode(() => ready, "other"));
  await assert.rejects(pairingCode(() => ({ state: "disabled" }), url));
  let current = url;
  const old = pairingCode(() => ({ ...ready, pairingUrl: current }), url);
  current = "new";
  await assert.rejects(old);
});
