import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { attachmentRoot, readAttachmentBytes, type AgentAttachment, type AttachmentReference } from "../src/attachments/store.js";
import { createRemotePeerApi, remoteRequestSchema, type RemoteHostProvider } from "../src/remote/api.js";
import { remoteMaxMessageBytes } from "../src/remote/crypto.js";

const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 只实现发送和打开会话用到的 RuntimeHostClient 成员，记录 Host 实际收到的附件。 */
function fakeRuntime() {
  const submitted: Array<{ text: string; attachments: AgentAttachment[] }> = [];
  const snapshot = (sessionId: string) => ({ revision: 1, info: { sessionId, modelLabel: "Model", modelAlias: "model" }, permissionMode: "default", state: { kind: "idle" } });
  const client = {
    subscribeAllRuntimeEvents() { return () => undefined; },
    getSnapshot: () => snapshot("s1"),
    async ensureSession(options: { sessionId?: string }) { return { sessionId: options.sessionId ?? "s1", snapshot: snapshot(options.sessionId ?? "s1") }; },
    // 发送前按消息 ID 查重；这里每条消息都是第一次发送。
    async inspectRun() { return undefined; },
    async submitRunForSession(_sessionId: string, text: string, attachments: AgentAttachment[]) { submitted.push({ text, attachments }); return { accepted: true }; },
    async close() {}
  };
  return { submitted, client: client as unknown as Awaited<ReturnType<RemoteHostProvider["attach"]>>["client"] };
}

async function openPeer(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-upload-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = fakeRuntime();
  const peer = createRemotePeerApi({
    list: async () => [{ id: "p1", name: "Demo", path: root, workspaceRoot: root }],
    attach: async () => ({ workspaceRoot: root, client: runtime.client })
  }, () => undefined);
  t.after(() => peer.close());
  const call = (request: Record<string, unknown>): Promise<unknown> => {
    // 每个请求都先过协议校验，与隧道收到加密消息后的处理一致。
    const parsed = remoteRequestSchema.parse({ id: crypto.randomUUID(), ...request });
    return peer.handle(parsed);
  };
  await call({ method: "identify", device: { id: crypto.randomUUID(), name: "Test phone" } });
  await call({ method: "open", projectId: "p1", sessionId: "s1" });
  return { root, runtime, peer, call };
}

async function upload(call: (request: Record<string, unknown>) => Promise<unknown>, bytes: Buffer, name: string, mimeType: string): Promise<AttachmentReference> {
  const begun = await call({ method: "upload.begin", sessionId: "s1", name, mimeType, size: bytes.length }) as { uploadId: string; chunkBytes: number };
  for (let index = 0; index * begun.chunkBytes < bytes.length; index++) {
    const data = bytes.subarray(index * begun.chunkBytes, (index + 1) * begun.chunkBytes).toString("base64");
    const request = { id: crypto.randomUUID(), method: "upload.chunk", sessionId: "s1", uploadId: begun.uploadId, index, data };
    assert.ok(Buffer.byteLength(JSON.stringify(request)) < remoteMaxMessageBytes * 0.75, "each chunk leaves room for encryption and relay framing");
    await call(request);
  }
  return await call({ method: "upload.commit", sessionId: "s1", uploadId: begun.uploadId, sha256: createHash("sha256").update(bytes).digest("hex") }) as AttachmentReference;
}

const storedFiles = async (root: string): Promise<string[]> => (await readdir(attachmentRoot(root)).catch(() => [])).filter(name => !name.startsWith("."));

test("a chunked image upload lands in the project's attachment store and is sent with the message as native media", async t => {
  const { root, runtime, call } = await openPeer(t);
  // 约 2.3 个块，最后一块不满。
  const image = Buffer.concat([pngHeader, Buffer.alloc(900 * 1024, 7)]);
  const reference = await upload(call, image, "photo.png", "image/png");
  assert.match(reference.path, /^@attachments\/\d+-[0-9a-f]{6}-photo\.png$/u);
  assert.deepEqual({ name: reference.name, mimeType: reference.mimeType, size: reference.size }, { name: "photo.png", mimeType: "image/png", size: image.length });
  assert.ok((await readAttachmentBytes(root, reference.path))?.equals(image), "the stored bytes are exactly the uploaded file");

  // 只有图片、没有文字也能发送，与桌面输入框一致。
  await call({ method: "send", sessionId: "s1", text: "", attachments: [reference] });
  assert.equal(runtime.submitted.length, 1);
  assert.equal(runtime.submitted[0]!.text, "");
  assert.deepEqual(runtime.submitted[0]!.attachments.map(item => [item.path, item.mimeType, item.data]), [[reference.path, "image/png", image.toString("base64")]]);
});

test("uploads that arrive out of order, overflow, fail the checksum or lie about the image type are discarded without writing a file", async t => {
  const { root, call } = await openPeer(t);
  const bytes = Buffer.concat([pngHeader, Buffer.alloc(32, 1)]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const begin = async (size = bytes.length, mimeType = "image/png") => (await call({ method: "upload.begin", sessionId: "s1", name: "a.png", mimeType, size }) as { uploadId: string }).uploadId;
  const chunk = (uploadId: string, index: number, data: Buffer) => call({ method: "upload.chunk", sessionId: "s1", uploadId, index, data: data.toString("base64") });
  const commit = (uploadId: string, sha256 = hash) => call({ method: "upload.commit", sessionId: "s1", uploadId, sha256 });

  let id = await begin();
  await assert.rejects(chunk(id, 1, bytes), /out of order/u);
  await assert.rejects(chunk(id, 0, bytes), /no longer in progress/u, "a broken sequence cannot be resumed");

  id = await begin(4);
  await assert.rejects(chunk(id, 0, bytes), /larger than declared/u);

  id = await begin();
  await chunk(id, 0, bytes.subarray(0, 10));
  await assert.rejects(commit(id), /incomplete/u);

  id = await begin();
  await chunk(id, 0, bytes);
  await assert.rejects(commit(id, "0".repeat(64)), /checksum/u);

  const text = Buffer.from("not really a picture");
  id = await begin(text.length);
  await chunk(id, 0, text);
  await assert.rejects(commit(id, createHash("sha256").update(text).digest("hex")), /not a valid image\/png image/u);

  // 取消后不能再提交；换了会话，进行中的上传也随之作废。
  id = await begin();
  await chunk(id, 0, bytes);
  assert.deepEqual(await call({ method: "upload.cancel", sessionId: "s1", uploadId: id }), { cancelled: true });
  await assert.rejects(commit(id), /no longer in progress/u);
  id = await begin();
  await chunk(id, 0, bytes);
  await call({ method: "open", projectId: "p1", sessionId: "s2" });
  await call({ method: "open", projectId: "p1", sessionId: "s1" });
  await assert.rejects(commit(id), /no longer in progress/u);

  // 只有新的 begin 会替换进行中的上传，同一会话的重新打开不会打断它。
  id = await begin();
  await chunk(id, 0, bytes);
  await call({ method: "open", projectId: "p1", sessionId: "s1" });
  const stale = id;
  id = await begin();
  await assert.rejects(commit(stale), /no longer in progress/u);
  assert.deepEqual(await storedFiles(root), [], "no rejected upload leaves bytes in the attachment store");
  await chunk(id, 0, bytes);
  assert.equal((await commit(id) as AttachmentReference).size, bytes.length);
});

test("the protocol bounds upload and send fields before they reach the host", () => {
  const base = { id: crypto.randomUUID(), sessionId: "s1" };
  const uploadId = crypto.randomUUID();
  for (const [request, valid] of [
    [{ method: "upload.begin", name: "a.pdf", mimeType: "application/pdf", size: 1 }, true],
    [{ method: "upload.begin", name: "a.jpg", mimeType: "IMAGE/JPEG", size: 50 * 1024 * 1024 }, true],
    [{ method: "upload.begin", name: "a.pdf", mimeType: "application/pdf", size: 50 * 1024 * 1024 + 1 }, false],
    [{ method: "upload.begin", name: "a.pdf", mimeType: "application/pdf", size: 0 }, false],
    [{ method: "upload.begin", name: "a.heic", mimeType: "image/heic", size: 10 }, false],
    [{ method: "upload.begin", name: " ", mimeType: "text/plain", size: 10 }, false],
    [{ method: "upload.begin", name: "a", mimeType: "not a type", size: 10 }, false],
    [{ method: "upload.chunk", uploadId, index: 0, data: "AAAA" }, true],
    [{ method: "upload.chunk", uploadId, index: 0, data: "AA AA" }, false],
    [{ method: "upload.chunk", uploadId, index: 0, data: "A".repeat(524_292) }, false],
    [{ method: "upload.chunk", uploadId, index: -1, data: "AAAA" }, false],
    [{ method: "upload.commit", uploadId, sha256: "a".repeat(64) }, true],
    [{ method: "upload.commit", uploadId, sha256: "a".repeat(63) }, false],
    [{ method: "send", text: "hi" }, true],
    [{ method: "send", text: "  " }, false],
    [{ method: "send", text: "", attachments: [] }, false],
    [{ method: "send", text: "", attachments: [{ path: "@attachments/1-abcdef-a.pdf", name: "a.pdf", mimeType: "application/pdf", size: 3 }] }, true],
    [{ method: "send", text: "x", attachments: [{ path: "@attachments/../secret", name: "a", mimeType: "text/plain" }] }, false],
    [{ method: "send", text: "x", attachments: [{ path: "/etc/passwd", name: "a", mimeType: "text/plain" }] }, false],
    [{ method: "send", text: "x", attachments: Array.from({ length: 9 }, (_, index) => ({ path: `@attachments/${String(index)}.txt`, name: "a", mimeType: "text/plain" })) }, false]
  ] as const) assert.equal(remoteRequestSchema.safeParse({ ...base, ...request }).success, valid, JSON.stringify(request).slice(0, 200));
});

test("sending a reference to a missing attachment fails instead of dropping it silently", async t => {
  const { runtime, call } = await openPeer(t);
  await assert.rejects(call({ method: "send", sessionId: "s1", text: "see file", attachments: [{ path: "@attachments/1-abcdef-gone.pdf", name: "gone.pdf", mimeType: "application/pdf" }] }), /附件文件不可读取：gone\.pdf/u);
  assert.deepEqual(runtime.submitted, []);
});
