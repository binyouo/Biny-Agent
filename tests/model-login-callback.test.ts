import assert from "node:assert/strict";
import { request } from "node:http";
import { Server, type AddressInfo } from "node:net";
import { test } from "node:test";
import { DesktopModelLoginService } from "../src/desktop/electron/main/DesktopModelLoginService.js";

test("a refused login ends the attempt, and a new login replaces one that is still waiting", { timeout: 10_000 }, async (context) => {
  const listen = Server.prototype.listen;
  const servers: Server[] = [];
  context.mock.method(Server.prototype, "listen", function (this: Server, ...args: unknown[]) {
    servers.push(this);
    return Reflect.apply(listen, this, [0, ...args.slice(1)]);
  });
  const urls: URL[] = [];
  const service = new DesktopModelLoginService(async (url) => { urls.push(new URL(url)); }, async () => { throw new Error("unexpected token exchange"); });
  const answer = async (index: number, values: Record<string, string>): Promise<number> => {
    const query = new URLSearchParams({ state: urls[index]!.searchParams.get("state")!, ...values });
    const response = await fetch(`http://localhost:${String((servers[index]!.address() as AddressInfo).port)}/auth/callback?${query}`, { signal: AbortSignal.timeout(2_000) });
    assert.doesNotMatch(await response.text(), /登录成功/u);
    return response.status;
  };
  try {
    const refused = await service.start("openai-codex");
    const refusal = assert.rejects(service.complete("openai-codex", refused.authRequestId), /登录没有完成：授权已被拒绝或取消/u);
    assert.equal(await answer(0, { error: "access_denied", state: "someone-else" }), 400, "another page cannot end the login");
    assert.equal(await answer(0, { error: "access_denied" }), 200);
    await refusal;
    assert.equal(servers[0]!.listening, false);

    const waiting = await service.start("openai-codex");
    const replaced = assert.rejects(service.complete("openai-codex", waiting.authRequestId), /未收到浏览器授权回调/u);
    const current = await service.start("openai-codex");
    await replaced;
    assert.equal(servers[1]!.listening, false);
    const failure = assert.rejects(service.complete("openai-codex", current.authRequestId), /登录没有完成：Workspace is not allowed/u);
    assert.equal(await answer(2, { error: "invalid_scope", error_description: "Workspace is\n not allowed" }), 200);
    await failure;
  } finally { context.mock.restoreAll(); }
});

test("malformed callback URLs and Unicode state cannot crash the server or prevent a later valid callback", { timeout: 10_000 }, async (context) => {
  const listen = Server.prototype.listen;
  const servers: Server[] = [];
  context.mock.method(Server.prototype, "listen", function (this: Server, ...args: unknown[]) {
    servers.push(this);
    return Reflect.apply(listen, this, [0, ...args.slice(1)]);
  });
  let authorizationUrl: URL | undefined;
  const service = new DesktopModelLoginService(async (url) => { authorizationUrl = new URL(url); });
  const started = await service.start("openai-codex");
  try {
    const state = authorizationUrl!.searchParams.get("state")!;
    const port = (servers[0]!.address() as AddressInfo).port;
    const callback = new URL(`http://localhost:${port}/auth/callback`);
    callback.searchParams.set("code", "test-authorization-code");
    callback.searchParams.set("state", "é".repeat(state.length));
    const invalid = await fetch(callback, { signal: AbortSignal.timeout(2_000) });
    assert.equal(invalid.status, 400);
    await invalid.text();
    const malformedStatus = await new Promise<number | undefined>((resolve, reject) => {
      const pending = request({ hostname: "localhost", port, path: "//[", signal: AbortSignal.timeout(2_000) }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      pending.once("error", reject);
      pending.end();
    });
    assert.equal(malformedStatus, 400);
    callback.searchParams.set("state", state);
    const valid = await fetch(callback, { signal: AbortSignal.timeout(2_000) });
    assert.equal(valid.status, 200);
    await valid.text();
  } finally {
    service.cancel("openai-codex", started.authRequestId);
    context.mock.restoreAll();
  }
});
