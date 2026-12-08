#!/usr/bin/env node
/**
 * 下载 iOS App 依赖的预编译框架，校验 SHA-256 后解压到 ios/Vendor/<name>/。
 * 网络无法直连下载地址时，可以先把同名压缩包放进 ios/Vendor/downloads/，校验通过即直接使用。
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ios", "Vendor");
const downloads = path.join(root, "downloads");

const artifacts = [
  {
    name: "WebRTC",
    file: "WebRTC-M158.xcframework.zip",
    url: "https://github.com/stasel/WebRTC/releases/download/158.0.0/WebRTC-M158.xcframework.zip",
    sha256: "dd26ba28fb9c8dbc82f4be3085e8d112a4e2a4e654e1786a9977a748c24c4912",
    extracted: "WebRTC.xcframework"
  },
  {
    name: "SherpaOnnx",
    file: "sherpa-onnx-v2.0.3-ios-shared-onnxruntime-static.xcframework.zip",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/xcframework/sherpa-onnx-v2.0.3-ios-shared-onnxruntime-static.xcframework.zip",
    sha256: "6e35088e42c7ccbacea6377d198cca5e0e05262b11f17c9225af445a5bbb5c5e",
    extracted: "SherpaOnnxC.xcframework"
  }
];

const digest = bytes => createHash("sha256").update(bytes).digest("hex");

for (const artifact of artifacts) {
  const target = path.join(root, artifact.name);
  if (existsSync(path.join(target, artifact.extracted))) { console.log(`${artifact.name}: already present`); continue; }
  const archive = path.join(downloads, artifact.file);
  let bytes = existsSync(archive) ? await readFile(archive) : undefined;
  if (!bytes) {
    console.log(`${artifact.name}: downloading ${artifact.url}`);
    const response = await fetch(artifact.url);
    if (!response.ok) throw new Error(`${artifact.name}: download failed with HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    await mkdir(downloads, { recursive: true });
    await writeFile(archive, bytes);
  }
  const actual = digest(bytes);
  if (actual !== artifact.sha256) {
    await rm(archive, { force: true });
    throw new Error(`${artifact.name}: checksum mismatch (expected ${artifact.sha256}, got ${actual})`);
  }
  await rm(path.join(target, artifact.extracted), { recursive: true, force: true });
  execFileSync("unzip", ["-q", "-o", archive, "-d", target], { stdio: "inherit" });
  console.log(`${artifact.name}: ready`);
}
