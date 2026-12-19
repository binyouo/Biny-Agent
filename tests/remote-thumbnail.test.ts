import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { attachmentRoot, saveAttachment } from "../src/attachments/store.js";
import { createRemotePeerApi, remoteRequestSchema, type RemoteHostProvider } from "../src/remote/api.js";
import { remoteMaxMessageBytes } from "../src/remote/crypto.js";
import sharp from "sharp";
import { renderRemoteThumbnail } from "../src/desktop/electron/main/remoteThumbnails.js";

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);

/** 只实现打开会话用到的 RuntimeHostClient 成员。 */
function fakeClient() {
  const snapshot = (sessionId: string) => ({ revision: 1, info: { sessionId, modelLabel: "Model", modelAlias: "model" }, permissionMode: "default", state: { kind: "idle" } });
  return {
    subscribeAllRuntimeEvents() { return () => undefined; },
    getSnapshot: () => snapshot("s1"),
    async ensureSession(options: { sessionId?: string }) { return { sessionId: options.sessionId ?? "s1", snapshot: snapshot(options.sessionId ?? "s1") }; },
    async close() {}
  } as unknown as Awaited<ReturnType<RemoteHostProvider["attach"]>>["client"];
}

async function tempRoot(t: TestContext, name: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), `biny-remote-thumb-${name}-`));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function openPeer(t: TestContext, thumbnail?: RemoteHostProvider["thumbnail"]) {
  const root = await tempRoot(t, "p1");
  const other = await tempRoot(t, "p2");
  const peer = createRemotePeerApi({
    list: async () => [{ id: "p1", name: "Demo", path: root, workspaceRoot: root }, { id: "p2", name: "Other", path: other, workspaceRoot: other }],
    attach: async projectId => ({ workspaceRoot: projectId === "p1" ? root : other, client: fakeClient() }),
    thumbnail
  }, () => undefined);
  t.after(() => peer.close());
  // 每个请求都先过协议校验，与隧道收到加密消息后的处理一致。
  const call = (request: Record<string, unknown>): Promise<unknown> => peer.handle(remoteRequestSchema.parse({ id: crypto.randomUUID(), ...request }));
  const identified = await call({ method: "identify", device: { id: crypto.randomUUID(), name: "Test phone" } }) as { attachmentThumbnails?: boolean };
  await call({ method: "open", projectId: "p1", sessionId: "s1" });
  return { root, other, call, identified };
}

test("a stored image becomes a JPEG thumbnail through the host's renderer, and the phone learns the host supports it", async t => {
  const rendered: Array<{ bytes: Buffer; maxSide: number }> = [];
  const output = Buffer.from("rendered jpeg");
  const { root, call, identified } = await openPeer(t, async (bytes, maxSide) => { rendered.push({ bytes, maxSide }); return { data: output, width: 512, height: 384 }; });
  assert.equal(identified.attachmentThumbnails, true);
  const stored = await saveAttachment(root, "photo.png", "image/png", png);
  assert.deepEqual(await call({ method: "attachment.thumbnail", sessionId: "s1", path: stored.path }),
    { mimeType: "image/jpeg", data: output.toString("base64"), width: 512, height: 384 });
  assert.equal(rendered.length, 1);
  assert.ok(rendered[0]!.bytes.equals(png), "the renderer gets the stored file's bytes");
  assert.equal(rendered[0]!.maxSide, 512);
});

test("non-images, missing files, other projects' files and links out of the store never reach the renderer", async t => {
  let rendered = 0;
  const { root, other, call } = await openPeer(t, async () => { rendered++; return { data: Buffer.from("x"), width: 1, height: 1 }; });
  const pdf = await saveAttachment(root, "report.pdf", "application/pdf", Buffer.from("%PDF-1.7"));
  // 只看文件头，不信扩展名或保存时记录的类型。
  const disguised = await saveAttachment(root, "fake.png", "image/png", Buffer.from("not really an image"));
  await assert.rejects(call({ method: "attachment.thumbnail", sessionId: "s1", path: pdf.path }), /not a PNG, JPEG, GIF or WebP image/u);
  await assert.rejects(call({ method: "attachment.thumbnail", sessionId: "s1", path: disguised.path }), /not a PNG, JPEG, GIF or WebP image/u);
  await assert.rejects(call({ method: "attachment.thumbnail", sessionId: "s1", path: "@attachments/1-abcdef-gone.png" }), /no longer exists/u);
  // 当前会话属于 p1，另一个项目附件存储里的同名路径读不到。
  const elsewhere = await saveAttachment(other, "secret.jpg", "image/jpeg", jpeg);
  await assert.rejects(call({ method: "attachment.thumbnail", sessionId: "s1", path: elsewhere.path }), /no longer exists/u);
  // 附件目录里指向存储之外的软链接不能被当作附件读取。
  const outside = path.join(root, "outside.jpg");
  await writeFile(outside, jpeg);
  await mkdir(attachmentRoot(root), { recursive: true });
  await symlink(outside, path.join(attachmentRoot(root), "link.jpg"));
  await assert.rejects(call({ method: "attachment.thumbnail", sessionId: "s1", path: "@attachments/link.jpg" }));
  await assert.rejects(call({ method: "attachment.thumbnail", sessionId: "other", path: pdf.path }), /Session selection changed/u);
  assert.equal(rendered, 0);
});

test("the protocol only accepts attachment-store paths for thumbnails", () => {
  const base = { id: crypto.randomUUID(), method: "attachment.thumbnail", sessionId: "s1" };
  for (const [requestPath, valid] of [
    ["@attachments/1-abcdef-photo.png", true],
    ["@attachments/import-0123456789abcdef0123456789abcdef/photo.png", true],
    ["@attachments/../secret.png", false],
    ["@attachments/nested/photo.png", false],
    ["/etc/passwd", false],
    ["photo.png", false]
  ] as const) assert.equal(remoteRequestSchema.safeParse({ ...base, path: requestPath }).success, valid, requestPath);
});

test("hosts without a renderer say so, and a thumbnail too large for one encrypted message is refused", async t => {
  await t.test("no renderer", async t => {
    const { root, call, identified } = await openPeer(t);
    assert.equal(identified.attachmentThumbnails, undefined, "the phone is not told to ask for thumbnails");
    const stored = await saveAttachment(root, "photo.png", "image/png", png);
    await assert.rejects(call({ method: "attachment.thumbnail", sessionId: "s1", path: stored.path }), /does not support attachment thumbnails/u);
  });
  await t.test("size limit", async t => {
    let size = 512 * 1024;
    const { root, call } = await openPeer(t, async () => ({ data: Buffer.alloc(size, 0xff), width: 512, height: 512 }));
    const stored = await saveAttachment(root, "photo.jpg", "image/jpeg", jpeg);
    const reply = await call({ method: "attachment.thumbnail", sessionId: "s1", path: stored.path });
    // 隧道把结果包进 { t, id, result } 再加密，整条消息不能超过 1 MiB。
    assert.ok(Buffer.byteLength(JSON.stringify({ t: "response", id: crypto.randomUUID(), result: reply })) < remoteMaxMessageBytes);
    size += 1;
    await assert.rejects(call({ method: "attachment.thumbnail", sessionId: "s1", path: stored.path }), /Unable to create a thumbnail/u);
  });
});

test("the desktop renderer scales PNG, GIF, WebP and rotated JPEG attachments to a JPEG within 512 px", async t => {
  const { root, call } = await openPeer(t, renderRemoteThumbnail);
  const solid = (width: number, height: number) => sharp({ create: { width, height, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 0.5 } } });
  for (const [name, mimeType, bytes, expected] of [
    ["wide.png", "image/png", await solid(2000, 1000).png().toBuffer(), { width: 512, height: 256 }],
    ["tall.webp", "image/webp", await solid(600, 1200).webp().toBuffer(), { width: 256, height: 512 }],
    // 比缩略图还小的图片不放大。
    ["small.gif", "image/gif", await solid(100, 80).gif().toBuffer(), { width: 100, height: 80 }],
    // EXIF 方向 6 表示顺时针转 90° 显示：存储 900×300，看到的是 300×900。
    ["rotated.jpg", "image/jpeg", await solid(900, 300).flatten().jpeg().withMetadata({ orientation: 6 }).toBuffer(), { width: 171, height: 512 }]
  ] as const) {
    const stored = await saveAttachment(root, name, mimeType, bytes);
    const reply = await call({ method: "attachment.thumbnail", sessionId: "s1", path: stored.path }) as { mimeType: string; data: string; width: number; height: number };
    const output = Buffer.from(reply.data, "base64");
    const metadata = await sharp(output).metadata();
    assert.equal(reply.mimeType, "image/jpeg", name);
    assert.equal(metadata.format, "jpeg", name);
    assert.deepEqual({ width: reply.width, height: reply.height }, expected, name);
    assert.deepEqual({ width: metadata.width, height: metadata.height }, expected, `${name} reports the real output size`);
  }
});

test("the original image is read in chunks from the open session's store only", async t => {
  const { root, other, call, identified } = await openPeer(t);
  assert.ok((identified as { features?: string[] }).features?.includes("fullImages"));
  const photo = Buffer.concat([jpeg, Buffer.alloc(900 * 1024, 7)]);
  const stored = await saveAttachment(root, "photo.jpg", "image/jpeg", photo);
  const read = (path: string, offset: number) => call({ method: "attachment.read", sessionId: "s1", path, offset }) as Promise<{ mimeType: string; size: number; data: string }>;
  const parts: Buffer[] = [];
  let offset = 0;
  do {
    const chunk = await read(stored.path, offset);
    assert.equal(chunk.mimeType, "image/jpeg");
    assert.equal(chunk.size, photo.length);
    assert.ok(Buffer.byteLength(JSON.stringify(chunk)) < remoteMaxMessageBytes);
    parts.push(Buffer.from(chunk.data, "base64"));
    offset += parts.at(-1)!.length;
  } while (offset < photo.length);
  assert.ok(Buffer.concat(parts).equals(photo));
  assert.equal(parts.length, 3);
  await assert.rejects(read(stored.path, photo.length), /past the end/u);
  const pdf = await saveAttachment(root, "report.pdf", "application/pdf", Buffer.from("%PDF-1.7"));
  await assert.rejects(read(pdf.path, 0), /not a PNG, JPEG, GIF or WebP image/u);
  const elsewhere = await saveAttachment(other, "secret.jpg", "image/jpeg", jpeg);
  await assert.rejects(read(elsewhere.path, 0), /no longer exists/u);
  const outside = path.join(root, "outside.jpg");
  await writeFile(outside, jpeg);
  await symlink(outside, path.join(attachmentRoot(root), "link.jpg"));
  await assert.rejects(read("@attachments/link.jpg", 0));
  assert.equal(remoteRequestSchema.safeParse({ id: crypto.randomUUID(), method: "attachment.read", sessionId: "s1", path: "@attachments/../../outside.jpg", offset: 0 }).success, false);
});
