import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { saveAttachment, type AttachmentReference } from "../attachments/store.js";

export const remoteUploadMaxBytes = 50 * 1024 * 1024;
export const remoteUploadChunkBytes = 384 * 1024;

const imageSignatures: Record<string, (bytes: Buffer) => boolean> = {
  "image/png": bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/jpeg": bytes => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  "image/gif": bytes => bytes.subarray(0, 6).toString("latin1") === "GIF87a" || bytes.subarray(0, 6).toString("latin1") === "GIF89a",
  "image/webp": bytes => bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP"
};

export function remoteImageType(bytes: Buffer): string | undefined {
  return Object.keys(imageSignatures).find(type => imageSignatures[type]!(bytes));
}

export const remoteUploadBeginFields = {
  name: z.string().trim().min(1).max(240),
  mimeType: z.string().max(200).regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/iu)
    .transform(value => value.toLowerCase())
    .refine(value => !value.startsWith("image/") || value in imageSignatures, "Only PNG, JPEG, GIF and WebP images are supported."),
  size: z.number().int().min(1).max(remoteUploadMaxBytes)
};
export const remoteUploadChunkFields = {
  uploadId: z.string().uuid(),
  index: z.number().int().min(0),
  data: z.string().min(4).max(Math.ceil(remoteUploadChunkBytes / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/u)
};

interface Upload {
  id: string;
  sessionId: string;
  workspaceRoot: string;
  name: string;
  mimeType: string;
  size: number;
  chunks: Buffer[];
  received: number;
}

export interface RemoteUploads {
  begin(workspaceRoot: string, sessionId: string, file: { name: string; mimeType: string; size: number }): { uploadId: string; chunkBytes: number };
  chunk(sessionId: string, uploadId: string, index: number, data: string): { received: number };
  commit(sessionId: string, uploadId: string, sha256: string): Promise<AttachmentReference>;
  cancel(sessionId: string, uploadId: string): void;
  clear(): void;
}

export function createRemoteUploads(save: typeof saveAttachment = saveAttachment): RemoteUploads {
  let current: Upload | undefined;
  const take = (sessionId: string, uploadId: string): Upload => {
    if (!current || current.id !== uploadId || current.sessionId !== sessionId) throw new Error("This upload is no longer in progress. Add the file again.");
    return current;
  };
  const reject = (message: string): never => { current = undefined; throw new Error(message); };
  return {
    begin(workspaceRoot, sessionId, file) {
      current = { id: randomUUID(), sessionId, workspaceRoot, name: file.name, mimeType: file.mimeType, size: file.size, chunks: [], received: 0 };
      return { uploadId: current.id, chunkBytes: remoteUploadChunkBytes };
    },
    chunk(sessionId, uploadId, index, data) {
      const upload = take(sessionId, uploadId);
      if (index !== upload.chunks.length) reject(`Upload chunk ${String(index)} arrived out of order; expected ${String(upload.chunks.length)}.`);
      const bytes = Buffer.from(data, "base64");
      if (bytes.toString("base64") !== data) reject("Upload chunk is not valid base64.");
      if (bytes.length > remoteUploadChunkBytes || upload.received + bytes.length > upload.size) reject("Upload is larger than declared.");
      upload.chunks.push(bytes);
      upload.received += bytes.length;
      return { received: upload.received };
    },
    async commit(sessionId, uploadId, sha256) {
      const upload = take(sessionId, uploadId);
      current = undefined;
      if (upload.received !== upload.size) throw new Error(`Upload is incomplete: received ${String(upload.received)} of ${String(upload.size)} bytes.`);
      const bytes = Buffer.concat(upload.chunks, upload.size);
      if (createHash("sha256").update(bytes).digest("hex") !== sha256.toLowerCase()) throw new Error("Upload checksum does not match.");
      const signature = imageSignatures[upload.mimeType];
      if (signature && !signature(bytes)) throw new Error(`${upload.name} is not a valid ${upload.mimeType} image.`);
      const saved = await save(upload.workspaceRoot, upload.name, upload.mimeType, bytes);
      return { ...saved, size: saved.size ?? bytes.byteLength };
    },
    cancel(sessionId, uploadId) {
      if (current?.id === uploadId && current.sessionId === sessionId) current = undefined;
    },
    clear() { current = undefined; }
  };
}
